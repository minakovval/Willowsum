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
  # A group name in one form: lower case, without the optional 'Default'/ prefix and quotes. The same group written as
  # 'Default'/'x' or x compares equal in the delivery precondition.
  delivery_group_key      = replace(replace(lower(var.delivery_group), "/^'default'//", ""), "'", "")
  registry_push_group_key = replace(replace(lower(var.registry_push_group), "/^'default'//", ""), "'", "")
}

resource "oci_identity_policy" "server" {
  compartment_id = local.compartment_id
  name           = "${local.name}-server"
  description    = "What the Willowsum ${var.environment} server may do (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = concat([
    # The KMS adapter wraps and unwraps space keys with the master key and reads its current version; the key never
    # leaves KMS. Only those three permissions, on that one key: no signing, no export, no other key (ARC-06 FR 1).
    "Allow ${local.server_group} to use keys in ${local.compartment} where all {target.key.id = '${var.master_key_id}', any {request.permission = 'KEY_ENCRYPT', request.permission = 'KEY_DECRYPT', request.permission = 'KEY_READ'}}",
    # Users' files, for the server's own identity (files-sync, files-restore): add, list and read,
    # no more (#2257): it can neither overwrite nor delete a file or a version of it. No bucket permission. The API,
    # worker and scheduler do not use this identity here: they use the S3 key of api.env (WS_S3_ACCESS_KEY_ID), of the
    # user "files_app" (app-key.tf).
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_files}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # Off-site copies: the server may add and read copies, never delete or overwrite history, so a
    # compromised server cannot destroy the backups. Expiry is done by the lifecycle policy.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {any {target.bucket.name = '${local.bucket_backups}', target.bucket.name = '${local.bucket_secrets_backup}'}, any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # The erasure log (NFR-16@cloud FR 9, ADR-0013; #2166): add, list and read; never delete or overwrite, so a
    # compromised server cannot take an erasure back out of the log.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_erasure_log}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # Delivery (ADR-0016, C5c part 2): /opt/willowsum/deploy pulls the API image with the server's own identity, so
    # no registry credential is stored on the server. Read only, the one API repository: no push, no delete.
    "Allow ${local.server_group} to read repos in ${local.compartment} where all {target.repo.name = '${local.registry_repository}', any {request.permission = 'REPOSITORY_INSPECT', request.permission = 'REPOSITORY_READ'}}",
    # Delivery (ADR-0016, variant (а)): /opt/willowsum/fetch-release lists the delivery bucket (names only; it holds
    # nothing but requests and results), reads requests/ and creates results/. No overwrite, no delete, no bucket
    # permission. Listing is a bucket operation, so it cannot carry an object-name condition (Oracle: a condition on a
    # variable the request does not have declines it). Verify on the first run that listing and both prefixes work.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_delivery}', any {request.permission = 'OBJECT_INSPECT'}}",
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_delivery}', target.object.name = 'requests/*', any {request.permission = 'OBJECT_READ'}}",
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_delivery}', target.object.name = 'results/*', any {request.permission = 'OBJECT_CREATE'}}",
    ], var.backup_region_enabled ? [
    # The copy buckets in the second EU region (CICD-07 FR2; off until users outside the family, Q-065 «а»): the same
    # add and read only as in Madrid, never delete or overwrite.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {any {target.bucket.name = '${local.bucket_backups_second_region}', target.bucket.name = '${local.bucket_secrets_backup_second_region}'}, any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # The copy of the erasure log there (NFR-03@cloud FR 10), the same add and read only.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_erasure_log_second_region}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
  ] : [])
}

# Cloud services that need the keys or run the lifecycle rules.
resource "oci_identity_policy" "services" {
  compartment_id = local.compartment_id
  name           = "${local.name}-services"
  description    = "Cloud services used by Willowsum ${var.environment} (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = concat([
    "Allow service blockstorage, objectstorage-${var.region} to use keys in ${local.compartment} where target.key.id = '${var.storage_key_id}'",
    "Allow service objectstorage-${var.region} to manage object-family in ${local.compartment}",
    ], var.backup_region_enabled ? [
    # The lifecycle rules of the copy buckets in the second EU region (CICD-07 FR2; off, Q-065 «а»). Those buckets use
    # no storage key, so the service needs no key statement there.
    "Allow service objectstorage-${var.backup_region} to manage object-family in ${local.compartment}",
  ] : [])
}

# CICD-12@cloud FR 11 (release cloud C5c): the push principal of the registry login. A group in the identity domain
# holding only the service user that the trust rule of the environment `registry` maps to (primary variant) or whose
# registry auth token is the fallback secret; not the group of infra.yml. Off until the owner names the group
# (registry_push_group); the owner applies this root by hand.
# It can do everything on this ONE repository name (the one of registry.tf): push, move a tag (the registry has no
# immutable tags), delete images, reconfigure the repository (including making it public), delete it, and create it
# again under that name. It cannot touch any other repository or resource.
# Why no request.permission list: the first real push (2026-12-31) logged in and was then refused ("not authorized")
# although repository, group, user and policy were in place. A public report of December 2026 of the same case says
# Oracle refuses every push under request.permission conditions and accepts it with the repository name condition only.
# Not proven on our tenancy; Oracle's documents still show request.permission in a push example:
#   docs.oracle.com/en-us/iaas/Content/Registry/Concepts/registrypolicyrepoaccess.htm
# Verify on the next run: that the push succeeds, so target.repo.name matches during a push.
# Mitigation: the delivery checks the image digest; the image holds no secrets.
resource "oci_identity_policy" "registry_push" {
  count          = var.registry_push_group == "" ? 0 : 1
  compartment_id = local.compartment_id
  name           = "${local.name}-registry-push"
  description    = "Push of the Willowsum ${var.environment} API image: its one repository (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${var.registry_push_group} to manage repos in ${local.compartment} where target.repo.name = '${local.registry_repository}'",
  ]
}

# CICD-12@cloud FR 12 (release cloud C5c part 3; owner decision 2026-12-19 «Окремий ключ для доставки»; since 2027-01-01
# ADR-0016 variant (а)): the delivery principal. A group in the identity domain holding only the delivery service user
# that the trust rule of the environment `production-deploy` maps to (primary variant) or whose API key is the fallback
# secret; not the group of infra.yml (willowsum-ci) and not the push group. It may create objects under requests/ of the
# delivery bucket and read objects under results/, nothing else: no overwrite, delete or list, no bucket permission, no
# Run Command, no instance. A request it writes is not enough to deploy: the server also needs GitHub's signature over
# the same content (infra/server/fetch-release).
# Off until the owner names the group (delivery_group); the owner applies this root by hand. Verify on the first run that
# the object-name conditions let exactly these two operations through (if not, the delivery fails closed).
resource "oci_identity_policy" "delivery" {
  count          = var.delivery_group == "" ? 0 : 1
  compartment_id = local.compartment_id
  name           = "${local.name}-delivery"
  description    = "Requests and results of the Willowsum ${var.environment} delivery bucket only (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${var.delivery_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_delivery}', target.object.name = 'requests/*', any {request.permission = 'OBJECT_CREATE'}}",
    "Allow group ${var.delivery_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_delivery}', target.object.name = 'results/*', any {request.permission = 'OBJECT_READ'}}",
  ]

  # Its own group: not the push group of the registry login, not the group of infra.yml.
  lifecycle {
    precondition {
      condition     = local.delivery_group_key != local.registry_push_group_key
      error_message = "delivery_group must not be the push group."
    }
    precondition {
      condition     = !can(regex("willowsum-ci'?$", var.delivery_group))
      error_message = "delivery_group must not be the group of infra.yml."
    }
  }
}
