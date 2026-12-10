# «Старт» profile: production

**Створено:** 2026-11-06 · **Оновлено:** 2026-12-10

CICD-07@PoC: the cloud infrastructure around the «Старт» server as OpenTofu code, in Oracle Cloud
Infrastructure. One environment, production (owner decision Q-068 «а», 2026-12-10: no staging stack).

**The server is manual** (owner decision Q-064 «в», 2026-12-10). It was created by hand and is **not** managed
or imported here: there is no `oci_core_instance`, no network and no public-IP resource, so no plan can replace
or destroy it. The code knows it only by its OCID, passed as `TF_VAR_server_ocid` (never committed), which the
dynamic group needs. Its disk key, Docker, automatic updates, the security list (SSH 22 stays open, owner
decision «в» 2026-12-10) and the public address are set by hand or in later rows of
[release-cloud.md](../../docs/plans/release-cloud.md) (C3).

| What | Where | Rule |
| --- | --- | --- |
| Compartment for what IaC manages (created, or an existing one in `compartment_ocid`; never the root) | `compartment.tf` | CICD-04 |
| OCI Vault with HSM keys: application master key, storage key | `kms.tf` | ARC-06 FR1, CICD-12 FR4, NFR-16 FR2 |
| Files bucket (private, KMS-encrypted, versions kept 35 days) | `storage.tf` | ARC-06 FR4 |
| Copies and the secrets package in **separate Madrid buckets** (private, kept 35 days, no hidden versions; while the retention rule is in place nobody can delete or change a copy earlier, and only someone who can manage the bucket can remove the rule) | `storage.tf` | CICD-07 FR2, NFR-16, ARC-06 FR5; owner decision Q-065 «а» |
| Server identity (dynamic group by `server_ocid`) and least-privilege policies: the server cannot delete copies | `access.tf` | CICD-12, NFR-16 |
| Budget 1 EUR a month with alerts at 50 % and 100 % of the forecast; quota policy «always free only» | `limits.tf`, `env/production.tfvars` | release cloud C1 |
| State in Object Storage, encrypted on the client (AES-GCM), enforced | `versions.tf` | CICD-12 |
| The vault, both keys, all buckets, the compartment, the budget and the quota have `prevent_destroy`: a plan can never delete them; removing one takes a deliberate code change first | `kms.tf`, `storage.tf`, `compartment.tf`, `limits.tf` | ARC-06 FR1, CICD-07 FR2 |

Region: **eu-madrid-3**, the tenancy's home region (NFR-17), for everything. Losing the whole Madrid region
(and with it the master key and the copies) is an accepted risk for «Старт» (owner, 2026-11-06; for copies
in the same region, 2026-12-10, Q-065 «а»). Frankfurt is not subscribed and not in the code; adding it is a
reviewed code change before users outside the family (CICD-07 FR2 then holds again). Everything stays inside
Always Free in the home region, under the 1 EUR budget.

## Variables

Never committed: `tenancy_ocid`, `server_ocid`, `compartment_ocid` (optional), `budget_alert_recipients`,
`state_passphrase`. Placeholders: `env/secrets.tfvars.example`. Committed values: `env/production.tfvars`
(region, budget amount, quota statements).

## Import (owner, before the first apply; nothing is applied by agents)

The budget, its alert rules and the quota exist already. Import them (`tofu import`, with the owner's own
profile) instead of creating: `oci_budget_budget.monthly`, `oci_budget_alert_rule.forecast["50"]` and
`["100"]`, `oci_limits_quota.always_free_only`. Compare `quota_statements` with the real policy text first.
The first `tofu plan` must then show **no change** to these; if it shows anything else, or any replace or
destroy, stop and tell the lead. The server, its VCN and its security list are not imported.

## Checks

Every PR runs the CI job `infra`: the static rules in `tools/infra-check` (`node --test tools/infra-check`),
`tofu fmt -check` and `tofu validate` with the pinned OpenTofu and OCI provider. No cloud access is used
there; nothing is planned or applied.

## Bootstrap (owner, once)

These steps need the owner's own cloud account and are never done by agents (CICD-12):

1. Create the OCI account: Pay As You Go, home region Madrid, MFA and a budget alarm (1 EUR). Step by step: [owner-setup.md](owner-setup.md).
2. Create the state bucket `willowsum-tofu-state` (private, versioned) in Madrid (`eu-madrid-3`) and a customer secret
   key for the S3-compatible API, kept in the secrets store.
3. Put the state passphrase (≥ 32 random characters) in the secrets store, one per environment.
4. Set up the OIDC trust between GitHub and the cloud for the `main` branch (CICD-12), so the pipeline
   can plan and apply without stored keys.

## Not in this folder yet (next CICD-07 PRs)

- Plan in the PR description and apply with the owner's approval, through OIDC (needs step 4).
- Daily drift check that finds manual changes (CICD-07 FR1).
- WAL archiving, daily base copy and incremental file copy on the server, **encrypted before sending**
  (CICD-07 FR2, NFR-16), and the age alarms (≤ 15 min, checked every 10 min). Until then the copy
  buckets rely only on the cloud's encryption at rest. The layout must fit the copy buckets, where nothing
  can be overwritten or deleted before 35 days: pgBackRest rewrites `backup.info` and runs `expire`, so
  either a scheme that never overwrites (timestamped names, a full backup often enough that one restorable
  full is always inside the window) or a separate bucket without retention for pgBackRest metadata. The
  daily secrets package likewise needs unique object names.
- Timing note: lifecycle deletes objects *older than* 35 days and runs asynchronously, so a copy can
  outlive day 35 slightly, while ARC-06 FR5 says «≤ 35 днів» and CICD-07 FR2 «термін 35 днів». Settle the
  wording of the two requirements (or 34 days for both rules) with the WAL/base copies PR.
- The daily secrets package, encrypted with the owner's public key (NFR-16, CICD-12): the bucket
  exists, the job does not.
- Weekly automatic restore into a temporary environment, with RPO/RTO recorded and an alarm on
  failure (CICD-07 FR3), and the quarterly full restore rehearsal by runbook (CICD-07 FR3).
- The state backend without a long-lived key (CICD-12: the pipeline holds no stored cloud keys): settled
  in the plan/apply PR, together with narrowing the server's key permission to encrypt/decrypt only.
- Copies in a **separate cloud account** with its own rights (CICD-07 FR2): the copies now use a
  separate bucket in the same region (Madrid) and a policy that forbids the server to delete them; moving
  them to a second region (Frankfurt) or account needs the owner to create it.
- DNS and the CDN in front of the server, and narrowing the security list (a C3 row: the list is manual, not in IaC).
- The provider lock file `.terraform.lock.hcl` (generated by `tofu init` in CI and committed in the
  plan/apply PR).
