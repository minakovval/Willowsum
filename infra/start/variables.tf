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

variable "server_ocid" {
  description = "OCID of the manual server, passed as TF_VAR_server_ocid, never committed. The server is not managed here and not imported: the code only knows it by this value (dynamic group)."
  type        = string
  validation {
    condition     = can(regex("^ocid1\\.instance\\.", var.server_ocid))
    error_message = "server_ocid must be an instance OCID."
  }
}

variable "region" {
  description = "Primary region: application, database and files. EU only (NFR-17: Madrid); the real home region is eu-madrid-3."
  type        = string
  validation {
    condition     = can(regex("^eu-[a-z]+-[0-9]+$", var.region))
    error_message = "region must be an EU region (eu-*)."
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

variable "backup_retention_days" {
  description = "How long off-site copies are kept (CICD-07 FR2: 35 days)."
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
