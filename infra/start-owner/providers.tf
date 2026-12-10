# Locally only, with the owner's own OCI CLI profile (API key); no credentials in the code. One region.
provider "oci" {
  region = var.region
}
