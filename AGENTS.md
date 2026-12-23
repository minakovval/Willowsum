# Rules for AI agents working in this repository

**Створено:** 2026-11-01 · **Оновлено:** 2026-12-23

The single rule set for every agent and human changing this repository; rarely needed parts are in
`.claude/references/`, each linked with «read when …». A task that conflicts with these rules: stop and ask the owner.

Current phase: PoC development in waves, in the build sequence of the generated `release-poc.md`; the canvas
(`design/canvas/`) is the visual reference. No code for a later release (PoC v2, MVP, …) until the owner has approved
its design and started its development — [design before code](.claude/references/design-before-code.md) (read when
you work on design or the canvas); [canvas process](.claude/references/canvas-process.md) (read when you change the
canvas, build or review a screen against a board, or run a batch of design changes).

## Terms

- **Release** (реліз): the unit of planning, with a latin key (`poc`, `accounts` …); order in `docs/plans/releases.md`.
  Until the migration after the PoC, a requirement's «Реліз:» field (PoC, PoC v2, MVP …) names a requirement slice
  (`release-<r>.md`), not a plan release.
- **Wave** (хвиля): one weekly-limit week, Thursday reset to Thursday reset; plan `docs/plans/wave-N.md` (waves 1–3:
  `poc-wave-N.md`). An «етап», a «група» of a wave plan or a «Build sequence» level is not a wave.
- **Tag**: `wave-N` on `main` at the end of wave N; `release-<key>` with a GitHub Release when a release closes; no
  `poc-*` tags; a tag is not a deploy.

## Where things are

| What | Where |
| --- | --- |
| Product requirements (single source of truth) | `docs/requirements/`: source files (`bud/BUD-16.md`, edited) and generated release views (`bud/BUD-16.poc.md`, read-only); one slice: `node tools/req-check/index.mjs --show BUD-16@PoC` |
| Product, releases, roles, rules П-1…П-26, glossary | `docs/requirements/00-general.md` (grep, do not read whole) |
| Requirement process and format | `docs/requirements/prc/`, `docs/requirements/README.md`; [sources, views and changes](.claude/references/requirements-format.md) (read when you change requirement text) |
| Traceability, build sequence, coverage, req-check report (generated, **not committed**) | `node tools/req-check/index.mjs --quiet --traceability --report docs/validation/req-check-report.md` (git-ignored output) |
| ARC, CICD, NFR; design system, components, flows | `docs/requirements/arc/`, `cicd/`, `nfr/`; `ds/`, `cmp/`, `flw/`, `jrn/`, `scr/` |
| Architecture decisions | `docs/adr/`: do not contradict an accepted ADR; propose a new one |
| Decision log | one new file per owner decision: `docs/decisions/log/YYYY-MM-DD-<slug>.md` (numeric suffix if taken); a thread's or agent's own decisions go in the PR body, not in a file (owner, 2026-12-20); never append to `docs/decisions/state-2026-11-05.md` |
| Screens, use cases, journeys | `docs/ux/` |
| Design artifacts and snapshots | `docs/design/ARTIFACTS.md`; `design/` |
| External services, owner browser tasks | `docs/ops/`: [rules](.claude/references/external-services.md) (read when a PR adds a service or the owner must act in a console) |
| Modules and who owns what | [module map](.claude/references/module-map.md) (read when you need which module owns a capability); catalogue `docs/requirements/arc/ARC-01.md`, ledger `ARC-11.md` |
| Anything else | [where things are](.claude/references/where-things-are.md) (read when this table does not name it) |

Requirement views are self-contained; never edit a view (`node tools/req-check/index.mjs --views` regenerates them;
CI fails on a stale view). A requirement changes only through a PR to its **source** that records the owner's
decision; before changing a requirement, screen or shared rule run `--impact <target>` and update or list every
dependent slice (skill `change-requirement`). Decision-log files are history: never quote one as a requirement. A log
file with «Рішення власника» that names a requirement comes with the change of its source in the same PR, a follow-up
link (`#N`) or the words «без змін вимоги» (`--check-decisions`).

