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
  drill_group_key         = replace(replace(lower(var.drill_group), "/^'default'//", ""), "'", "")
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
    # Users' files: what the file-storage adapter does (add, list, read, overwrite, delete the current object), no more
    # (#2257). The bucket is versioned (infra/start/storage.tf): an overwrite or delete keeps the previous version, and
    # without OBJECT_VERSION_DELETE the server cannot remove it; only the lifecycle rule does. No bucket permission.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_files}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ', request.permission = 'OBJECT_OVERWRITE', request.permission = 'OBJECT_DELETE'}}",
    # Off-site copies: the server may add and read copies, never delete or overwrite history, so a
    # compromised server cannot destroy the backups. Expiry is done by the lifecycle policy.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {any {target.bucket.name = '${local.bucket_backups}', target.bucket.name = '${local.bucket_secrets_backup}'}, any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # The erasure log (NFR-16@cloud FR 9, ADR-0013; #2166): add, list and read; never delete or overwrite, so a
    # compromised server cannot take an erasure back out of the log.
    "Allow ${local.server_group} to manage objects in ${local.compartment} where all {target.bucket.name = '${local.bucket_erasure_log}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}",
    # Delivery (ADR-0016, C5c part 2): /opt/willowsum/deploy pulls the API image with the server's own identity, so
    # no registry credential is stored on the server. Read only, the one API repository: no push, no delete.
    "Allow ${local.server_group} to read repos in ${local.compartment} where all {target.repo.name = '${local.registry_repository}', any {request.permission = 'REPOSITORY_INSPECT', request.permission = 'REPOSITORY_READ'}}",
    # Delivery (ADR-0016, C5c part 3): the Run Command plugin of the server fetches and answers only the commands
    # addressed to this very instance (the form of the Oracle documentation; verify on the owner's first run).
    "Allow ${local.server_group} to use instance-agent-command-execution-family in ${local.compartment} where request.instance.id = target.instance.id",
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

# CICD-12@cloud FR 11 (release cloud C5c): the push-only principal of the registry login. A group in the identity
# domain holding only the service user that the trust rule of the environment `registry` maps to (primary variant) or
# whose registry auth token is the fallback secret; not the group of infra.yml. It may push to the one API repository
# of infra/start/registry.tf and nothing else: no repository create or delete, no image delete, no other resource.
# Off until the owner names the group (registry_push_group); the owner applies this root by hand.
# Verify on the first apply: that `use repos` with REPOSITORY_INSPECT, REPOSITORY_READ and REPOSITORY_UPDATE is what a
# push needs, and that REPOSITORY_UPDATE does not allow overwriting a tag of the immutable repository.
resource "oci_identity_policy" "registry_push" {
  count          = var.registry_push_group == "" ? 0 : 1
  compartment_id = local.compartment_id
  name           = "${local.name}-registry-push"
  description    = "Push of the Willowsum ${var.environment} API image only (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${var.registry_push_group} to use repos in ${local.compartment} where all {target.repo.name = '${local.registry_repository}', any {request.permission = 'REPOSITORY_INSPECT', request.permission = 'REPOSITORY_READ', request.permission = 'REPOSITORY_UPDATE'}}",
  ]
}

# CICD-12@cloud FR 12 (release cloud C5c part 3; owner decision 2026-12-19 «Окремий ключ для доставки»): the only
# principal that may create an OCI Run Command. A group in the identity domain holding only the delivery service user
# that the trust rule of the environment `production-deploy` maps to (primary variant) or whose API key is the
# fallback secret; not the group of infra.yml (willowsum-ci) and not the push group. It may create a command for the
# one server and read that command's state and output, nothing else: no delete, no other instance, no other resource.
# Off until the owner names the group (delivery_group); the owner applies this root by hand.
# Verify on the first apply and run: that instance-agent-command-family accepts the target.instance.id condition (if it
# does not, no request matches and the delivery fails closed), that the commands are created in this compartment while
# the server stays in the root compartment, and that these permission names are what create and status need.
resource "oci_identity_policy" "delivery" {
  count          = var.delivery_group == "" ? 0 : 1
  compartment_id = local.compartment_id
  name           = "${local.name}-delivery"
  description    = "Run Command of the Willowsum ${var.environment} delivery script on the one server only (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${var.delivery_group} to manage instance-agent-command-family in ${local.compartment} where all {target.instance.id = '${var.server_ocid}', any {request.permission = 'INSTANCE_AGENT_COMMAND_CREATE', request.permission = 'INSTANCE_AGENT_COMMAND_INSPECT', request.permission = 'INSTANCE_AGENT_COMMAND_READ', request.permission = 'INSTANCE_AGENT_COMMAND_EXECUTION_INSPECT', request.permission = 'INSTANCE_AGENT_COMMAND_EXECUTION_READ'}}",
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

# CICD-07@cloud FR 3 (release cloud C7a part 2; owner decision 2026-12-20 «Читає сам сервер»): the principal of the weekly
# restore drill workflow. A group in the identity domain holding only the drill service user that the trust rule of the
# environment `restore-drill` maps to; not the delivery group, not the push group, not the group of infra.yml. It may only
# START the drill: create a Run Command for the one server and read that command's state and output. It reads no object
# (no copy, no key, no secret) and no key of KMS: the drill reads the copies on the server with the server's own principal
# (policy "server" above: add and read only, never delete). This statement names no `objects`, `keys` or `secret` resource.
# What the command may run is fixed on the server, not here (sudoers of the user `ocarun`: this script with no arguments and
# the delivery script with its checked arguments); a Run Command policy cannot name the command text.
# Off until the owner names the group (drill_group); the owner applies this root by hand. Verify on the first run, as for
# the delivery policy, that the permission names and the instance condition are what create and status need.
resource "oci_identity_policy" "drill" {
  count          = var.drill_group == "" ? 0 : 1
  compartment_id = local.compartment_id
  name           = "${local.name}-drill"
  description    = "Run Command of the Willowsum ${var.environment} restore drill on the one server only (managed by OpenTofu)"
  freeform_tags  = local.tags

  statements = [
    "Allow group ${var.drill_group} to manage instance-agent-command-family in ${local.compartment} where all {target.instance.id = '${var.server_ocid}', any {request.permission = 'INSTANCE_AGENT_COMMAND_CREATE', request.permission = 'INSTANCE_AGENT_COMMAND_INSPECT', request.permission = 'INSTANCE_AGENT_COMMAND_READ', request.permission = 'INSTANCE_AGENT_COMMAND_EXECUTION_INSPECT', request.permission = 'INSTANCE_AGENT_COMMAND_EXECUTION_READ'}}",
  ]

  # Its own group: not the delivery group, not the push group, not the group of infra.yml.
  lifecycle {
    precondition {
      condition     = local.drill_group_key != local.delivery_group_key && local.drill_group_key != local.registry_push_group_key
      error_message = "drill_group must not be the delivery group or the push group."
    }
    precondition {
      condition     = !can(regex("willowsum-ci'?$", var.drill_group))
      error_message = "drill_group must not be the group of infra.yml."
    }
  }
}
