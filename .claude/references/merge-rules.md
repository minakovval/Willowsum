# Merge rules (AGENTS.md steps 5–7, detail)

**Створено:** 2026-11-13 · **Оновлено:** 2027-01-01

Read when you review or merge a full PR, or a PR acts on the cloud or production.

## Light PR

Owner, 2026-12-23 ([log](../../docs/decisions/log/2026-12-23-owner-second-simplification.md)); since 2027-01-01 with no
end date ([log](../../docs/decisions/log/2027-01-01-owner-light-process-stays.md)). `isLightPr` (`tools/pr-rules/lib/light.mjs`)
decides by the labels and the files at the head; an unknown or cut file list is a full PR.

- No review verdict is needed; green CI is enough. A review somebody did post counts: «Changes requested» blocks until a
  newer Ready.
- A light PR that in fact touches money, import, sign-in or people's data gets the label `sensitive` and goes the full way.
- e2e on a PR: by the changed paths (`jobsToRun` in `ci-paths.mjs`); the rest is caught by «e2e on main».
- A documents-only PR has the short description; the documents that still need a review are `REVIEWED_DOC_PATHS` in
  `tools/pr-rules/lib/paths.mjs` (rules of agents, merging, security and access rights).

## Review tiers

| PR | Reviews |
| --- | --- |
| Light and documents only | none |
| `sensitive` | `review-pr` + `security-review`, mutation testing only for critical modules (data isolation, money, authentication, encryption) and only by `security-review` |
| `sensitive` only because of a development tool (`tools/local-env`, `tools/synthetic`, test helpers) | `review-pr` + one `security-review` round without mutation testing |
| Reviewed documents (`REVIEWED_DOC_PATHS`), no code | `review-pr`; the security part only for lines that state a protection |

A finding that blocks: a security bypass, data loss or leak, or a broken requirement item. Everything else is «Ready»
plus a reviewer patch or a note; it never starts a round. A recurring finding becomes a CI check or a test.

## Conditions of a full PR

- CI green and every required verdict Ready on the exact head. Any later commit needs a confirmation, except a mechanical
  sync (`merge-ready.mjs --sync-confirm`, [merge checklist](../skills/pr-pipeline/references/merge-checklist.md)) and reviewer patches
  applied verbatim (the same script, on a review marked `Patch closes review: yes`).
- `owner-decision`: the body line and the decision log. Only a mechanical change of a CI job name in AGENTS.md step 6
  needs none; the body says so.
- Only the exception label `gate-exception` on #1857 passes a third «Changes requested» round.
- An owner's «stop» or question on the PR: do not merge until they answer.

## Cloud and production

The owner's approval on the PR is needed when the merge itself would act: a workflow that applies infrastructure,
deploys, releases, publishes an image or takes cloud trust (an OIDC token, a secret other than the job token, the
`production` environment) with any trigger other than `workflow_dispatch`; code under `infra/start/**`, which `infra.yml`
plans with cloud credentials on push; production DNS changed by the merge. The approval is a comment from the owner's
own account that is exactly «Схвалюю» or «Approved», or the owner's decision from chat in the body line
`Рішення власника (YYYY-MM-DD): схвалено …`.

What runs only when the owner starts it by hand needs no approval on the PR
([owner, 2026-12-19](../../docs/decisions/log/2026-12-19-owner-approval-at-run.md)), and keeps its `sensitive` label and
`security-review`. Agents never start such a workflow and never run `tofu apply`; one exception: the
[first-launch agent](first-launch-agent.md). No workflow may start a manual-only
cloud workflow: only `ci-tags.yml` holds `actions: write`, and it dispatches only `tag-notes.yml`
(`owner-approval-at-run.test.mjs`); nothing applies on a push (`nfr11-environments.test.mjs`). The daily check flags a
merged PR by `ownerApprovalNeeded` in `paths.mjs`; a workflow whose triggers it cannot read counts as automatic.

## Foundation files

`merge-ready.mjs --sensitive` reads this block: a sync that brings one of these files into a `sensitive` PR needs a
confirmation by an agent. A new module that does the same job adds its path here in its own PR.

```foundation-paths
apps/api/src/platform/db/**
apps/api/src/platform/modules/**
apps/api/module-rules.json
apps/api/scripts/db-bootstrap.ts
apps/api/src/modules/access-scope/**
apps/api/src/modules/household/**
apps/api/src/modules/ledger/**
packages/domain-kernel/**
apps/api/src/modules/audit/**
apps/api/src/platform/adapters/kms/**
apps/api/src/platform/config/**
apps/api/src/modules/vault-items/**
apps/api/src/modules/file-storage/**
**/*crypt*
**/*cipher*
**/*kms*
**/*crypt*/**
**/*cipher*/**
**/*kms*/**
apps/api/src/modules/identity/**
**/auth/**
apps/api/src/platform/http/cookies.ts
apps/api/src/platform/http/origin.ts
apps/api/src/platform/http/rate-limit.ts
**/migrations/**
apps/api/scripts/migrate.ts
apps/api/scripts/check-migrations.ts
apps/api/scripts/check-schema.ts
apps/api/scripts/lib/migration-compat.ts
apps/api/schema-exemptions.json
apps/api/src/platform/queue/**
apps/api/src/platform/events/**
apps/api/src/modules/*/adapters/queue/**
apps/api/events.snapshot.json
```
