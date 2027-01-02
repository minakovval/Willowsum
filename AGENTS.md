# Rules for AI agents working in this repository

**Створено:** 2026-11-01 · **Оновлено:** 2027-01-02

Read this file; everything else is opened only when a line here or a skill sends you there. A task that conflicts with
these rules: stop and ask the owner. The light process below also holds after the first server launch (owner,
2027-01-01). No new rules, reports or audits, except the detailed cost accounting.

## Where things are

| What | Where |
| --- | --- |
| Product requirements (single source of truth) | `docs/requirements/`: sources (`bud/BUD-16.md`, edited) and generated release views (`BUD-16.poc.md`, never edited); one slice: `node tools/req-check/index.mjs --show BUD-16@PoC` |
| Roles, rules П-1…П-26, glossary | `docs/requirements/00-general.md` (grep, do not read whole) |
| Architecture, ADRs | `docs/requirements/arc/`, `docs/adr/` (never contradict an accepted ADR; propose a new one) |
| Owner's decisions: standing permissions and product decisions | one new file each: `docs/decisions/log/YYYY-MM-DD-<slug>.md`; history, never quoted as a requirement |
| Plans: releases, waves (one weekly-limit week) | `docs/plans/releases.md`, `docs/plans/wave-N.md`; tag on `main`: `release-<key>` |
| Backend, one modular monolith | `apps/api/src/modules/<module>/{domain,application,adapters}`; a card `README.md` in each module |
| Web app, components, translations, money and dates | `apps/web`, `packages/ui`, `packages/i18n`, `packages/domain-kernel`; API contract `packages/api-contract` |
| Infrastructure; synthetic data; canvas | `infra/`; `tools/synthetic`; `design/canvas/` |

Open only when needed: [module map](.claude/references/module-map.md) (read when you need which module owns a
capability), [requirement format](.claude/references/requirements-format.md) (read when you change requirement text),
[canvas process](.claude/references/canvas-process.md) (read when you change the canvas or build a screen from it),
[design before code](.claude/references/design-before-code.md) (read when the work belongs to a later release),
[external services](.claude/references/external-services.md) (read when a PR adds a service),
[other places](.claude/references/where-things-are.md) (read when this table does not name it).

## Process: one topic = one branch = one PR

1. The task names a requirement ID and has a recorded estimate (code in SP, research with a question and a dollar cap);
   without either, do not start. At 2× the estimate stop, ask the owner and say why it grew. **One PR per topic**:
   300–800 lines of code with tests is the guide. Small fixes go together in one PR, also from different topics;
   `sensitive` work, agent rules and S1 always go alone (`pr-pipeline` §1). Split what is bigger. More than 800 lines in more than one module
   (tests and the generated contract not counted) needs the label `size-exception` and a body line
   `Рішення власника (YYYY-MM-DD): … size-exception …`.
   No code for a later release until the owner approved its design and started development.
2. Read the requirement slice, what its «Зв'язки» names, the module card and that module's code. Nothing wider.
3. Tests first (`implement-requirement`): one automated test per acceptance criterion and edge case.
4. The PR title starts with the ID (`BUD-03: safe-to-spend widget`). Every agent commit ends with exactly two lines:
   `Co-Authored-By: Claude <family>` (`Claude Opus`, no version, no email) and `Claude-Session: <session URL>`; this
   overrides the session's default. A pushed bad commit is cleared by a later one with `Trailer-Fix: <sha>` in its body.
   Before pushing: `git fetch origin main`, then
   `node tools/pr-rules/index.mjs local --title "<title>" --body-file <file>`.
5. **Reviews**: CI decides by the changed files.
   - **Light PR** (everything not named below): no review. Green CI is enough. If the author sees that it does touch
     money, import, sign-in or people's data, they put the label `sensitive` on it.
   - **Documents only**: no review, no template, no heavy tests: a title, a sentence or two, and the owner's decision
     line if a requirement changes.
   - **Full PR**: label `sensitive` (auth, permissions, encryption, money, import, schema, pipeline, infrastructure) gets
     `review-pr` and `security-review`; rules of agents, merging, security and access (this file, `.claude/`, the
     requirements listed in `REVIEWED_DOC_PATHS`) get `review-pr`. Review in a **different** session from the author's.
     A review names the full head SHA and ends with `Verdict: Ready` or `Verdict: Changes requested` (security:
     `Security verdict: …`). Only a security bypass, data loss or leak, or a broken requirement blocks. At most two
     rounds, then the reviewer gives a ready fix. Details: [merge rules](.claude/references/merge-rules.md) (read when
     you review or merge a full PR).
6. All CI checks green (jobs `requirements`, `changes`, `web`, `traceability`, `secrets`, `security`, `local-env`, `api`, `infra`, `e2e`;
   a job its path filter skips counts as passed, heavy tests deferred on a draft do not). A PR stays a draft until it is
   ready to merge; «Ready for review» starts the one full run. Never skip, disable or weaken a test to get green.
   Workflows: [CI minutes](.claude/references/ci-minutes.md) (read when you change one).