## Code layout

Follow it, do not invent another. `apps/admin` and `apps/mobile` do not exist yet.

| Path | Contents |
| --- | --- |
| `apps/api` | TypeScript backend: one modular monolith (ARC-01) |
| `apps/api/src/modules/<module>/{domain,application,adapters}` | One folder per module of ARC-01; public interface and events in `index.ts` |
| `apps/web`, `apps/admin`, `apps/mobile` | React web app, admin panel, React Native app |
| `packages/domain-kernel` | Money/Decimal, dates, IDs: shared pure code |
| `packages/api-contract` | OpenAPI contract and generated typed client |
| `packages/ui`, `packages/i18n` | Design-system components and tokens; translations (uk, en complete) |
| `infra/` | Infrastructure as code (ARC-08, CICD-07) |
| `tools/synthetic` | Synthetic household generator: the only data agents use |

## Modules

Each module has a card (`README.md` in its folder): purpose, requirement IDs, public interface, events, owned tables.
Read the card before the code; update it in the same PR when the interface or events change (its «Оновлено» line holds
the date only). Create modules only with the scaffold generator. Modules talk only through public interfaces and
events: never import another module's internals or touch its schema. Shared code without business rules lives only in
`packages/domain-kernel`.

## Process: one task = one session = one branch = one PR

1. A task names one requirement ID (or a small group). No ID → do not start. Several small fixes may share one PR: all
   light (step 5) or all of one full category; the title carries the main ID, the body lists all.
2. Load only the target release view (`--show <ID@release>`), what its «Зв'язки» names, the `00-general.md` sections it
   relies on, the module card and that module's code. Wide searches: a read-only subagent if your agent type can start
   one, otherwise narrow greps.
3. Follow `implement-requirement`. Tests first: one automated test per acceptance criterion and edge case.
4. Branch `<ID>-<slug>` or the branch the lead names; the PR title starts with the ID (`BUD-03: safe-to-spend widget`).
   Every agent commit ends with exactly two trailer lines: `Co-Authored-By: Claude <family>` (family only, no version
   digits, no email: `Co-Authored-By: Claude Opus`) and `Claude-Session: <session URL>`. This overrides the session's
   default attribution; CI checks it. A pushed bad commit is cleared by a later valid commit whose body has
   `Trailer-Fix: <sha>` (no force-push).
