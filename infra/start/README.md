# «Старт» profile: production

**Створено:** 2026-11-06 · **Оновлено:** 2026-12-22

CICD-07@PoC: the cloud infrastructure around the «Старт» server as OpenTofu code, in Oracle Cloud
Infrastructure. One environment, production (owner decision Q-068 «а», 2026-12-10: no staging stack).

**The server is manual** (owner decision Q-064 «в», 2026-12-10). It was created by hand and is **not** managed
or imported here: there is no `oci_core_instance`, no network and no public-IP resource, so no plan can replace
or destroy it. Only the owner root knows it, by its OCID (`infra/start-owner`, the dynamic group). Its disk key, Docker, automatic updates, the security list (SSH 22 stays open, owner
decision «в» 2026-12-10) and the public address are set by hand or in later rows of
[release-cloud.md](../../docs/plans/release-cloud.md) (C3).

| What | Where | Rule |
| --- | --- | --- |
| Compartment for what IaC manages (created, or an existing one in `compartment_ocid`; never the root) | `compartment.tf` | CICD-04 |
| OCI Vault with HSM keys: application master key, storage key | `kms.tf` | ARC-06 FR1, CICD-12 FR4, NFR-16 FR2 |
| Files bucket (private, KMS-encrypted, previous versions expire after 34 days) | `storage.tf` | ARC-06 FR4 |
| Copies and the secrets package in **separate Madrid buckets** (private, kept and expired after 34 days to stay close to the 35-day term (about 36 days are possible, `storage.tf`), no hidden versions; while the retention rule is in place nobody can delete or change a copy earlier, and only someone who can manage the bucket can remove the rule) | `storage.tf` | CICD-07 FR2, NFR-16, ARC-06 FR5; owner decision Q-065 «а» |
| Live erasure log (`…-erasure-log`, private, KMS-encrypted, no versions, 34-day retention rule, not locked, no expiry rule; one object per record; needs `owner_iam_applied`; the server only adds, lists and reads) | `storage.tf` | NFR-16 FR 9, NFR-03 FR 10, ADR-0013, #2166 |
| The same two copy buckets and the erasure-log copy in the **second EU region** (`backup_region`, default Frankfurt; provider alias `oci.backup`) with the same protection, behind `backup_region_enabled`, **off**: nothing is planned until users outside the family; the erasure-log copy has no customer key, it is encrypted at rest with an Oracle-managed key | `storage.tf`, `providers.tf` | CICD-07 FR2, NFR-16; owner decision Q-065 «а» |
| **Not here (C2b):** server identity (dynamic group), the least-privilege policies, the budget and the quota are in the **owner root** [`../start-owner`](../start-owner/README.md), applied by the owner locally; CI never touches it | `../start-owner` | CICD-12, NFR-16, release cloud C1 |
| State in Object Storage, encrypted on the client (AES-GCM), enforced | `versions.tf` | CICD-12 |
| The vault, both keys, all buckets, the compartment, the budget and the quota have `prevent_destroy`: a plan can never delete them; removing one takes a deliberate code change first | `kms.tf`, `storage.tf`, `compartment.tf` (the budget and the quota in the owner root) | ARC-06 FR1, CICD-07 FR2 |

