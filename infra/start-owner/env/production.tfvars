# Production (CICD-04), owner root (C2b). Tenancy, server, key OCIDs, alert e-mail and the passphrase come from
# TF_VAR_* or a git-ignored secrets.auto.tfvars and are never committed.
environment   = "production"
region        = "eu-madrid-3"
budget_amount = 1

# The real compartment willowsum-production under the root (browser task 04, 2026-12-10); the same address as in
# infra/start/env/production.tfvars. An OCID is an address, not a secret (owner, 2026-12-10).
compartment_ocid = "ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq"

# Placeholder text of the real quota «willowsum-always-free-only»; compare with the real one in the console
# (read only) BEFORE the import. The first plan after the import must show no change.
quota_statements = [
  "Set compute-core quota standard-a1-core-count to 4 in tenancy",
  "Set compute-memory quota standard-a1-memory-count to 24 in tenancy",
  "Set block-storage quota total-storage-gb to 200 in tenancy",
]
