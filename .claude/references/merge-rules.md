# Merge conditions and owner approval (AGENTS.md step 7, full text)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-23

Read when you merge a PR, write an «Owner decision» section, a PR acts on the cloud or production, or you decide
which reviews a PR gets («Review tiers» below).

7. The lead merges the PR (squash) only when CI is green on the latest commit and every required verdict is Ready
   on the exact head (exception: «Light PR» below): the review session gave «Ready» (plus the security review for sensitive areas) **on the
   commit being merged**: before merging, compare the SHA each review names with the PR head; any later
   commit, even a small fix, needs a re-review of that fix. PRs that change requirements, AGENTS.md or
   skills (label `owner-decision`) are merged only when the PR body records the owner's decision they implement (and the decision
   log in `docs/decisions/` has it). A purely mechanical sync of a list in AGENTS.md that a test requires needs no
   owner decision: only adding or removing a CI job name in the job list of step 6; nothing else qualifies. The PR body still notes it under «Owner
   decision» as a mechanical sync. A critical technical decision needs no owner line, but a `Технічне рішення (…; схвалено незалежним рецензентом, review <id>)` line (`pr-pipeline` §2). Any change to a rule needs one. For a docs-only PR that moves scope between releases, a security review (when needed) covers only the moved lines that state a protection. The owner's approval on the PR is needed only for what acts on the
   cloud or production automatically on merge or push. It is either a comment from the owner's own GitHub account with a line that is exactly
   «Схвалюю» or «Approved», or the owner's decision from chat recorded in the PR body as a line
   `Рішення власника (YYYY-MM-DD): схвалено …`. Agents never write a «Схвалюю» or
   «Approved» line, and write the body line only for a decision the owner actually gave. Approval on the PR is needed for: a workflow that
   applies infrastructure, deploys or releases to production, publishes an image or takes cloud trust (an OIDC
   token, a secret other than the job token, the `production` environment) and that has any trigger other than
   `workflow_dispatch` (push, schedule, `workflow_run`, `workflow_call`, …), so that the merge itself would act; and
   production DNS changed by the merge. **Owner decision 2026-12-19 («Лише при запуску»,
   [log](../../docs/decisions/log/2026-12-19-owner-approval-at-run.md)):** a PR that changes workflows, trust settings
   or infrastructure code acting on the cloud or production needs no approval on the PR when nothing runs on merge
   (so not code under `infra/start/**`, which `infra.yml` plans with cloud credentials on push),
   that is, the action happens only when the owner starts it by hand (a `workflow_dispatch` run, `tofu apply` in
   `infra/start-owner`, the `apply` input of `infra.yml`, a browser task the owner carries out): the owner's own
   manual start is the approval. Agents never start a workflow that acts on the cloud or production (`gh workflow run`,
   the dispatch API, a re-run) and never run `tofu apply`: only the owner does. Such a PR keeps its `sensitive` label and its `security-review`. No workflow may
   start a manual-only cloud workflow by itself: only `ci-tags.yml` may hold `actions: write`, and it dispatches only
   `tag-notes.yml`, named literally (`tools/pr-rules/test/owner-approval-at-run.test.mjs`), and none
   applies on a push (`nfr11-environments.test.mjs`). CI check jobs and the local environment need no approval.
   The daily check (`tools/pr-rules/lib/daily.mjs`) flags a merged PR by `ownerApprovalNeeded` in
   `tools/pr-rules/lib/paths.mjs`; a workflow whose triggers it cannot read counts as automatic. If the owner commented
   «stop» or asked a question on the PR, do not merge until they answer. A production release or deploy that
   runs on merge still needs the owner's approval on the PR; one the owner starts by hand needs only that start. Never push to `main` directly. The repository is public, so GitHub can enforce this (branch
   protection: changes only through a PR, required checks); the owner switches it on
   ([browser task 02](../../docs/ops/browser-tasks/02-main-protection.md)). Until then, and for whatever
   the protection does not cover, the process is the protection.
   Once these conditions hold: do not ask the owner to confirm the merge; merge at once and tell the
   owner it is merged. **Merge on Ready, follow up separately**: when both verdicts are Ready
   and only non-blocking findings remain, the lead merges; a follow-up is recorded only for money, data or security, or a
   broken requirement item (a PR or issue, not the same PR); a smaller item is fixed in the same fix round or not
   recorded. «Changes requested» itself is limited to three grounds (`review-pr` §3); every
   other finding is «Ready» plus a follow-up or a reviewer patch. A non-blocking finding never starts a commit before the merge, except a light PR's findings and the reviewer
   patches (`review-pr` §7): the lead merges it when the reviewer's verdict names that new head, CI is green on it and no
   new review round is needed. Exception, tier Фундамент only («Review tiers» below): a non-blocking item the reviewer marks as
   cheap and safe to fold in may still be added before merge, at the lead's choice (it then needs a re-review of
   that commit, as above). The exception is dropped for the tiers Функціональність, Локальні інструменти and Документи; every such commit
   cost another review round. Exception for a merge from `main`: a docs-only PR not
   labelled `sensitive` whose files `main`'s changes do not touch needs no confirmation agent, but the lead's
   check and PR review ([merge checklist](../skills/pr-pipeline/references/merge-checklist.md), «The lead
   confirms a sync itself»); likewise a code PR without `sensitive` whose diff against its merge-base is byte-identical
   before and after the sync, with green CI on the new head, and a `sensitive` PR whose sync is
   mechanical and brought no foundation file,
   both in the [merge checklist](../skills/pr-pipeline/references/merge-checklist.md), «The lead confirms a sync
   itself». When a sync is needed at all: the same checklist, «Sync only when needed». Any other later commit still
   needs a re-review, except on a light PR.

