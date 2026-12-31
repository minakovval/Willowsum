# «Старт» profile: edge root (Cloudflare Access)

**Створено:** 2026-12-20 · **Оновлено:** 2026-12-20

Release cloud C9a; ACC-01, NFR-01; owner decision Q-042 «а» (2026-12-10, [register](../../docs/plans/owner-questions-later.md)):
the «front door» in front of the app. A person first confirms an address from the family list with a one-time code
from Cloudflare and only then reaches the app's own sign-in page (password, CAPTCHA and the allow-list of ACC-01 stay
as they are). The third OpenTofu root, a sibling of [`../start`](../start/README.md) and
[`../start-owner`](../start-owner/README.md): **applied by the owner locally; CI never plans or applies it** (the CI
job `infra` of `pr-checks.yml` only runs fmt, `init -backend=false` and `validate`).

**Nothing is applied yet, and the code is off:** `access_enabled = false` in `env/production.tfvars`, so a plan
creates nothing. It waits for OW9 (the owner's Cloudflare account and zone, [browser task 15](../../docs/ops/browser-tasks/15-cloudflare-access.md))
and for the owner's answer on NFR-17 (Cloudflare would receive the family's e-mail addresses; the NFR-17 Cloudflare row
names only IP and request data). A reviewed PR sets `access_enabled = true` after both.

| What | Where |
| --- | --- |
| Policy `willowsum-production-family`: allow, one rule per address of `family_emails` (sensitive variable, set by the owner; no domain, no wildcard); a plan with the switch on and no addresses fails | `access.tf`, `variables.tf` |
| Application `willowsum-production`: self-hosted, the whole host `app_host` (the site of `infra/server/Caddyfile`), cookie HttpOnly and SameSite=Lax, hidden from the App Launcher, session `session_duration` (24 h) | `access.tf` |
| Exception for the alive-check: application `willowsum-production-liveness` on the one path `/healthz` (a static «ok» of the reverse proxy, no app code behind it), policy bypass for everyone; the path is pinned by validation | `access.tf` |
| Exception for the post-deploy smoke tests (CICD-05@cloud): policy `willowsum-production-smoke`, `non_identity`, only the one service token `smoke_service_token_id`; off while the ID is empty. The token itself (and its secret) is made by the owner in the console, never in this state | `access.tf` |
| Output `app_aud`: the application's audience tag, which the app will check in the Access token (C9b) | `outputs.tf` |
| State: the owner's bucket `willowsum-tofu-state-owner`, key `edge/production.tfstate`, encrypted on the client with the owner's passphrase (the state holds the family's addresses) | `versions.tf`, `env/backend.s3.tfbackend.example` |

Provider `cloudflare/cloudflare` 5.30.0 (Apache-2.0), pinned with its lock file for Linux and macOS (amd64, arm64)
and Windows amd64. Static rules: `tools/infra-check/test/edge-access.test.mjs`.

**Apply (owner, locally, after browser task 15).** Copy `env/backend.s3.tfbackend.example` to
`env/production.s3.tfbackend` and `env/secrets.tfvars.example` to `secrets.auto.tfvars` (both git-ignored); fill in the
account ID, the family's addresses and the smoke token ID. Read the secrets silently: `read -rs TF_VAR_state_passphrase`,
`read -rs CLOUDFLARE_API_TOKEN` (token scope: Account → Access: Apps and Policies → Edit, this account only), the S3
key of `willowsum-state-owner` as in [owner-infra-apply.md](../../docs/ops/owner-infra-apply.md). Then
`tofu init -backend-config=env/production.s3.tfbackend`, and after the PR that turns the switch on,
`tofu plan -var-file=env/production.tfvars`: only creates (three or four policies, two applications); any change or
destroy: stop. Then `tofu apply`. Check at once from a private browser window: the host asks for the e-mail code;
`curl -sI https://<host>/healthz` answers 200 without a login, while `curl -sI https://<host>/healthz/x` and
`curl -sI https://<host>/healthzx` answer with a redirect to the Access login (the bypass covers the one path only).

**Rollback:** set `access_enabled = false` and apply (removes Access; the app is then open as before), or switch the
application off in the console.

**What this root does not do (to verify or later rows):**

- The host must be proxied by Cloudflare for Access to act at all; where the DNS of the zone `mirasum.com` is managed is not yet known (step 1 of browser task 09). How
  to bring it behind Cloudflare is the owner's question in browser task 15 (OW9); no DNS record or zone setting is in
  this code.
- A request straight to the server's address bypasses Cloudflare. The app checking the Access token and refusing a
  request without it is C9b (done in code, off until the owner turns it on); closing the server's ports to everyone but Cloudflare is not planned yet.
- With the Cloudflare proxy in front, the reverse proxy's own certificate (Let's Encrypt, HTTP-01) and the SSL mode
  «Full (strict)» are to verify when the switch is turned on.
- The Cloudflare account is shared with other projects, and the application sets no `allowed_idps`: an identity
  provider added to that account later would also be offered here (the address list still applies). When the switch
  is turned on, consider pinning `allowed_idps` to the One-time PIN provider, its ID kept in the git-ignored secrets
  file (security review of #2067, non-blocking 2).
- C9b (the app's token check, `WS_ACCESS_CHECK=on` with `WS_ACCESS_TEAM_DOMAIN` and `WS_ACCESS_AUD` = this root's
  `app_aud`) is in `apps/api/src/platform/http/access-guard.ts`: its one path exception is the exact `/healthz`, as here
  (a test keeps the two equal), plus Docker's own `/health/ready` from the loopback socket. It is off until the owner
  sets the three variables in the server's `api.env`, after Access is on.
