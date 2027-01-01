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
  bucket_erasure_log    = "${local.name}-erasure-log"
  bucket_delivery       = "${local.name}-delivery" # delivery.tf

  # The copy buckets in the second EU region (infra/start/storage.tf, copies_second_region; off by backup_region_enabled).
  bucket_backups_second_region        = "${local.name}-backups-second-region"
  bucket_secrets_backup_second_region = "${local.name}-secrets-backup-second-region"
  bucket_erasure_log_second_region    = "${local.name}-erasure-log-second-region"

  # The API image repository (registry.tf): its display name, also the condition of the policies that name it.
  registry_repository = "${local.name}/api"
}

# Where the manual server lives (read-only lookups of its network address in network.tf): its own compartment, else the root.
locals {
  server_compartment_id = var.server_compartment_ocid != "" ? var.server_compartment_ocid : var.tenancy_ocid
}
