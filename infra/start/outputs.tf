output "object_storage_namespace" {
  value = local.namespace
}

output "buckets" {
  description = "Bucket names: files and copies, all in the primary region (Madrid)."

  value = {
    files          = oci_objectstorage_bucket.files.name
    backups        = oci_objectstorage_bucket.backups.name
    secrets_backup = oci_objectstorage_bucket.secrets_backup.name
  }
}

output "master_key_id" {
  description = "Master key for the application's KMS adapter (an identifier, not key material)."
  value       = oci_kms_key.master.id
}

output "kms_crypto_endpoint" {
  value = oci_kms_vault.main.crypto_endpoint
}
