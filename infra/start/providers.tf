# Credentials are never in the code. Locally: the owner's OCI CLI profile. In CI: a short-lived user principal
# session token (UPST) obtained by exchanging the GitHub OIDC token (CICD-12, Q-066 «а′»); infra/start/ci/
# tofu-run.sh writes the session profile and sets TF_VAR_auth=SecurityToken, so the code below holds no key.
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

# The second EU region of the copies (CICD-07 FR2). Declared, unused while backup_region_enabled is false: copies stay
# in the separate Madrid buckets until users outside the family (owner decision Q-065 «а», 2026-12-10). Only the copy
# buckets of storage.tf use it; the data stays in the primary region (NFR-17).
provider "oci" {
  alias               = "backup"
  region              = var.backup_region
  auth                = var.auth
  config_file_profile = var.config_file_profile
}
