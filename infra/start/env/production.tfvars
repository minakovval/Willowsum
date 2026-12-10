# Production (CICD-04): the only environment; changes only through a PR with the plan, applied with the owner's
# approval. Identifiers (tenancy, server, compartment, alert e-mail) come from TF_VAR_* and are never committed.
environment   = "production"
region        = "eu-madrid-3"
budget_amount = 1

# Placeholder text of the real quota «willowsum-always-free-only»; compare with the real one in the console
# (read only) BEFORE the import. The first plan after the import must show no change.
quota_statements = [
  "Set compute-core quota standard-a1-core-count to 4 in tenancy",
  "Set compute-memory quota standard-a1-memory-count to 24 in tenancy",
  "Set block-storage quota total-storage-gb to 200 in tenancy",
]
