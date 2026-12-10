# Credentials are never in the code. Locally: the owner's OCI CLI profile. In CI: a short-lived user principal
# session token (UPST) obtained by exchanging the GitHub OIDC token (CICD-12, Q-066 «а′»); infra/start/ci/
# tofu-run.sh writes the session profile and sets TF_VAR_auth=SecurityToken, so the code below holds no key.
# One region: backups are in a separate Madrid bucket (owner decision Q-065 «а», 2026-12-10).
variable "auth" {
  description = "OCI provider authentication method. Empty: the provider default (API key from the owner's CLI profile). CI sets SecurityToken (TF_VAR_auth)."
  type        = string
  default     = "APIKey"
  validation {
    condition     = contains(["APIKey", "SecurityToken"], var.auth)
    error_message = "auth must be APIKey (local, the owner's profile) or SecurityToken (CI session token)."
  }
}

variable "config_file_profile" {
  description = "Profile of the OCI config file used with auth = SecurityToken (written by the pipeline for one run)."
  type        = string
  default     = "DEFAULT"
}

provider "oci" {
  region              = var.region
  auth                = var.auth
  config_file_profile = var.config_file_profile
}
