# The container registry of the release images (CICD-05 FR1, CICD-12@cloud FR 11): one private repository for the API
# image; tag = the first 7 characters of the commit hash (tools/release-build). It lives in the owner root, not in
# infra/start: the owner applies it with his own rights, so CI gets no right to create repositories. The web build is
# static files and has no image.
# The older declaration in infra/start/registry.tf is switched off and must stay off; it goes with the next change there.
resource "oci_artifacts_container_repository" "api" {
  compartment_id = local.compartment_id
  display_name   = local.registry_repository
  is_public      = false
  is_immutable   = true # a tag never moves to another image: the tag is the commit
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}
