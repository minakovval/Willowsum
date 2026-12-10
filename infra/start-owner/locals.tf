locals {
  name = "willowsum-${var.environment}"
  tags = { "willowsum-environment" = var.environment, "willowsum-managed-by" = "opentofu" }

  # The IaC compartment of infra/start (passed in; policies use «compartment id», which a root policy cannot).
  compartment_id = var.compartment_ocid

  # Bucket names follow infra/start (storage.tf): "${local.name}-files" and so on. Names, not references: the owner
  # root never reads the CI state.
  bucket_files          = "${local.name}-files"
  bucket_backups        = "${local.name}-backups"
  bucket_secrets_backup = "${local.name}-secrets-backup"
}
