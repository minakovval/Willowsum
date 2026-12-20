variable "environment" {
  description = "Environment this state describes (CICD-04). Only production: there is no staging stack (owner decision Q-068 «а», 2026-12-10)."
  type        = string
  validation {
    condition     = var.environment == "production"
    error_message = "environment must be production (no staging stack)."
  }
}

variable "access_enabled" {
  description = "Switch of the whole root. false (committed): nothing is created, a plan is empty. A reviewed PR sets it to true after the owner's Cloudflare account and zone exist (OW9, docs/ops/browser-tasks/15-cloudflare-access.md)."
  type        = bool
  default     = false
}

variable "app_host" {
  description = "The app's public host name (the site of infra/server/Caddyfile). Access guards every path of it except the liveness path."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.app_host))
    error_message = "app_host must be a bare host name: no scheme, path, port or wildcard."
  }
}

variable "liveness_path" {
  description = "The one path that bypasses Access so an alive-check works without a login: the static `/healthz` of infra/server/Caddyfile (no data, no app code behind it)."
  type        = string
  default     = "/healthz"
  validation {
    condition     = var.liveness_path == "/healthz"
    error_message = "Only /healthz bypasses Access; widening the exception needs a reviewed change of this rule."
  }
}

variable "session_duration" {
  description = "How long an Access login stays valid before the e-mail code is asked again. The app's own session and inactivity timeout (NFR-01) still apply behind it."
  type        = string
  default     = "24h"
  validation {
    condition     = can(regex("^[0-9]+h$", var.session_duration)) && try(tonumber(trimsuffix(var.session_duration, "h")), 0) >= 1 && try(tonumber(trimsuffix(var.session_duration, "h")), 999) <= 168
    error_message = "session_duration must be whole hours, 1h to 168h."
  }
}

variable "cloudflare_account_id" {
  description = "ID of the owner's Cloudflare account, TF_VAR_cloudflare_account_id or secrets.auto.tfvars; never committed. Empty while access_enabled is false."
  type        = string
  default     = ""
  sensitive   = true
  validation {
    condition     = var.cloudflare_account_id == "" || can(regex("^[0-9a-f]{32}$", var.cloudflare_account_id))
    error_message = "cloudflare_account_id must be empty or a 32-character hexadecimal account ID."
  }
}

variable "family_emails" {
  description = "E-mail addresses of the family that may pass Access (one-time code to the address). Set by the owner in secrets.auto.tfvars or TF_VAR_family_emails; never committed. Empty while access_enabled is false."
  type        = list(string)
  default     = []
  sensitive   = true
  validation {
    condition     = alltrue([for e in var.family_emails : can(regex("^[^@\\s*]+@[^@\\s*]+\\.[^@\\s*]+$", e))]) && length(distinct([for e in var.family_emails : lower(e)])) == length(var.family_emails)
    error_message = "family_emails must hold distinct single e-mail addresses: no wildcards, no domains."
  }
}

variable "smoke_service_token_id" {
  description = "ID of the Access service token the owner creates in the console for the post-deploy smoke tests (CICD-05@cloud); its secret never leaves the owner's password manager and the delivery secrets. Empty: no smoke policy (smoke tests then cannot pass Access)."
  type        = string
  default     = ""
  sensitive   = true
  validation {
    condition     = var.smoke_service_token_id == "" || can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.smoke_service_token_id))
    error_message = "smoke_service_token_id must be empty or a service token UUID."
  }
}

variable "state_passphrase" {
  description = "Passphrase for this state's encryption: the owner's own, from the password manager; at least 32 characters."
  type        = string
  sensitive   = true

  # null only for `tofu validate` without a backend; init and plan with a backend need the real value.
  default = null
  validation {
    condition     = var.state_passphrase == null || length(coalesce(var.state_passphrase, "")) >= 32
    error_message = "state_passphrase must be at least 32 characters."
  }
}
