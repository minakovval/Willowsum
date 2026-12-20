# Production (CICD-04), edge root (C9a). The account ID, the family's addresses, the smoke token ID and the passphrase
# come from TF_VAR_* or a git-ignored secrets.auto.tfvars and are never committed.
environment = "production"
app_host    = "willowsum.mina.yachts"

# Off until the owner's Cloudflare account and zone are ready (OW9, docs/ops/browser-tasks/15-cloudflare-access.md);
# a reviewed PR turns it on. While false, a plan creates nothing.
access_enabled = false