## Light PR

Owner, 2026-12-23, until the first server launch
([log](../../docs/decisions/log/2026-12-23-owner-light-process.md)). Light: neither `sensitive` nor `owner-decision`,
by labels and by the files at the head; in doubt — full. The full process stays for `sensitive` and `owner-decision`.

- One `review-pr`, no security review, no confirmation after fixes or a sync: the latest `Verdict: Ready` also counts
  on an earlier commit that is still one of the PR's commits (rewritten history or an unreadable list → refused).
- «Changes requested» only for a real blocker (wrong result, data loss, security hole, broken requirement); it blocks
  until a newer Ready, one short confirmation. Otherwise `Verdict: Ready` with findings, which the author fixes before
  the merge.
- A reviewer who sees that a light PR in fact touches money, import, sign-in or data says so: the lead labels it
  `sensitive` and it goes the full way.
- e2e on a PR: by the changed paths (`jobsToRun` in `ci-paths.mjs`); the rest is caught by «e2e on main».

## Review tiers

The foundation stays production-grade; the rest gets a lighter process: the four tiers and their reviews below. The
audit found most review time and tokens went where there was no risk (full rounds on mechanical syncs, three
security rounds with mutation testing on a developer-only script).

| Tier | Which PRs | Reviews |
| --- | --- | --- |
| **Фундамент** | PRs labelled `sensitive` (paths decide; without the label: «Light PR»). A change in a foundation file (below), money and sums, a module's database schema, access rights, production infrastructure and deploy workflows | Unchanged: `review-pr` + `security-review`, mutation testing for critical modules |
| **Функціональність** | New screens and components, server parts of functions on top of the foundation that do not change its rules; any change of UI texts that touches `uk.ts`/`en.ts` (for a screen not yet built, `review-pr` checks the strings equal the canvas «Тексти» block) | `review-pr`; `security-review` only when CI set `sensitive` because the PR touches the foundation |
| **Локальні інструменти** | `tools/local-env`, `tools/synthetic`, scripts for development only, test helpers — even when CI set `sensitive:pipeline` by path | `review-pr` + **one** `security-review` round without mutation testing; findings that do not concern production go to follow-ups |
| **Документи** | Plan statuses, README, the decision log (not requirement text); a canvas snapshot change only (`design/canvas/`, no code, no `uk.ts`/`en.ts`) | The lead checks it against the [merge checklist](../skills/pr-pipeline/references/merge-checklist.md); no separate review session |

The lead picks the tier from the diff and names it in the reviewer's brief; a PR in two tiers takes the stricter
one; in doubt — Фундамент. Requirement text, AGENTS.md and skills keep their own
review (`change-requirement` §8; `owner-decision` above). The owner's approval for cloud or production, the hard
rules do not depend on the tier; «Ready on the exact head» does not apply to a light PR. UI texts: a text change that touches `uk.ts`/`en.ts` is Функціональність, never Документи, since those files
are code (they fail `isDocsOnly`); only a snapshot-only change of `design/canvas/` is Документи.

### Foundation files

Module roles, row policies and `ws_context`; the ledger (ARC-11, FIN-04); audit;
encryption and keys (ARC-06); sign-in and sessions (ACC-01, ACC-04); migrations; the queue and outgoing events
(ARC-04). These are the paths below (globs as in `tools/pr-rules/lib/paths.mjs`, one per line; the merge checklist reads this
block), plus `packages/domain-kernel` (the Money type); a path that a new module adds for the same job is added here
in the PR that adds it.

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
