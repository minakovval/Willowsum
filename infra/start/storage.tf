data "oci_objectstorage_namespace" "main" {
  compartment_id = var.tenancy_ocid
}

locals {
  namespace = data.oci_objectstorage_namespace.main.namespace
}

# The files bucket and the lifecycle rules need the policy `willowsum-production-services` (Object Storage may use
# the storage key and manage objects). That policy is IAM and lives in the owner root, infra/start-owner, which the
# owner applies by hand; CI cannot manage policies. The owner applied it on 2026-12-10, so owner_iam_applied is true in env/production.tfvars
# (the default stays false: without the policy these resources are not planned; infra/start-owner/README.md).
# Users' files (ARC-06 FR4): private, encrypted with the storage key. The application additionally
# encrypts every file with the space's key and serves it only through short-lived signed links.
resource "oci_objectstorage_bucket" "files" {
  count          = var.owner_iam_applied ? 1 : 0
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-files"
  access_type    = "NoPublicAccess"
  kms_key_id     = oci_kms_key.storage.id
  versioning     = "Enabled"
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "oci_objectstorage_object_lifecycle_policy" "files" {
  count     = var.owner_iam_applied ? 1 : 0
  namespace = local.namespace
  bucket    = oci_objectstorage_bucket.files[0].name

  rules {
    name        = "drop-old-versions"
    action      = "DELETE"
    target      = "previous-object-versions"
    is_enabled  = true
    time_amount = var.backup_retention_days
    time_unit   = "DAYS"
  }
}

# Copies in separate buckets of the same region, Madrid (owner decision Q-065 «а», 2026-12-10; the «other
# region» of CICD-07 FR2 follows when Frankfurt is connected): WAL segments, daily base copies and the
# incremental copy of files. Encrypted by the backup tool before they are sent; kept 35 days.
# No versioning on the copy buckets: the server cannot overwrite or delete copies (infra/start-owner/access.tf), and
# without versions a copy expires exactly after the retention period (ARC-06 FR5: within 35 days).
resource "oci_objectstorage_bucket" "backups" {
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-backups"
  access_type    = "NoPublicAccess"
  versioning     = "Disabled"
  freeform_tags  = local.tags

  # While this rule is in place nobody can delete or change a copy before it is 35 days old. Only someone
  # who can manage the bucket can remove the rule first; the server cannot. The rule is not locked, so it
  # can still be adjusted by a reviewed PR.
  retention_rules {
    display_name = "keep-${var.backup_retention_days}-days"
    duration {
      time_amount = var.backup_retention_days
      time_unit   = "DAYS"
    }
  }

  # Destroying this would make every encrypted copy unreadable or lose data; removing it takes a
  # deliberate code change first (review of PR #70).
  lifecycle {
    prevent_destroy = true
  }
}

# The secrets package (NFR-16): a separate bucket, encrypted with the owner's public key before upload.
resource "oci_objectstorage_bucket" "secrets_backup" {
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-secrets-backup"
  access_type    = "NoPublicAccess"
  versioning     = "Disabled"
  freeform_tags  = local.tags

  # While this rule is in place nobody can delete or change a copy before it is 35 days old. Only someone
  # who can manage the bucket can remove the rule first; the server cannot. The rule is not locked, so it
  # can still be adjusted by a reviewed PR.
  retention_rules {
    display_name = "keep-${var.backup_retention_days}-days"
    duration {
      time_amount = var.backup_retention_days
      time_unit   = "DAYS"
    }
  }

  # Destroying this would make every encrypted copy unreadable or lose data; removing it takes a
  # deliberate code change first (review of PR #70).
  lifecycle {
    prevent_destroy = true
  }
}

resource "oci_objectstorage_object_lifecycle_policy" "backups" {
  for_each = var.owner_iam_applied ? {
    backups        = oci_objectstorage_bucket.backups.name
    secrets_backup = oci_objectstorage_bucket.secrets_backup.name
  } : {}

  namespace = local.namespace
  bucket    = each.value

  rules {
    name        = "expire-copies"
    action      = "DELETE"
    target      = "objects"
    is_enabled  = true
    time_amount = var.backup_retention_days
    time_unit   = "DAYS"
  }
}
