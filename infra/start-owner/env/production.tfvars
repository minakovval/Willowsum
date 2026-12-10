# Production (CICD-04), owner root (C2b). Tenancy, server, key OCIDs, alert e-mail and the passphrase come from
# TF_VAR_* or a git-ignored secrets.auto.tfvars and are never committed.
environment   = "production"
region        = "eu-madrid-3"
budget_amount = 1

# The real compartment willowsum-production under the root (browser task 04, 2026-12-10); the same address as in
# infra/start/env/production.tfvars. An OCID is an address, not a secret (owner, 2026-12-10).
compartment_ocid = "ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq"

# Statements of the real quota «willowsum-always-free-only», copied from the console 2026-12-10: 9 statements, this
# order and this case (a different order or case is a diff in the first plan after the import).
quota_statements = [
  "zero compute-core quotas in tenancy",
  "zero compute-memory quotas in tenancy",
  "set compute-core quota standard-a1-core-count to 4 in tenancy",
  "set compute-memory quota standard-a1-memory-count to 24 in tenancy",
  "set compute-core quota standard-a1-core-regional-count to 4 in tenancy",
  "set compute-memory quota standard-a1-memory-regional-count to 24 in tenancy",
  "set block-storage quota total-storage-gb to 200 in tenancy",
  "zero database quotas in tenancy",
  "zero load-balancer quotas in tenancy",
]
