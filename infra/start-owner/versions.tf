# Owner root of the «Старт» profile (CICD-07, release cloud C2b): IAM, budget and quota, applied by the owner
# locally, never by CI. Same pins as infra/start (CICD-03).
terraform {
  required_version = "= 1.13.2"

  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "= 9.11.0"
    }
  }

  # Same bucket as infra/start, its own state key (owner/<environment>.tfstate), passed at
  # `tofu init -backend-config=env/<environment>.s3.tfbackend`.
  backend "s3" {}

  # Client-side encryption as in infra/start, but with the owner's own passphrase: it is kept only in the owner's
  # password manager and is NOT the Vault secret that CI reads, so CI can neither open nor forge this state.
  encryption {
    key_provider "pbkdf2" "state" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "state" {
      keys = key_provider.pbkdf2.state
    }
    state {
      method   = method.aes_gcm.state
      enforced = true
    }
    plan {
      method   = method.aes_gcm.state
      enforced = true
    }
  }
}
