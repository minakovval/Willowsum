# Access rules (CICD-12, CICD-08), owner root. The server authenticates as itself (instance principal); it holds
# no stored cloud keys. The server is the manual one, known only by its OCID (variable server_ocid).
resource "oci_identity_dynamic_group" "server" {
  compartment_id = var.tenancy_ocid
  name           = "${local.name}-server"
  description    = "Willowsum ${var.environment} server (managed by OpenTofu)"
  matching_rule  = "ALL {instance.id = '${var.server_ocid}'}"
  freeform_tags  = local.tags
}

locals {
  server_group = "dynamic-group ${oci_identity_dynamic_group.server.name}"
  compartment  = "compartment id ${local.compartment_id}"
}

resource "oci_identity_policy" "server" {
  compartment_id = local.compartment_id
  name           = "${local.name}-server"
  description    = "What the Willowsum ${var.environment} server may do (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    # The KMS adapter wraps and unwraps space keys with the master key; the key never leaves KMS.
    "Allow ${local.server_group} to use keys in ${local.compartment} where target.key.id = '${var.master_key_id}'",
    # Users' files: read and write through the file-storage adapter.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where target.bucket.name = '${local.bucket_files}'",
    # Off-site copies: the server may add and read copies, never delete or overwrite history, so a
    # compromised server cannot destroy the backups. Expiry is done by the lifecycle policy.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {any {target.bucket.name = '${local.bucket_backups}', target.bucket.name = '${local.bucket_secrets_backup}'}, any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
  ]
}

# Cloud services that need the keys or run the lifecycle rules.
resource "oci_identity_policy" "services" {
  compartment_id = local.compartment_id
  name           = "${local.name}-services"
  description    = "Cloud services used by Willowsum ${var.environment} (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow service blockstorage, objectstorage-${var.region} to use keys in ${local.compartment} where target.key.id = '${var.storage_key_id}'",
    "Allow service objectstorage-${var.region} to manage object-family in ${local.compartment}",
  ]
}
