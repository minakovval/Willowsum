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
    time_amount = local.copy_keep_days
    time_unit   = "DAYS"
  }
}

# The copy buckets keep and expire a copy after 34 days, one day before the 35-day term of CICD-07 FR2: the lifecycle
# runs asynchronously, so expiry at 34 days aims to have every copy gone within 35 days (ARC-06 FR5: «≤ 35 днів»; lead's
# decision «а», PR #2072). The files bucket expires previous versions of files after the same 34 days
# (owner decision 2026-12-22: «Так, 34 дні»). OCI rounds the modification time up to the next UTC day and runs the rule once a
# day, so data can stay for about 36 days; the owner was shown this and kept 34 (2026-12-22: «Лишити 34 дні»).
locals {
  copy_keep_days = var.backup_retention_days - 1
}

# Copies in separate buckets of the same region, Madrid (owner decision Q-065 «а», 2026-12-10; the «other
# region» of CICD-07 FR2 is the switch backup_region_enabled below, off until users outside the family): WAL
# segments, daily base copies and the incremental copy of files. Encrypted by the backup tool before they are sent.
# No versioning on the copy buckets: the server cannot overwrite or delete copies (infra/start-owner/access.tf), and
# without versions nothing of a copy is left once the lifecycle rule has removed it (ARC-06 FR5; timing: above).
resource "oci_objectstorage_bucket" "backups" {
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-backups"
  access_type    = "NoPublicAccess"
  versioning     = "Disabled"
  freeform_tags  = local.tags

  # While this rule is in place nobody can delete or change a copy before it is 34 days old. Only someone
  # who can manage the bucket can remove the rule first; the server cannot. The rule is not locked, so it
  # can still be adjusted by a reviewed PR.
  retention_rules {
    display_name = "keep-${local.copy_keep_days}-days"
    duration {
      time_amount = local.copy_keep_days
      time_unit   = "DAYS"
    }
  }

  # Destroying this would make every encrypted copy unreadable or lose data; removing it takes a
  # deliberate code change first (review of PR #70).
  lifecycle {
    prevent_destroy = true
  }
}

# The live erasure log (NFR-16@cloud FR 9, NFR-03@cloud FR 10, ADR-0013; #2166): one object per record, outside the
# database, so a restore from a copy can re-apply the erasures made after it. The API, the worker and the scheduler
# write it with the server's own identity, which may only add and read (infra/start-owner/access.tf). Encrypted with
# the storage key, so it waits for the owner root like the files bucket. No lifecycle rule: a record is never
# expired here. Its copy in the second EU region comes with the copies (copies_second_region below).
resource "oci_objectstorage_bucket" "erasure_log" {
  count          = var.owner_iam_applied ? 1 : 0
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-erasure-log"
  access_type    = "NoPublicAccess"
  kms_key_id     = oci_kms_key.storage.id
  versioning     = "Disabled"
  freeform_tags  = local.tags

  # While this rule is in place nobody can delete or change a record before it is 34 days old. Only someone
  # who can manage the bucket can remove the rule first; the server cannot. The rule is not locked, so it
  # can still be adjusted by a reviewed PR (the lock comes after the beta, #2156).
  retention_rules {
    display_name = "keep-${local.copy_keep_days}-days"
    duration {
      time_amount = local.copy_keep_days
      time_unit   = "DAYS"
    }
  }

  # Destroying this would lose the record of what was erased; removing it takes a deliberate code change first.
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

  # While this rule is in place nobody can delete or change a copy before it is 34 days old. Only someone
  # who can manage the bucket can remove the rule first; the server cannot. The rule is not locked, so it
  # can still be adjusted by a reviewed PR.
  retention_rules {
    display_name = "keep-${local.copy_keep_days}-days"
    duration {
      time_amount = local.copy_keep_days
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
    time_amount = local.copy_keep_days
    time_unit   = "DAYS"
  }
}

# The second EU region of the copies (CICD-07 FR2, NFR-16: «інший регіон ЄС», Frankfurt). Off: until users outside
# the family the copies stay in the Madrid buckets above (owner decision Q-065 «а», 2026-12-10), and nothing here is
# planned. On (a reviewed PR, after the owner has subscribed the region and applied infra/start-owner with the same
# switch): the two copy buckets and the erasure-log bucket in backup_region with the same protection — private, no
# versions, the 34-day retention rule, prevent_destroy; the copies also with the same expiry (the erasure log has
# none, as in Madrid). Names differ from the Madrid ones by «-second-region»; the owner root grants the server add and
# read only (infra/start-owner/access.tf). Sending copies there is a later change on the server (infra/server/backup);
# the API writes the log's copy itself (WS_ERASURE_LOG_COPY_BUCKET).
locals {
  second_region_copies = var.backup_region_enabled ? toset(["backups", "secrets-backup", "erasure-log"]) : toset([])
}

resource "oci_objectstorage_bucket" "copies_second_region" {
  for_each       = local.second_region_copies
  provider       = oci.backup
  compartment_id = local.compartment_id
  namespace      = local.namespace
  name           = "${local.name}-${each.key}-second-region"
  access_type    = "NoPublicAccess"
  versioning     = "Disabled"
  freeform_tags  = local.tags

  # The same rule as the Madrid copy buckets: nobody can delete or change a copy before it is 34 days old.
  retention_rules {
    display_name = "keep-${local.copy_keep_days}-days"
    duration {
      time_amount = local.copy_keep_days
      time_unit   = "DAYS"
    }
  }

  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = var.backup_region != var.region
      error_message = "backup_region must differ from the primary region (CICD-07 FR2: another EU region)."
    }
  }
}

resource "oci_objectstorage_object_lifecycle_policy" "copies_second_region" {
  for_each  = var.owner_iam_applied ? setsubtract(local.second_region_copies, ["erasure-log"]) : toset([])
  provider  = oci.backup
  namespace = local.namespace
  bucket    = oci_objectstorage_bucket.copies_second_region[each.key].name

  rules {
    name        = "expire-copies"
    action      = "DELETE"
    target      = "objects"
    is_enabled  = true
    time_amount = local.copy_keep_days
    time_unit   = "DAYS"
  }
}