Region: **eu-madrid-3**, the tenancy's home region (NFR-17), for everything. Losing the whole Madrid region
(and with it the master key and the copies) is an accepted risk for «Старт» (owner, 2026-11-06; for copies
in the same region, 2026-12-10, Q-065 «а»). Frankfurt is not subscribed; its copy buckets are declared behind
`backup_region_enabled = false` and the provider alias makes no call while they are off. Before turning the switch on,
decide whether the log copy needs an own key: its records are plain JSON with identifiers and times. Turning it on, before users
outside the family (CICD-07 FR2 then holds again): the owner subscribes the region, applies `infra/start-owner` with
its own `backup_region_enabled = true` (the server's add/read statement and the lifecycle service statement), then a
reviewed PR sets the switch here, and a later server change sends the copies there. Copies in Frankfurt are outside
Always Free and the 1 EUR budget; until then everything stays inside Always Free in the home region.

## Variables

Never committed: `tenancy_ocid`, `state_passphrase`. The real `compartment_ocid` is committed in
`env/production.tfvars` (an address; owner, 2026-12-10). Placeholders: `env/secrets.tfvars.example`. Committed values:
`env/production.tfvars` (region, compartment, `owner_iam_applied`). `owner_iam_applied = true` since the owner applied
the owner root (2026-12-10); the default in `variables.tf` stays `false`. The files bucket and the lifecycle rules need its Object Storage policy (order below).

## Two roots and the order of the first apply (C2b)

`infra/start` (this folder) is what CI applies. IAM, the budget and the quota are in [`../start-owner`](../start-owner/README.md),
applied by the owner locally ([guide](../../docs/ops/owner-infra-apply.md)); the budget and the quota already exist and are
imported there, not created. The owner applied the owner root on 2026-12-10; no state is moved between the roots. Order: (1) CI applies this root (vault, keys, copy buckets);
(2) the owner applies the owner root (needs the key OCIDs from step 1); (3) a PR sets `owner_iam_applied = true` and CI adds the
files bucket and the lifecycle rules. The first `tofu plan` of each root after its import must show no change to what exists, and no replace or
destroy; otherwise stop and tell the lead. The server, its VCN and its security list are not imported.

## Checks

Every PR runs the CI job `infra`: the static rules in `tools/infra-check` (`node --test tools/infra-check`),
`tofu fmt -check` and `tofu validate` of **both roots** with the pinned OpenTofu and OCI provider. No cloud access is used
there; nothing is planned or applied.

## Pipeline and state (release cloud C2)

Owner decisions of 2026-12-10: Q-066 «а′» (GitHub OIDC token exchange with the OCI identity domain, plus exactly two
narrow secrets in the GitHub environment `production`), the state passphrase in OCI Vault, Q-064 «в».

| Part | Where | Rule |
| --- | --- | --- |
| State | bucket `willowsum-tofu-state` (private, versioned, Oracle-managed key) in `willowsum-production`; the state of the owner root is in a different bucket that CI cannot reach at all; `env/backend.s3.tfbackend.example` | CICD-07 FR1, CICD-12 |
| State encryption | AES-GCM on the client, enforced for state and plans (`versions.tf`); the passphrase is read at run time from the Vault secret `willowsum-tofu-state-passphrase` (browser task 05) | CICD-12 |
| Cloud access in CI | `ci/tofu-run.sh`: GitHub OIDC token → UPST at the identity domain → provider `auth = SecurityToken`; no long-lived OCI key anywhere | CICD-12, Q-066 |
| Workflow | `.github/workflows/infra.yml` (below) | CICD-07 FR1 |

GitHub environment `production` (required reviewer `minakovval`, branch `main` only) holds **two secrets**:
`OCI_EXCHANGE_CLIENT_SECRET` and `OCI_STATE_SECRET_KEY` (reaches only the state bucket). Everything else is a
variable (addresses, not secrets): `OCI_EXCHANGE_CLIENT_ID`, `OCI_STATE_ACCESS_KEY`, `OCI_STATE_PASSPHRASE_SECRET_ID`,
`OCI_TENANCY_OCID`. (`OCI_SERVER_OCID` and `OCI_BUDGET_ALERT_RECIPIENTS` of browser task 05 are no longer read: they belong to the owner root, C2b.)

**Why the provider's own workload identity is not used.** The OCI provider documents one federation method,
`auth = "OKEWorkloadIdentity"` (Kubernetes Engine service-account tokens;
[provider configuration](https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/terraformproviderconfiguration.htm)).
Its changelog adds «generic WorkloadIdentityFederation authentication for non-OKE kubernetes» in 8.22.0 (July 2026)
and keeps it Kubernetes-only; nothing there takes a GitHub OIDC token
([CHANGELOG](https://github.com/oracle/terraform-provider-oci/blob/master/CHANGELOG.md)). So the exchange is a
`curl` call in `ci/tofu-run.sh` (grant `token-exchange`, requested type `oci-upst`, a session key pair made for the run), and
the provider uses the documented `auth = "SecurityToken"` with that session profile. **The exchange has not been
run against the real domain yet; the first approved run is its test** (details of the call to verify: the `audience`
of the GitHub token, the field names).

### What runs when

- **Pull request:** no cloud access. CI job `infra` (`pr-checks.yml`): fmt, validate, static rules. The trust accepts only
  `sub = …:environment:production` and the environment only `main`, so a PR cannot exchange a token; a plan on a PR would need the
  owner's approval on every run and would not even be allowed to start.
- **Push to main** touching `infra/start`: `plan` in the environment `production` (approval), a summary of the plan **without values** (resource
  addresses with their action, and the counts) in the job summary and as a comment on the merged PR. The plan text is never
  printed or published (the repository is public; the text carries OCIDs and policy statements). Nothing is changed.
- **Apply:** never automatic. Run the workflow `infra` manually on `main` with `apply = true`: it plans, waits for the approval of the
  environment, then applies exactly that plan (encrypted artifact, one day), behind a second approval.

### Copy of the passphrase (owner, optional)

Without the passphrase the state cannot be opened. Keep a copy in the password manager: in Cloud Shell run
`oci secrets secret-bundle get --secret-id <secret OCID> --query 'data."secret-bundle-content".content' --raw-output | base64 -d; echo`,
copy the result straight into the manager, close the shell. Never paste it into chat or an issue.

### Known gaps of C2

- The group `willowsum-ci` has no `manage policies` and no rights at tenancy level (policies `willowsum-ci-access`), by design.
  The dynamic group, the policies, the budget and the quota are therefore in the owner root (C2b, owner decision 2026-12-10) and CI
  does not plan them. CI's `plan` of this root needs no read access to them.
- The state has no lock (OCI's S3-compatible API has no conditional writes, not verified); the concurrency group protects only CI runs.

## Bootstrap (owner, once; done 2026-12-10)

Browser tasks [04](../../docs/ops/browser-tasks/04-oci-wif-setup.md) (compartment, users, exchange application and trust,
policies, state bucket and key, environment `production`) and [05](../../docs/ops/browser-tasks/05-oci-vault-state-passphrase.md)
(Vault, key, passphrase secret, the narrow `read secret-bundles` statement, variables). The account itself: [owner-setup.md](owner-setup.md).

## Not in this folder yet (next CICD-07 PRs)

- Daily drift check that finds manual changes (CICD-07 FR1).
- The incremental file copy and the age alarms (≤ 15 min, checked every 10 min; CICD-07 FR2, NFR-16 FR5). WAL
  archiving and the daily base copy, encrypted before sending, are in [`../server/backup`](../server/backup/README.md)
  (C6a part 1); they never overwrite a copy (timestamped snapshots of the info files).
- The daily secrets package, encrypted with the owner's public key (NFR-16, CICD-12): the bucket
  exists, the job does not.
- Weekly automatic restore into a temporary environment, with RPO/RTO recorded and an alarm on
  failure (CICD-07 FR3), and the quarterly full restore rehearsal by runbook (CICD-07 FR3).
- Narrowing the server's key permission to encrypt/decrypt only. (The state bucket key is the one long-lived
  key, accepted by the owner in Q-066 «а′»: it reaches only the state bucket, and the state is encrypted on the client.)
- Copies in a **separate cloud account** with its own rights (CICD-07 FR2): the copies now use a
  separate bucket in the same region (Madrid) and a policy that forbids the server to delete them; the second-region
  buckets are declared and off (above); a separate account needs the owner to create it (Q-110 «б», beta).
- A CDN in front of the server and narrowing the security list (the list is manual, not in IaC). The reserved address, Docker, security updates and the TLS proxy are C3: [`../start-owner/network.tf`](../start-owner/network.tf), [`../server/`](../server/), guide [server-base.md](../../docs/ops/server-base.md).
