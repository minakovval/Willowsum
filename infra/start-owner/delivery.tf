# Delivery (ADR-0016, variant (а); CICD-12@cloud FR 12; owner decision 2027-01-01 «Зараз напряму, потім новий шлях»):
# the bucket between the pipeline and the server. requests/: one object per approved run of delivery.yml, written by the
# delivery group and read by the server. results/: the server's answer, written by it and read by the delivery group.
# Who may do what: access.tf. Nothing here is secret (a request holds a short-lived GitHub token for the server only)
# and nothing is kept: objects are deleted after 30 days. In this root, not in infra/start, so a change starts no cloud
# workflow.
data "oci_objectstorage_namespace" "main" {
  compartment_id = var.tenancy_ocid
}

resource "oci_objectstorage_bucket" "delivery" {
  compartment_id = local.compartment_id
  namespace      = data.oci_objectstorage_namespace.main.namespace
  name           = local.bucket_delivery
  access_type    = "NoPublicAccess"
  kms_key_id     = var.storage_key_id
  freeform_tags  = local.tags
}

# The lifecycle rules run as the Object Storage service (policy "services" in access.tf).
resource "oci_objectstorage_object_lifecycle_policy" "delivery" {
  namespace = data.oci_objectstorage_namespace.main.namespace
  bucket    = oci_objectstorage_bucket.delivery.name

  rules {
    name        = "expire"
    action      = "DELETE"
    target      = "objects"
    is_enabled  = true
    time_amount = 30
    time_unit   = "DAYS"
  }

  depends_on = [oci_identity_policy.services]
}
