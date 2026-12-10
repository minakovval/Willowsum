# Cost guards that exist in the real tenancy (created by hand, read from the console 2026-12-10) and are brought
# under code by `tofu import` first, never re-created (README «Import»). All are tenancy-wide.
#
# The code mirrors the console EXACTLY so that the first plan after the import shows no change:
# - no `freeform_tags` (the console resources have none; the argument is optional and computed, so leaving it out
#   keeps the real value without a diff);
# - `defined_tags` is ignored: Oracle adds Oracle-Tags.CreatedBy/CreatedOn by itself;
# - `description` and `message` of an alert rule are optional and computed: left out (null) where the console
#   has none, so no diff against the empty value.
# Tags on these resources are a later, separate change (README «Follow-ups»).

# Budget: 1 EUR a month, any actual spend alerts (owner, 2026-12-10).
resource "oci_budget_budget" "monthly" {
  compartment_id                        = var.tenancy_ocid
  display_name                          = "willowsum-monthly"
  description                           = "Willowsum tenancy-wide monthly budget, 1 EUR (minimum): any actual spend alerts"
  amount                                = var.budget_amount
  reset_period                          = "MONTHLY"
  target_type                           = "COMPARTMENT"
  targets                               = [var.tenancy_ocid]
  processing_period_type                = "MONTH"
  budget_processing_period_start_offset = 1

  lifecycle {
    prevent_destroy = true
    ignore_changes  = [defined_tags]
  }
}

# The three alert rules of the real budget, by a stable key. `display_name` is the name the console generated
# (alertruleYYYYMMDDHHMMSS); `message` null = the console has an empty message.
locals {
  budget_alert_rules = {
    actual_1 = {
      display_name = "alertrule20261210134740"
      type         = "ACTUAL"
      threshold    = 1
      message      = null
    }
    forecast_100 = {
      display_name = "alertrule20261106133149"
      type         = "FORECAST"
      threshold    = 100
      message      = null
    }
    forecast_50 = {
      display_name = "alertrule20261106133111"
      type         = "FORECAST"
      threshold    = 50
      # Outdated («5 EUR»; the budget is 1 EUR): kept verbatim for the import, changed later.
      message = "Willowsum OCI: forecast spend reached 50% of the 5 EUR monthly budget."
    }
  }
}

resource "oci_budget_alert_rule" "rules" {
  for_each       = local.budget_alert_rules
  budget_id      = oci_budget_budget.monthly.id
  display_name   = each.value.display_name
  type           = each.value.type
  threshold      = each.value.threshold
  threshold_type = "PERCENTAGE"
  message        = each.value.message
  recipients     = var.budget_alert_recipients

  lifecycle {
    ignore_changes = [defined_tags]
  }
}

# Quota: only Always Free capacity (A1 up to 4 OCPU / 24 GB, block storage up to 200 GB; other compute, databases
# and load balancers are zero). The 9 statements, in this order and case, are in env/production.tfvars.
resource "oci_limits_quota" "always_free_only" {
  compartment_id = var.tenancy_ocid
  name           = "willowsum-always-free-only"
  description    = "Only Always Free resources can be created: A1 up to 4 OCPU / 24 GB, block storage up to 200 GB; other compute, databases and load balancers are zero"
  statements     = var.quota_statements

  lifecycle {
    prevent_destroy = true
    ignore_changes  = [defined_tags]
  }
}
