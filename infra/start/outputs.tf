output "object_storage_namespace" {
  value = local.namespace
}

output "buckets" {
  description = "Bucket names: files, copies and the erasure log in the primary region (Madrid); those in the second region are null while backup_region_enabled is false."

  value = {
    files                        = one(oci_objectstorage_bucket.files[*].name)
    backups                      = oci_objectstorage_bucket.backups.name
    secrets_backup               = oci_objectstorage_bucket.secrets_backup.name
    backups_second_region        = try(oci_objectstorage_bucket.copies_second_region["backups"].name, null)
    secrets_backup_second_region = try(oci_objectstorage_bucket.copies_second_region["secrets-backup"].name, null)
    erasure_log                  = one(oci_objectstorage_bucket.erasure_log[*].name)
    erasure_log_second_region    = try(oci_objectstorage_bucket.copies_second_region["erasure-log"].name, null)
  }
}

output "master_key_id" {
  description = "Master key for the application's KMS adapter (an identifier, not key material)."
  value       = oci_kms_key.master.id
}

output "kms_crypto_endpoint" {
  value = oci_kms_vault.main.crypto_endpoint
}

output "storage_key_id" {
  description = "Storage key (an identifier, not key material): the owner root's policy for Object Storage names it."
  value       = oci_kms_key.storage.id
}
