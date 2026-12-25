# The application's S3 key (#2257): a user and a group for that key alone. The API, the worker and the scheduler reach
# the files bucket with it (WS_S3_ACCESS_KEY_ID in api.env), so whoever takes over the server holds the key and gets
# what this user has. The key itself is NOT a resource here: its secret would be kept in the state. The owner creates
# it in the console for this user (docs/ops/owner-infra-apply.md). Nobody else belongs in the group.
resource "oci_identity_user" "files_app" {
  compartment_id = var.tenancy_ocid
  name           = "${local.name}-files-app"
  description    = "S3 key of the Willowsum ${var.environment} application for the files bucket, nothing else (managed by OpenTofu)"
  # An identity domain requires an e-mail address of each user, unique in the tenancy.
  email         = var.files_app_user_email
  freeform_tags = local.tags
}

resource "oci_identity_user_capabilities_management" "files_app" {
  user_id                      = oci_identity_user.files_app.id
  can_use_customer_secret_keys = true
  can_use_console_password     = false
  can_use_api_keys             = false
  can_use_auth_tokens          = false
  can_use_smtp_credentials     = false
}

resource "oci_identity_group" "files_app" {
  compartment_id = var.tenancy_ocid
  name           = "${local.name}-files-app"
  description    = "Only the user of the Willowsum ${var.environment} application's S3 key (managed by OpenTofu)"
  freeform_tags  = local.tags
}

resource "oci_identity_user_group_membership" "files_app" {
  group_id = oci_identity_group.files_app.id
  user_id  = oci_identity_user.files_app.id
}

# What the file adapter does through the S3 API (apps/api/src/platform/adapters/object-storage/s3.ts): put (create, and
# overwrite: the data-key rotation writes the same key again), get, list and delete of the current object. The bucket
# keeps versions, so an overwrite or a delete leaves the old version, and without OBJECT_VERSION_DELETE this user cannot
# remove it; the lifecycle rule of infra/start does. No bucket permission and no other bucket. To verify on the server:
# that the S3 API needs no further permission.
resource "oci_identity_policy" "files_app" {
  compartment_id = local.compartment_id
  name           = "${local.name}-files-app"
  description    = "What the S3 key of the Willowsum ${var.environment} application may do (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${oci_identity_group.files_app.name} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_files}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ', request.permission = 'OBJECT_OVERWRITE', request.permission = 'OBJECT_DELETE'}}",
  ]
}
