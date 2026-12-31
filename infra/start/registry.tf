# The container registry of the release images (CICD-05 FR1, release cloud C5b): one private repository for the API
# image; tag = the first 7 characters of the commit hash (tools/release-build). Nothing is planned until
# registry_enabled is true: creating a repository needs a policy for the pipeline's principal in the owner root
# (infra/start-owner), which the owner adds and applies, and the Always Free limit of the registry must be confirmed
# first (PR of C5b, «Питання власнику»). The web build is static files and has no image.
# No is_immutable: Oracle does not support the flag (infra/start-owner/registry.tf).
resource "oci_artifacts_container_repository" "api" {
  count          = var.registry_enabled ? 1 : 0
  compartment_id = local.compartment_id
  display_name   = "${local.name}/api"
  is_public      = false
  freeform_tags  = local.tags
}
