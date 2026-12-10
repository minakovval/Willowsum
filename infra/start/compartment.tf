locals {
  name = "willowsum-${var.environment}"
  tags = { "willowsum-environment" = var.environment, "willowsum-managed-by" = "opentofu" }

  # The compartment all IaC resources live in: the one passed in, or the one created below. Never the
  # tenancy root (policies here use «compartment id», which a root policy cannot).
  compartment_id = var.compartment_ocid != "" ? var.compartment_ocid : one(oci_identity_compartment.env[*].id)
}

# A compartment for what IaC manages (keys, buckets, policies): separate keys and access rules (CICD-04).
# Created unless an existing one is passed in `compartment_ocid`. The manual server is not in it and is not
# managed here (owner decision Q-064 «в», 2026-12-10).
resource "oci_identity_compartment" "env" {
  count          = var.compartment_ocid == "" ? 1 : 0
  compartment_id = var.tenancy_ocid
  name           = local.name
  description    = "Willowsum ${var.environment} (CICD-07, managed by OpenTofu)"
  enable_delete  = false
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}
