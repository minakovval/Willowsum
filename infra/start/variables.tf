variable "environment" {
  description = "Environment this state describes (CICD-04). Only production: there is no staging stack (owner decision Q-068 «а», 2026-12-10)."
  type        = string
  validation {
    condition     = var.environment == "production"
    error_message = "environment must be production (no staging stack)."
  }
}

variable "tenancy_ocid" {
  description = "OCID of the tenancy. Passed as TF_VAR_tenancy_ocid; not stored in the repository."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.tenancy\\.", var.tenancy_ocid))
    error_message = "tenancy_ocid must be a tenancy OCID."
  }
}

variable "compartment_ocid" {
  description = "Existing compartment for the IaC resources, passed as TF_VAR_compartment_ocid, never committed. Empty: one is created under the tenancy root. Never the root itself."
  type        = string
  default     = ""
  validation {
    condition     = var.compartment_ocid == "" || can(regex("^ocid1\\.compartment\\.", var.compartment_ocid))
    error_message = "compartment_ocid must be empty or a (non-root) compartment OCID."
  }
}

variable "owner_iam_applied" {
  description = "Set to true by a reviewed PR only after the owner has applied infra/start-owner (the policy that lets Object Storage use the storage key must exist before the files bucket and the lifecycle rules can be created). false: those resources are not planned."
  type        = bool
  default     = false
}

variable "registry_enabled" {
  description = "Plan the private container repository of the release images (registry.tf). Stays false until the owner has added the policy for the pipeline in infra/start-owner and confirmed the Always Free limit of the registry (C5b)."
  type        = bool
  default     = false
}

variable "region" {
  description = "Primary region: application, database and files. EU only (NFR-17: Madrid); the real home region is eu-madrid-3."
  type        = string
  validation {
    condition     = can(regex("^eu-[a-z]+-[0-9]+$", var.region))
    error_message = "region must be an EU region (eu-*)."
  }
}

variable "backup_region_enabled" {
  description = "Plan the copy buckets in the second EU region (backup_region). Stays false until users outside the family (owner decision Q-065 «а», 2026-12-10: copies first in Madrid). Set true by a reviewed PR only after the owner has subscribed the region and applied infra/start-owner with its own backup_region_enabled = true."
  type        = bool
  default     = false
}

variable "backup_region" {
  description = "Second EU region for the copies when backup_region_enabled is true (CICD-07 FR2: another EU region, Frankfurt). Not the primary region."
  type        = string
  default     = "eu-frankfurt-1"
  validation {
    condition     = can(regex("^eu-[a-z]+-[0-9]+$", var.backup_region))
    error_message = "backup_region must be an EU region (eu-*)."
  }
}

variable "backup_retention_days" {
  description = "The retention term of off-site copies (CICD-07 FR2: 35 days). The copy buckets keep and expire objects, and the files bucket expires previous versions, one day earlier (local.copy_keep_days in storage.tf), to stay close to the term (ARC-06 FR5); it is not a guarantee, data can stay for about 36 days."
  type        = number
  default     = 35
  validation {
    condition     = var.backup_retention_days == 35
    error_message = "CICD-07 fixes the backup retention at 35 days."
  }
}

variable "state_passphrase" {
  description = "Passphrase for state encryption. From the secrets store via TF_VAR_state_passphrase; at least 32 characters."
  type        = string
  sensitive   = true

  # null only for `tofu validate` without a backend; init and plan with a backend need the real value.
  default = null
  validation {
    condition     = var.state_passphrase == null || length(coalesce(var.state_passphrase, "")) >= 32
    error_message = "state_passphrase must be at least 32 characters."
  }
}
