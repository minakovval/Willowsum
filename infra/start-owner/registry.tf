# The container registry of the release images (CICD-05 FR1, CICD-12@cloud FR 11): one private repository for the API
# image; tag = the first 7 characters of the commit hash (tools/release-build). It lives in the owner root, not in
# infra/start: the owner applies it with his own rights, so CI gets no right to create repositories. The web build is
# static files and has no image.
# The older declaration in infra/start/registry.tf is switched off and must stay off; it goes with the next change there.
# No is_immutable: Oracle does not support the flag (400 «Setting isImmutable is not currently supported», provider docs
# say the same). The image is protected by the server's `deploy` (check_tag: the tag still points at the approved digest;
# images run by digest) and by the push job of image-build.yml, which refuses to move an existing tag.
resource "oci_artifacts_container_repository" "api" {
  compartment_id = local.compartment_id
  display_name   = local.registry_repository
  is_public      = false
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}
