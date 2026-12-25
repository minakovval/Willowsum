variable "environment" {
  description = "Environment this state describes (CICD-04). Only production: there is no staging stack (owner decision Q-068 «а», 2026-12-10)."
  type        = string
  validation {
    condition     = var.environment == "production"
    error_message = "environment must be production (no staging stack)."
  }
}

variable "tenancy_ocid" {
  description = "OCID of the tenancy (dynamic group, budget and quota live there). TF_VAR_tenancy_ocid; not stored in the repository."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.tenancy\\.", var.tenancy_ocid))
    error_message = "tenancy_ocid must be a tenancy OCID."
  }
}

variable "compartment_ocid" {
  description = "The existing IaC compartment willowsum-production (the same value as in infra/start). Never the tenancy root."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.compartment\\.", var.compartment_ocid))
    error_message = "compartment_ocid must be a (non-root) compartment OCID."
  }
}

variable "server_ocid" {
  description = "OCID of the manual server, TF_VAR_server_ocid, never committed. The server is not managed here and not imported: the code only knows it by this value (dynamic group)."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.instance\\.", var.server_ocid))
    error_message = "server_ocid must be an instance OCID."
  }
}

variable "server_compartment_ocid" {
  description = "Compartment of the manual server, TF_VAR_server_compartment_ocid, never committed. Empty: the tenancy root (where the server is, release-cloud.md «Справжній стан OCI»). Only used to look the server's network address up."
  type        = string
  default     = ""
  validation {
    condition     = var.server_compartment_ocid == "" || can(regex("^ocid1\\.(compartment|tenancy)\\.", var.server_compartment_ocid))
    error_message = "server_compartment_ocid must be empty or a compartment OCID."
  }
}

variable "master_key_id" {
  description = "OCID of the application master key made by infra/start (output master_key_id). Passed in, never read from the CI state."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.key\\.", var.master_key_id))
    error_message = "master_key_id must be a key OCID."
  }
}

variable "storage_key_id" {
  description = "OCID of the storage key made by infra/start (output storage_key_id). Passed in, never read from the CI state."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.key\\.", var.storage_key_id))
    error_message = "storage_key_id must be a key OCID."
  }
}

variable "region" {
  description = "Primary region (NFR-17: Madrid); the real home region is eu-madrid-3."
  type        = string
  validation {
    condition     = can(regex("^eu-[a-z]+-[0-9]+$", var.region))
    error_message = "region must be an EU region (eu-*)."
  }
}

variable "backup_region_enabled" {
  description = "Grant access to the copy buckets and the erasure-log copy in the second EU region (backup_region). false until users outside the family (owner decision Q-065 «а», 2026-12-10); set true together with infra/start's switch, after the owner has subscribed the region."
  type        = bool
  default     = false
}

variable "backup_region" {
  description = "Second EU region of the copies (CICD-07 FR2: Frankfurt); the same value as in infra/start."
  type        = string
  default     = "eu-frankfurt-1"
  validation {
    condition     = can(regex("^eu-[a-z]+-[0-9]+$", var.backup_region))
    error_message = "backup_region must be an EU region (eu-*)."
  }
}

variable "registry_push_group" {
  description = "Group of the push-only registry service user (CICD-12@cloud FR 11), as a policy names it: 'Domain'/'group' or a bare name. Empty: no policy (the default until the owner sets the user up)."
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^$|^('[A-Za-z0-9 ._-]+'/)?'[A-Za-z0-9._-]+'$|^[A-Za-z0-9._-]+$", var.registry_push_group))
    error_message = "registry_push_group must be empty, a group name or 'Domain'/'group'."
  }
}

variable "delivery_group" {
  description = "Group of the delivery service user (CICD-12@cloud FR 12), as a policy names it: 'Domain'/'group' or a bare name. Empty: no policy (the default until the owner sets the user up)."
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^$|^('[A-Za-z0-9 ._-]+'/)?'[A-Za-z0-9._-]+'$|^[A-Za-z0-9._-]+$", var.delivery_group))
    error_message = "delivery_group must be empty, a group name or 'Domain'/'group'."
  }
}

variable "drill_group" {
  description = "Group of the restore-drill service user (CICD-07@cloud FR 3, C7a part 2), as a policy names it: 'Domain'/'group' or a bare name. It may only start the Run Command of the drill on the one server; the server reads the copies itself. Empty: no policy (the default until the owner sets the user up)."
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^$|^('[A-Za-z0-9 ._-]+'/)?'[A-Za-z0-9._-]+'$|^[A-Za-z0-9._-]+$", var.drill_group))
    error_message = "drill_group must be empty, a group name or 'Domain'/'group'."
  }
}

variable "budget_amount" {
  description = "Monthly budget in the account currency (EUR). The real one is 1 (owner, 2026-12-10)."
  type        = number
}

variable "budget_alert_recipients" {
  description = "Recipients of the budget alerts (e-mail addresses, comma separated). TF_VAR_budget_alert_recipients; never committed."
  type        = string
  sensitive   = true
}

variable "quota_statements" {
  description = "Statements of the always-free-only quota policy. Compare with the real policy text before importing it."
  type        = list(string)
}

variable "state_passphrase" {
  description = "Passphrase for the owner state's encryption: the owner's own, from the password manager (not the CI secret in the Vault); at least 32 characters."
  type        = string
  sensitive   = true

  # null only for `tofu validate` without a backend; init and plan with a backend need the real value.
  default = null
  validation {
    condition     = var.state_passphrase == null || length(coalesce(var.state_passphrase, "")) >= 32
    error_message = "state_passphrase must be at least 32 characters."
  }
}

variable "files_app_user_email" {
  description = "E-mail address of the user that holds the application's S3 key (#2257); an identity domain requires one, not used by another user."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@ ]+@[^@ ]+$", var.files_app_user_email))
    error_message = "files_app_user_email must be an e-mail address."
  }
}
