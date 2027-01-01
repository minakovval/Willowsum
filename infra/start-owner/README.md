# «Старт» profile: owner root

**Створено:** 2026-12-10 · **Оновлено:** 2027-01-01

CICD-07 FR1, CICD-12, release cloud C2b (owner decision 2026-12-10, #1404 question 2 «а»). The second OpenTofu root
of the «Старт» profile. It holds what the CI group `willowsum-ci` must not be able to change or has no right to create, and it is **applied by the
owner locally; CI never plans or applies it**. The CI root is [`../start`](../start/README.md).

The owner applied the first set on 2026-12-10 (budget, quota, dynamic group, policies). Nothing is applied yet of `network.tf` (C3), which is new: its first `plan` must show exactly one create, `oci_core_public_ip.server`.

| What | Where |
| --- | --- |
| Dynamic group of the manual server (by `server_ocid`) and its least-privilege policies: the server cannot delete copies; on the versioned files bucket it may only add, list and read (#2257; this limits the instance principal; the application's S3 key has its own user, next row); on the erasure log it may only add, list and read (#2166); the policy for Object Storage to use the storage key | `access.tf` |
| The user, group and policy of the application's S3 key (#2257): the files bucket only, no version delete; customer secret keys are the user's only capability among the five the provider can set; the owner checks the rest in the console before creating the key. The key is not a resource: the owner creates it in the console ([instruction](../../docs/ops/owner-infra-apply.md)) | `app-key.tf` |
| The private container repository of the API image (`${local.name}/api`, `prevent_destroy`; no immutable tags, Oracle does not support them; CICD-05 FR1): it is here because CI has no right to create repositories | `registry.tf` |
| Push policy of the registry login (CICD-12@cloud FR 11, C5c): the group of the registry push service user has rights only on the one API repository (`${local.name}/api`): `manage repos` narrowed only by that name, so it can push, move a tag, delete images, reconfigure the repository (including making it public), delete it and create it again; no other repository or resource; off until `registry_push_group` is set (secrets.auto.tfvars); to verify on the first run | `access.tf`, `locals.tf`, `variables.tf` |
| Delivery (CICD-12@cloud FR 12, ADR-0016 variant (а)): the private bucket `<name>-delivery` (objects deleted after 30 days); the server's own principal lists it, reads `requests/*` and creates `results/*`; the group of the delivery service user only creates `requests/*` and reads `results/*` (off until `delivery_group` is set in secrets.auto.tfvars, [browser task 14](../../docs/ops/browser-tasks/14-oci-production-deploy.md)); no overwrite or delete on either side; the object-name conditions to verify on the first run | `delivery.tf`, `access.tf`, `variables.tf` |
| Drill policy (CICD-07@cloud FR 3, C7a part 2): only the group of the drill service user may create an OCI Run Command on the one server (`server_ocid`) and read its state and output; it reads no copy, key or secret (the server reads the copies itself, owner decision 2026-12-20); off until `drill_group` is set ([browser task 15](../../docs/ops/browser-tasks/15-oci-restore-drill.md)); a different group from delivery, push and `willowsum-ci`; a second policy at the server's compartment (the tenancy root by default) lets the drill group read this one server (Oracle reads it before creating the command); the server's own policy lets its Run Command plugin answer only commands addressed to itself | `access.tf`, `variables.tf` |
| Copies in the second EU region (CICD-07@cloud FR 2; `backup_region`, default Frankfurt): the server may add and read the two `-second-region` copy buckets and the erasure-log copy of `infra/start` (never delete; that copy is encrypted at rest with an Oracle-managed key), and Object Storage of that region runs their lifecycle; **off** (`backup_region_enabled = false`) until users outside the family (owner decision Q-065 «а»). On: the owner subscribes the region and applies this root with `backup_region_enabled = true` before the PR that switches on `infra/start` | `access.tf`, `locals.tf`, `variables.tf` |
| Budget 1 EUR a month with three alert rules (actual 1 %, forecast 50 % and 100 %); quota «always free only» (9 statements) | `limits.tf`, `env/production.tfvars` |
| Reserved public IP attached to the manual server's primary private IP (read-only lookup by `server_ocid`; the server itself, its network and security list are not in code; `prevent_destroy`), output `server_public_ip` ([guide](../../docs/ops/server-base.md), C3) | `network.tf`, `outputs.tf` |
| State: its own bucket `willowsum-tofu-state-owner` (private, versioned; no CI principal has any access; the owner creates it by hand, [browser task 06](../../docs/ops/browser-tasks/06-oci-owner-state-bucket.md)), key `owner/production.tfstate`, encrypted on the client with the owner's own passphrase; access only by the dedicated user `willowsum-state-owner` | `versions.tf`, `env/backend.s3.tfbackend.example` |

**Why a sibling folder and not `infra/start/owner`.** OpenTofu reads only the `.tf` files of the folder it runs in, so
nesting would work for tofu. But the pipeline filters on `infra/start/**` (a change in the owner root would start a
pointless CI plan), `tofu fmt -recursive infra/start` would reach into it, and the guard that CI does not touch the owner root
would depend on subtle path rules. As a sibling, no CI path, `-chdir` or glob can reach it; the CI job `infra` of
`pr-checks.yml` checks both roots by name (fmt, `init -backend=false`, `validate`).

**What passes between the roots: variables, never state.** The owner root needs the key OCIDs of `infra/start`
(outputs `master_key_id`, `storage_key_id`; addresses, not key material) as the variables `master_key_id` and
`storage_key_id`, and the bucket names by the same naming rule (`locals.tf`). It reads no data source and no remote
state, so it needs no access to the CI state and CI needs no access to this one. In the other direction `infra/start`
waits for the owner root through the flag `owner_iam_applied` (files bucket and lifecycle rules need the Object
Storage policy first).

Provider and OpenTofu pins and the lock file are the same as in `infra/start`; static checks are `node --test tools/infra-check`.

**Apply (owner, locally; the full steps are in the guide below).** Order: CI applies `infra/start` first; the owner then copies
`env/backend.s3.tfbackend.example` to `env/production.s3.tfbackend` (git-ignored) and `env/secrets.tfvars.example` to
`secrets.auto.tfvars`, runs `tofu init -backend-config=env/production.s3.tfbackend` with the S3 key of the dedicated user `willowsum-state-owner` (own bucket `willowsum-tofu-state-owner`, created by hand first; read silently with `read -rs`), **`tofu import`**s the
existing budget, its three alert rules and the quota (addresses and ID forms: «Import» below), runs `tofu plan -var-file=env/production.tfvars` (only creates for the dynamic group and the two
policies; no change to the imported; any replace or destroy: stop) and `tofu apply`. Last, a PR sets `owner_iam_applied = true` in `infra/start`.
Needs `master_key_id` and `storage_key_id` from the first step.

**How the owner applies it: [docs/ops/owner-infra-apply.md](../../docs/ops/owner-infra-apply.md)** (order, S3 key, import of the
existing budget and quota, plan, apply).

## Import

The budget, its three alert rules and the quota were made by hand and are imported, never re-created. The code mirrors
the console exactly (`limits.tf`, `env/production.tfvars`): no `freeform_tags`, `defined_tags` ignored (Oracle adds its own
tags), `description`/`message` left null where the console has none. ID formats are from the provider docs, oci 9.11.0
(the lock file version). Get the IDs from the console (Billing → Budgets; Governance → Quotas); do not paste them anywhere.

```
tofu import -var-file=env/production.tfvars 'oci_budget_budget.monthly' '<budget OCID>'
tofu import -var-file=env/production.tfvars 'oci_budget_alert_rule.rules["actual_1"]'     'budgets/<budget OCID>/alertRules/<rule OCID>'
tofu import -var-file=env/production.tfvars 'oci_budget_alert_rule.rules["forecast_100"]' 'budgets/<budget OCID>/alertRules/<rule OCID>'
tofu import -var-file=env/production.tfvars 'oci_budget_alert_rule.rules["forecast_50"]'  'budgets/<budget OCID>/alertRules/<rule OCID>'
tofu import -var-file=env/production.tfvars 'oci_limits_quota.always_free_only' '<quota OCID>'
```

Which rule is which (by display name): `actual_1` = `alertrule20261210134740` (ACTUAL 1 %), `forecast_100` =
`alertrule20261106133149`, `forecast_50` = `alertrule20261106133111`. The first `tofu plan` must show only the creates of
`oci_identity_dynamic_group.server`, `oci_identity_policy.server` and `oci_identity_policy.services`.

## Follow-ups (not in this change)

- The message of `forecast_50` still says «5 EUR» (the budget is 1 EUR): reword after the import.
- Add `freeform_tags = local.tags` to the imported resources after the import, once a plan shows it is the only change.