7. The thread that owns the PR merges it (squash) as soon as CI is green and, for a full PR, every verdict is Ready **on
   the exact head SHA**: `tools/lead/mq.sh`. Nobody asks the owner to confirm a merge; an owner's «stop» or question on
   the PR stops it. Never push to `main`.
   - A change of requirements, this file or `.claude/` (label `owner-decision`) needs a body line
     `Рішення власника (YYYY-MM-DD): …` and a decision-log file. Write that line only for a decision the owner gave.
     Agents never write «Схвалюю» or «Approved».
   - What acts on the cloud or production automatically on merge or push needs the owner's approval on the PR. What
     the owner starts by hand needs none: the owner's own manual start is the approval. So agents never start a workflow that acts on the cloud
     or production (run, dispatch, re-run) and never run `tofu apply`. One exception: the
     [first-launch agent](.claude/references/first-launch-agent.md) on the owner's own computer.

**Parallel branches**: 2–3 threads work at once (`automerge.mjs` stops at 5 branches per release, 15 in the repository),
each branch in its own worktree with its own test database: `pnpm db:test`, integration tests
`pnpm db:test run -- pnpm test:integration`.
**Worktree cleanup**: restore every probe, then `git worktree remove <path>`, never `--force`; report uncommitted changes.

**Changing a requirement**: only its source, with the owner's decision, and every dependent slice (`change-requirement`).
**Scripts over agents**: mechanical work repeated three times becomes a script in `tools/` with tests.
**Evaluator**: `evaluator/` holds independent scenarios. Every agent except the evaluator never reads, searches or
changes it.

## Hard rules

- **Money:** never JS `number`, `parseFloat` or floats for amounts; use Money/Decimal from `packages/domain-kernel`.
  Store the original currency; convert only with an explicit dated rate; round only for display unless a requirement
  says otherwise.
- **Modules:** talk only through public interfaces (`index.ts`) and events; never import another module's internals or
  touch its schema. Create a module only with the scaffold generator; update its card when its interface changes.
- **Plans:** no plan names or limits in code; check the entitlement interface with the requirement's feature key. Limits
  block creating new items, never delete or hide data (API `402 PLAN_LIMIT_REACHED`).
- **Data access:** every query is scoped to one household and to the caller's role and scope (enforced in the database
  too). A user never learns that records outside their scope exist: no records, counts or sums.
- **Audit:** every data change writes an audit entry.
- **Privacy:** no personal data in logs, analytics or error reports. Agents use only synthetic data and provider
  sandboxes, never production data, secrets or real credentials. Secrets never go to chat, issues, PRs or the repository.
- **Production:** agents act in production only through allowlisted actions with owner approval (first launch: step 7).
- **Vault:** highly sensitive items are encrypted on the device; the server never receives plaintext. Never store card
  CVV/CVC or PIN in any form.
- **Crypto and dependencies:** never write your own cryptography; use well-known maintained libraries with allowed
  licences; justify a new dependency or external service in the PR or an ADR.
- **Providers:** external services only through adapters; no provider SDK outside an adapter.
- **Regulatory boundary:** facts only; no personalised investment, credit, tax or insurance advice; no third-party
  offers; the product never moves money.
- **UI:** every screen has empty, loading and error states; no "Coming soon"; WCAG 2.2 AA; all user-facing strings via
  i18n (uk and en complete). A PR that adds, changes or removes a text: before the push run
  `node tools/copydeck/index.mjs check` (a new screen gets a name in `sections.mjs`, an empty one leaves it) and read
  `… changes --base origin/main` in both languages; the copydeck page itself refreshes daily, never edit it by hand.
- **Ambiguity:** on a real product question (direction, scope, legal, money, access, infrastructure) do not guess: ask
  the owner. Small details (formats, wording, icons, default views) decide yourself and write
  `Рішення ведучого (…)` with a weight `гроші|дані|обсяг|дрібне` in the PR body
  ([`pr-pipeline` §2](.claude/skills/pr-pipeline/SKILL.md)).
- **Tests are the spec:** change an existing test only when the requirement it checks changed, and name that change in
  the commit and the PR body.

## Definition of Done

- Every acceptance criterion and edge case has an automated test; CI green; no new High/Critical security findings.
- When data access changed: permission tests for every role and a scoped member. Entitlement check, audit entries, a
  feature flag for new functions, API contract and help texts updated.
- UI: states, WCAG 2.2 AA, i18n, 1280 px in the light theme (other widths and themes after PoC v2, П-25).
- A release: no open S1, S2 only if the owner allows, «так» on every scenario ([acceptance](docs/process/release-acceptance.md)).
