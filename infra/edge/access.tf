# Cloudflare Access in front of the app (C9a; Q-042 «а»): a person first confirms an address from the family list
# with a one-time code and only then reaches the app's own sign-in page (ACC-01). Everything is off until
# access_enabled is true; nothing here is applied by CI.
locals {
  on   = var.access_enabled ? 1 : 0
  name = "willowsum-${var.environment}"
  # The smoke policy exists only when the owner has made the service token.
  smoke = var.access_enabled && nonsensitive(var.smoke_service_token_id != "") ? 1 : 0
}

# Family login: one include rule per address, never a domain or a wildcard. No exclude, no require: the app's own
# sign-in (password, CAPTCHA, allow-list of ACC-01) still runs behind it.
resource "cloudflare_zero_trust_access_policy" "family" {
  count      = local.on
  account_id = var.cloudflare_account_id
  name       = "${local.name}-family"
  decision   = "allow"
  include    = [for e in var.family_emails : { email = { email = e } }]

  lifecycle {
    precondition {
      condition     = var.cloudflare_account_id != "" && length(var.family_emails) > 0
      error_message = "access_enabled needs cloudflare_account_id and at least one address in family_emails (secrets.auto.tfvars)."
    }
  }
}

# Post-deploy smoke tests (CICD-05@cloud): one named service token, not «any valid service token».
resource "cloudflare_zero_trust_access_policy" "smoke" {
  count      = local.smoke
  account_id = var.cloudflare_account_id
  name       = "${local.name}-smoke"
  decision   = "non_identity"
  include    = [{ service_token = { token_id = var.smoke_service_token_id } }]
}

# The liveness exception: only the static path, for everyone, no login.
resource "cloudflare_zero_trust_access_policy" "liveness" {
  count      = local.on
  account_id = var.cloudflare_account_id
  name       = "${local.name}-liveness"
  decision   = "bypass"
  include    = [{ everyone = {} }]
}

# The whole host, and every path below the liveness path: Access matches an application path with all its subpaths, so
# without the second, more specific destination the bypass of /healthz would also open /healthz/<anything>, which the
# reverse proxy hands to the app (its `handle /healthz` is exact).
resource "cloudflare_zero_trust_access_application" "app" {
  count      = local.on
  account_id = var.cloudflare_account_id
  name       = local.name
  type       = "self_hosted"
  destinations = [
    { type = "public", uri = var.app_host },
    { type = "public", uri = "${var.app_host}/healthz/*" },
  ]
  session_duration           = var.session_duration
  app_launcher_visible       = false
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "lax"
  enable_binding_cookie      = false
  options_preflight_bypass   = false
  policies = concat(
    [{ id = cloudflare_zero_trust_access_policy.family[0].id, precedence = 1 }],
    [for p in cloudflare_zero_trust_access_policy.smoke : { id = p.id, precedence = 2 }],
  )
}

# The liveness path: a more specific application on the same host, so Access lets it through without a login.
resource "cloudflare_zero_trust_access_application" "liveness" {
  count                      = local.on
  account_id                 = var.cloudflare_account_id
  name                       = "${local.name}-liveness"
  type                       = "self_hosted"
  destinations               = [{ type = "public", uri = "${var.app_host}${var.liveness_path}" }]
  session_duration           = var.session_duration
  app_launcher_visible       = false
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "lax"
  policies                   = [{ id = cloudflare_zero_trust_access_policy.liveness[0].id, precedence = 1 }]
}
