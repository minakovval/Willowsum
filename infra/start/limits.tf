# Cost guards that exist in the real tenancy (created by hand 2026-12-10) and are brought under code by
# `tofu import` first, never re-created (README «Import»). Both are tenancy-wide.

# Budget: 1 EUR a month, alerts at 50 % and 100 % of the forecast (owner, 2026-12-10).
resource "oci_budget_budget" "monthly" {
  compartment_id = var.tenancy_ocid
  display_name   = "willowsum-monthly"
  description    = "Willowsum monthly budget (managed by OpenTofu)"
  amount         = var.budget_amount
  reset_period   = "MONTHLY"
  target_type    = "COMPARTMENT"
  targets        = [var.tenancy_ocid]
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "oci_budget_alert_rule" "forecast" {
  for_each       = toset(["50", "100"])
  budget_id      = oci_budget_budget.monthly.id
  display_name   = "forecast-${each.value}-percent"
  type           = "FORECAST"
  threshold      = tonumber(each.value)
  threshold_type = "PERCENTAGE"
  recipients     = var.budget_alert_recipients
  freeform_tags  = local.tags
}

# Quota: only Always Free capacity (A1 4 OCPU / 24 GB, 200 GB storage; nothing else paid). The statements are
# in env/production.tfvars and must be compared with the real policy text before the import.
resource "oci_limits_quota" "always_free_only" {
  compartment_id = var.tenancy_ocid
  name           = "willowsum-always-free-only"
  description    = "Only Always Free capacity (managed by OpenTofu)"
  statements     = var.quota_statements
  freeform_tags  = local.tags

  lifecycle {
    prevent_destroy = true
  }
}