5. Review in a **different** session: `review-pr`; PRs labelled `sensitive` (set by CI from paths: auth, permissions,
   encryption, money, import, schema, pipeline, infrastructure) also `security-review`. Every review names the full head SHA
   and ends with its own line `Verdict: Ready` / `Verdict: Changes requested` (security: `Security verdict: …`).
   Which reviews a PR gets: [merge rules](.claude/references/merge-rules.md), «Review tiers».
   - **Light PR** (neither `sensitive` nor `owner-decision`; in doubt full; until the first server launch): one
     `review-pr`, no confirmation after fixes or a sync. «Changes requested» only for a real blocker, then one short
     confirmation; else `Verdict: Ready` with findings the author fixes before the merge
     ([merge rules](.claude/references/merge-rules.md), «Light PR»).
   - Exception to «different session»: reviewer patches (`review-pr` §7).
   - Only a security bypass, data loss or leak, or a violation of the claimed requirement (FR/AC or shared rule)
     blocks. A follow-up (the lead opens the issue) only for money, data, security or a broken requirement item
     ([`bug`, `tech-debt`](docs/process/defects-and-debt.md)); a smaller item is fixed in the same fix round or not
     recorded. A non-blocking item never starts a round, nor a commit before the merge except reviewer patches and light PRs.
   - A re-review checks only fixes and its previous findings. At most two rounds; then the reviewer supplies a
     ready fix with a test and confirms it on the final head. A third «Changes requested» round closes the PR and the
     work is redone in smaller parts (the only exception: label `gate-exception` on #1857).
   - Mutation testing only for critical modules (data isolation, money, authentication, encryption); on a `sensitive`
     PR only `security-review` does it.
   - A recurring finding becomes a CI check or a test. Before pushing, run the local check for secret-shaped literals
     (CI job `secrets`); before pushing or setting a PR body, `git fetch origin main` and
     `node tools/pr-rules/index.mjs local --title "<title>" --body-file <file>`.
   - Keep PRs small: split backend and UI so each PR fits one review round. A PR that touches more than one module
     **and** changes more than 800 lines (not counting tests and the generated contract) needs the label
     `size-exception` from the owner's account, or from the lead with a PR-body line
     `Рішення власника (YYYY-MM-DD): … size-exception …` quoting the owner verbatim; else split it.
6. All CI checks green (jobs `requirements`, `changes`, `web`, `traceability`, `secrets`, `security`, `local-env`, `api`, `infra`, `e2e`;
   a job its path filter skips counts as passed, heavy tests deferred on a draft do not;
   [CI minutes](.claude/references/ci-minutes.md), read when you change a workflow). Never skip, disable or weaken a test to get green.
7. The lead merges (squash) only with green CI and every required verdict Ready **on the exact head SHA**; any later
   commit needs a re-review, except on a light PR (a Ready on an earlier commit of the PR counts) and a sync the merge
   checklist lets the lead confirm. PRs that change requirements, AGENTS.md or
   skills (label `owner-decision`) need a body line `Рішення власника (YYYY-MM-DD): …` and the decision log. Only what
   acts on the cloud or production automatically on merge or push (a workflow with a non-manual trigger that applies,
   deploys, releases, publishes an image or takes cloud trust; code under `infra/start/**`, which `infra.yml` plans
   with cloud credentials on push; production DNS changed by the merge) needs the owner's approval on the PR; what
   acts only when the owner starts it by hand (`workflow_dispatch`, `tofu apply`) needs none, as the owner's own
   manual start is the approval; agents never start a workflow that acts on the cloud or production (`gh workflow
   run`, the dispatch API, a re-run) and never run `tofu apply`: only the owner does; `security-review` stays. Agents never write «Схвалюю» or «Approved», and write
   `Рішення власника (…): схвалено …` only for a decision the owner gave. Never push to `main`. Full conditions:
   [merge rules](.claude/references/merge-rules.md) (read when you merge or write «Owner decision»).

The lead writes to the owner in chat only about a merge, a decision needed, a problem or the end of a session.

**Scripts over agents**: mechanical, repeatable work with one unambiguous result is a script in `tools/` with tests;
after agents repeat the same mechanical action three times, the lead proposes a script.
Until the first server launch: no new rules, reports or audits, except the daily cost accounting, which stays detailed.

Work that does not fit one session is split by acceptance criteria into PRs, each green on its own; the PR body lists
the criteria left.

**Parallel branches:** until the first server launch 2–3 threads work at once (owner, 2026-12-23). Up to 5 working branches per release (the release of the wave in the PR's «Рядок плану») and up to
15 in the repository; a working branch is any `claude/<task>` (the lead's, project threads `claude/project-thread-<task>`,
a thread's extra branches); `automerge.mjs` counts them in total and per release,
each in its own worktree with its own PR and test database (`pnpm db:test`; integration tests as
`pnpm db:test run -- pnpm test:integration`). A branch is deleted after its PR is merged. Agents at once: the limit of
the wave plan, per thread; no repository-wide agent counter; slots and ports: `pr-pipeline` §3.
**Worktree cleanup**: a reviewer first restores every mutant and probe it applied, then removes its worktree
(`git worktree remove <path>`, never `--force`); an author or fix agent removes its worktree after its final push unless
the brief says keep it. A worktree with uncommitted changes is not removed: report it.

**Skills** (`.claude/skills/`): what each does: [skills list](.claude/references/skills-list.md) (read when you pick
a skill or add one). Agent types for PR work (`.claude/agents/`): `pr-author`, `pr-reviewer`.

## Evaluator

The **evaluator** agent writes independent end-to-end scenarios in `evaluator/` from the requirement views,
`docs/ux/journeys/` and the canvas, never from screen code; a failing scenario becomes a defect. Its PR changes only
`evaluator/`. Every other agent never reads, searches or changes `evaluator/` (`check:modules` fails a PR that changes it
with any other file). Its `README.md` (folder rules) may change with other files, only with an owner decision.

## Hard rules

- **Money:** never JS `number`, `parseFloat` or floats for amounts; use Money/Decimal from `packages/domain-kernel`.
  Store the original currency; convert only with an explicit dated rate; round only for display unless a requirement
  says otherwise.
- **Plans:** no plan names or limits in code; check through the entitlement interface with the requirement's feature
  key. Limits block creating new items, never delete or hide data (API `402 PLAN_LIMIT_REACHED`).
- **Data access:** every query is scoped to one household and to the caller's role and scope (enforced in the database
  too). A user never learns that records outside their scope exist: no records, counts or sums.
- **Audit:** every data change writes an audit entry.
- **Privacy:** no personal data in logs, analytics or error reports. Agents use only synthetic data and provider
  sandboxes, never production data, secrets or real credentials. Secrets never go to chat, issues, PRs or the repository.
- **Production:** agents act in production only through allowlisted actions with owner approval.
- **Vault:** highly sensitive items are encrypted on the device; the server never receives plaintext. Never store card
  CVV/CVC or PIN in any form.
- **Crypto and dependencies:** never write your own cryptography; prefer well-known maintained libraries with allowed
  licences; a new dependency or external service needs a justification in the PR or an ADR.
- **Providers:** external services only through adapters; no provider SDK outside an adapter.
- **Regulatory boundary:** facts only; no personalised investment, credit, tax or insurance advice; no third-party
  offers; the product never moves money.
- **UI:** every screen/widget has empty, loading and error states; no "Coming soon"; WCAG 2.2 AA; all user-facing
  strings via i18n (uk and en complete).
- **Ambiguity:** when requirements disagree or a criterion is unclear on a real product question (direction, scope or
  release, legal or compliance, money, access, infrastructure), do not guess: stop and write the question in the PR body for the owner.
  Small product details (formats, rounding, default views, icons, placeholders, wording, which of two texts to follow
  when the intent is clear) the lead decides, records in the PR body and the decision log, and tells the owner after.
  Every decision made without the owner is a «Рішення ведучого» line with a weight `гроші|дані|обсяг|дрібне`; critical
  technical decisions are approved by an independent reviewer: [`pr-pipeline` §2](.claude/skills/pr-pipeline/SKILL.md).
- **Tests are the spec:** update an existing test when the requirement, a release or a list it checks changed, or when it
  covers functionality that does not exist yet; name that requirement change in the commit message and the PR body.
  Never weaken a test to get green or change an acceptance test to fit the code without a requirement change.

## Definition of Done

- Every acceptance criterion and edge case has an automated test; CI green (the lead checks it before merge).
- Permission tests for every role and a scoped member when data access changed.
- Entitlement check with the feature key; audit entries; feature flag for new functions.
- Empty / loading / error states, WCAG 2.2 AA, i18n strings, widths 390, 768 and 1280 px (PoC and PoC v2: 1280 px and
  light theme only, П-25).
- No new High/Critical security findings.
- API contract updated; help texts updated if user-visible.
- Release: no open S1, S2 only if the owner allows, «так» on every scenario ([acceptance](docs/process/release-acceptance.md)).
