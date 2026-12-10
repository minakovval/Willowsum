# Production (CICD-04): the only environment; changes only through a PR with the plan, applied with the owner's
# approval. Identifiers (tenancy) come from TF_VAR_* and are never committed. Budget, quota, the dynamic group and
# the policies are in the owner root, infra/start-owner (C2b), not here.
environment = "production"
region      = "eu-madrid-3"

# The real compartment willowsum-production under the root (browser task 04, 2026-12-10). An OCID is an address,
# not a secret (owner, 2026-12-10); the tenancy is still passed as TF_VAR_tenancy_ocid.
compartment_ocid = "ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq"

# false until the owner has applied infra/start-owner (the policy for Object Storage and the storage key); then a
# reviewed PR sets true, and the next CI plan adds the files bucket and the lifecycle rules (README «Order»).
owner_iam_applied = false
