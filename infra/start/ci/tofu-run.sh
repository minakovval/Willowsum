#!/usr/bin/env bash
# CICD-07 FR1, CICD-12: one OpenTofu run of the production pipeline (plan or apply), on a GitHub-hosted runner,
# called from .github/workflows/infra.yml inside the environment `production`. Never run it by hand.
# It runs only the CI root infra/start. The owner root infra/start-owner (IAM, budget, quota; C2b) is applied by the
# owner locally and is never touched here.
#
#   1. Exchange the GitHub OIDC token for an OCI user principal session token (UPST) at the identity domain
#      (Q-066 «а′»). The key pair of the session is made here, lives in a temporary folder and is deleted at exit.
#   2. Read the state passphrase from the OCI Vault with that session (policy: read secret-bundles for that
#      one secret). The passphrase is never a GitHub secret and never reaches a file, the log or the summary.
#   3. tofu init against the state bucket (S3-compatible API, the narrow key of the user willowsum-state), then
#      plan or apply.
#
# The two GitHub secrets arrive only as environment of this step: OCI_EXCHANGE_CLIENT_SECRET (the exchange
# client) and OCI_STATE_SECRET_KEY (reaches only the state bucket). Everything else is a variable or an address.
set -euo pipefail
umask 077

mode="${1:?usage: tofu-run.sh plan|apply}"
case "$mode" in plan | apply) ;; *) echo "mode must be plan or apply" >&2; exit 2 ;; esac

need() { [ -n "${!1:-}" ] || { echo "::error::missing $1 (a variable or secret of the environment production)"; exit 1; }; }
for v in OCI_DOMAIN_URL OCI_REGION OCI_EXCHANGE_CLIENT_ID OCI_EXCHANGE_CLIENT_SECRET OCI_STATE_ACCESS_KEY \
  OCI_STATE_SECRET_KEY OCI_STATE_PASSPHRASE_SECRET_ID OCI_TENANCY_OCID \
  ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN; do need "$v"; done

start_dir="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work" "$HOME/.oci"' EXIT

# Every HTTP call below is a labelled step. On failure the script names the step and the HTTP code; for the
# exchange it adds the OAuth fields `error` and `error_description` of the response body (never the rest of it:
# the body can carry a token) and exits non-zero. No `curl -f` (it hides the body), no `-v` (it prints headers).
fail_http() { # label code body-file [oauth]
  echo "::endgroup::"
  echo "::error::$1 failed: HTTP $2"
  if [ "${4:-}" = oauth ] && [ -s "$3" ]; then
    jq -r 'if type == "object" then
        (.error | strings | "  error: " + (gsub("[\\x00-\\x1f]"; " ") | .[0:200])),
        (.error_description | strings | "  error_description: " + (gsub("[\\x00-\\x1f]"; " ") | .[0:500]))
      else empty end' "$3" 2>/dev/null || true
  fi
  exit 1
}

# 1. GitHub OIDC token -> UPST. The audience is the identity domain.
echo "::group::OIDC token request"
code="$(curl -sS -o "$work/oidc.json" -w '%{http_code}' -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$OCI_DOMAIN_URL")" || code="no response"
[[ "$code" =~ ^2[0-9][0-9]$ ]] || fail_http "OIDC token request" "$code" "$work/oidc.json"
jwt="$(jq -r '.value // empty' "$work/oidc.json" 2>/dev/null || true)"
echo "::endgroup::"
[ -n "$jwt" ] || { echo "::error::OIDC token request returned an empty token (HTTP $code)"; exit 1; }
echo "::add-mask::$jwt"

openssl genrsa -out "$work/session.pem" 2048 2>/dev/null
public_key="$(openssl rsa -in "$work/session.pem" -pubout -outform DER 2>/dev/null | base64 -w0)"
fingerprint="$(openssl rsa -in "$work/session.pem" -pubout -outform DER 2>/dev/null | openssl md5 -c | sed 's/^.*= //')"

