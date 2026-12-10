# Credentials are never in the code: locally from the owner's OCI CLI profile, in CI from short-lived
# tokens (CICD-12, OIDC; added in a later PR). One region: backups are in a separate Madrid bucket
# (owner decision Q-065 «а», 2026-12-10); a second region is a later, deliberate code change.
provider "oci" {
  region = var.region
}
