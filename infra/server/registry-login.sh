# The registry login of the server with its own instance principal (no stored credential): one copy (#2191) for
# /opt/willowsum/deploy and /opt/willowsum/drill-image-pull, which source it. setup.sh and setup-backup.sh install it as
# /opt/willowsum/registry-login.sh (root:root, 0644). The caller sets: die, $work (a temporary folder of its own),
# $host (the registry), DOCKER_CONFIG, and registry_docker when not `docker`. registry_login leaves the token in
# $work/registry.token. Tokens go by stdin only: never an argument, never printed.

imds() { curl -fsS --max-time 5 -H 'Authorization: Bearer Oracle' "http://169.254.169.254/opc/v2/$1"; }
pem_body() { sed '/-----/d' "$1" | tr -d '\n'; }
sign() { openssl dgst -sha256 -sign "$1" | base64 -w0; } # sign <key file>, signing string on stdin

# Instance principal → session token (X.509 federation at the auth service of the region) → registry token, signed
# with that session (the same token endpoint as the push job of image-build.yml). Oracle documents this flow for its
# SDKs, not for a shell; verify on the first run (key id format «fed-x509-sha256» and the request body).
registry_login() {
  local region tenancy fp pub body_sha len date auth sig code
  imds identity/cert.pem >"$work/leaf.pem" || die "no instance certificate from the metadata"
  imds identity/key.pem >"$work/leaf.key" || die "no instance key from the metadata"
  imds identity/intermediate.pem >"$work/inter.pem" || die "no intermediate certificate from the metadata"
  region="$(imds instance/canonicalRegionName)" || die "no region from the metadata"
  [[ "$region" =~ ^[a-z]{2}-[a-z]+-[0-9]+$ ]] || die "unexpected region name from the instance metadata"
  tenancy="$(openssl x509 -in "$work/leaf.pem" -noout -subject -nameopt RFC2253 | grep -oE 'opc-tenant:ocid1\.tenancy\.[a-z0-9._-]+' | head -n1 | cut -d: -f2)" || true
  [ -n "$tenancy" ] || die "no tenancy in the instance certificate"
  fp="$(openssl x509 -in "$work/leaf.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
  openssl genrsa -out "$work/session.pem" 2048 2>/dev/null
  openssl rsa -in "$work/session.pem" -pubout -out "$work/session.pub" 2>/dev/null
  pub="$(pem_body "$work/session.pub")"
  jq -n --arg c "$(pem_body "$work/leaf.pem")" --arg p "$pub" --arg i "$(pem_body "$work/inter.pem")" \
    '{certificate: $c, publicKey: $p, intermediateCertificates: [$i], purpose: "DEFAULT", fingerprintAlgorithm: "SHA256"}' >"$work/x509.json"
  auth="auth.$region.oraclecloud.com"
  body_sha="$(openssl dgst -sha256 -binary "$work/x509.json" | base64 -w0)"
  len="$(wc -c <"$work/x509.json")"
  date="$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S GMT')"
  sig="$(printf 'date: %s\n(request-target): post /v1/x509\nhost: %s\nx-content-sha256: %s\ncontent-type: application/json\ncontent-length: %s' \
    "$date" "$auth" "$body_sha" "$len" | sign "$work/leaf.key")"
  code="$(printf 'header = "Authorization: Signature version=\\"1\\",keyId=\\"%s/fed-x509-sha256/%s\\",algorithm=\\"rsa-sha256\\",headers=\\"date (request-target) host x-content-sha256 content-type content-length\\",signature=\\"%s\\""\n' "$tenancy" "$fp" "$sig" \
    | curl -sS --max-time 30 -K - -o "$work/session.json" -w '%{http_code}' -X POST "https://$auth/v1/x509" -H "date: $date" \
      -H "x-content-sha256: $body_sha" -H 'content-type: application/json' --data-binary "@$work/x509.json")" || code="no response"
  [[ "$code" =~ ^2[0-9][0-9]$ ]] || die "instance principal session: HTTP $code"
  jq -r '.token // empty' "$work/session.json" >"$work/session.token" || true
  [ -s "$work/session.token" ] || die "instance principal session: no token"
  date="$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S GMT')"
  sig="$(printf 'date: %s\n(request-target): get /20180419/docker/token\nhost: %s' "$date" "$host" | sign "$work/session.pem")"
  code="$(printf 'header = "Authorization: Signature version=\\"1\\",keyId=\\"ST$%s\\",algorithm=\\"rsa-sha256\\",headers=\\"date (request-target) host\\",signature=\\"%s\\""\n' "$(cat "$work/session.token")" "$sig" \
    | curl -sS --max-time 30 -K - -o "$work/registry.json" -w '%{http_code}' -H "date: $date" "https://$host/20180419/docker/token")" || code="no response"
  [[ "$code" =~ ^2[0-9][0-9]$ ]] || die "registry token: HTTP $code"
  jq -r '.token // empty' "$work/registry.json" >"$work/registry.token" || true
  [ -s "$work/registry.token" ] || die "registry token: empty"
  timeout -k 5 60 "${registry_docker:-docker}" login --username BEARER_TOKEN --password-stdin "$host" <"$work/registry.token" >/dev/null || die "the registry login failed"
}