# The client secret goes to curl on stdin, not on the command line (which other processes can read).
echo "::group::UPST exchange"
code="$(printf 'user = "%s:%s"\n' "$OCI_EXCHANGE_CLIENT_ID" "$OCI_EXCHANGE_CLIENT_SECRET" | curl -sS -K - \
  -o "$work/exchange.json" -w '%{http_code}' \
  -X POST "$OCI_DOMAIN_URL/oauth2/v1/token" \
  --data-urlencode "grant_type=urn:ietf:params:oauth:grant-type:token-exchange" \
  --data-urlencode "requested_token_type=urn:oci:token-type:oci-upst" \
  --data-urlencode "subject_token_type=jwt" \
  --data-urlencode "subject_token=$jwt" \
  --data-urlencode "public_key=$public_key")" || code="no response"
[[ "$code" =~ ^2[0-9][0-9]$ ]] || fail_http "UPST exchange" "$code" "$work/exchange.json" oauth
upst="$(jq -r '.token // .access_token // empty' "$work/exchange.json" 2>/dev/null || true)"
echo "::endgroup::"
[ -n "$upst" ] && [ "$upst" != null ] || { echo "::error::UPST exchange returned no token (HTTP $code)"; exit 1; }
echo "::add-mask::$upst"
printf '%s' "$upst" >"$work/session.token"

mkdir -p "$HOME/.oci"
cat >"$HOME/.oci/config" <<CFG
[DEFAULT]
fingerprint=$fingerprint
key_file=$work/session.pem
tenancy=$OCI_TENANCY_OCID
region=$OCI_REGION
security_token_file=$work/session.token
CFG

# 2. The state passphrase from the Vault; in a variable of this process only.
state_passphrase="$(oci secrets secret-bundle get --auth security_token --profile DEFAULT \
  --secret-id "$OCI_STATE_PASSPHRASE_SECRET_ID" \
  --query 'data."secret-bundle-content".content' --raw-output | base64 -d)"
[ "${#state_passphrase}" -ge 32 ] || { echo "::error::the passphrase secret is missing or shorter than 32 characters"; exit 1; }
echo "::add-mask::$state_passphrase"

# 3. Backend and run. Credentials only through the environment of this process.
sed 's/<environment>/production/' "$start_dir/env/backend.s3.tfbackend.example" >"$work/production.s3.tfbackend"
export TF_VAR_state_passphrase="$state_passphrase"
export TF_VAR_auth=SecurityToken TF_VAR_config_file_profile=DEFAULT
export TF_VAR_tenancy_ocid="$OCI_TENANCY_OCID"
export AWS_ACCESS_KEY_ID="$OCI_STATE_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$OCI_STATE_SECRET_KEY"
export TF_IN_AUTOMATION=1

tofu -chdir="$start_dir" init -input=false -lockfile=readonly -backend-config="$work/production.s3.tfbackend"
vars="-var-file=env/production.tfvars"
if [ "$mode" = plan ]; then
  # The plan text is never printed or published (N3 of PR #1404): the repository is public and the text carries
  # OCIDs and policy statements. tofu's own stdout goes nowhere (its errors go to stderr); only a summary
  # without values is written: the address and the action of each resource, and the counts.
  tofu -chdir="$start_dir" plan -input=false -no-color $vars -out="${PLAN_FILE:?}" >/dev/null
  tofu -chdir="$start_dir" show -json "$PLAN_FILE" | jq -r '
    def act: if (.change.actions | index("create")) and (.change.actions | index("delete")) then "replace"
      else .change.actions[0] end;
    [.resource_changes[]? | select(.change.actions != ["no-op"] and .change.actions != ["read"])] as $c
    | "Resources: " + ([$c[] | act] | group_by(.) | map("\(length) to \(.[0])") | join(", ") | if . == "" then "no changes" else . end),
      ($c[] | "- `\(.address)`: \(act)")' >"${PLAN_SUMMARY:?}"
else
  tofu -chdir="$start_dir" apply -input=false -no-color "${PLAN_FILE:?}"
fi
