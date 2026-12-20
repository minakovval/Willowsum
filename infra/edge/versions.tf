# Edge root (release cloud C9a; ACC-01, NFR-01; owner decision Q-042 «а», 2026-12-10): Cloudflare Access in front of
# the app. Applied by the owner locally, never by CI. Same OpenTofu pin as infra/start and infra/start-owner (CICD-03).
terraform {
  required_version = "= 1.13.2"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.30.0"
    }
  }

  # The owner's state bucket (as infra/start-owner), its own key edge/<environment>.tfstate, passed at
  # `tofu init -backend-config=env/<environment>.s3.tfbackend`.
  backend "s3" {}

  # The state holds the family's e-mail addresses (the login policy): encrypted on the client with the owner's own
  # passphrase, as in infra/start-owner. CI never reads it.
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
