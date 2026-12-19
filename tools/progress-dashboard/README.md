# Owner dashboard — handover

State on 2026-12-06. Written for any session that picks up work on the owner dashboard (`tools/progress-dashboard/`). Read this file first, then the decision log `docs/decisions/log/2026-12-06-owner-dashboard-redesign.md`.

## 1. What it is and who reads it

- A static page at https://minakovval.github.io/Willowsum/ (branch `gh-pages`). It has one reader: the owner. They read it on a phone and on a desktop, so every section must work at 390 px and at 1280 px with no horizontal scroll.
- Its job is to answer four questions for the owner. Sections are ordered by these questions:
  1. What do you need from me now, and can I do it right here? (focus, questions, decisions)
  2. How much work do the agents have without me? (runway)
  3. When does the weekly limit run out, and what does it buy? (limit, forecast, spend, price of 1 SP)
  4. Where are we on the release plan? (current release, releases, pace, quality, risks)
- The unit of work everywhere is the story point (SP). Money is USD, computed from token counts × `tools/token-report/prices.json`. It is not the bill: the owner pays a subscription. USD is a common scale that converts into a share of the weekly limit.
- The owner acts on the page itself and does not want to go to GitHub (owner, 2026-12-06): answer questions, approve cards and decisions, enter the limit reading. See §6.

## 2. Current state

| PR | What | State |
|---|---|---|
| #1284 | Redesign v1: focus, questions, releases by phase, actual SP | merged (`4eddbd14`) |
| #1292 | v2: actions from the page (owner key), limit forecast with history, stuck PRs, rework cost, estimate accuracy, scope change, «since your last visit» | merged (`11393a03`) |
| #1294 | Follow-ups #1290 (state.json allowlist), #1291 (escaping probe in jsdom), #1293 (functions moved into state-lib, `mergeFcHistory` sort) | merged (`e1331ec4`) |
| next | #1295 (README fix, HTML-write form check, every `esc()` site reached) and stuck PRs that wait for the lead, not the owner | branch `claude/dashboard-redesign-460296` |

The review-pr minor items on #1294 are fixed in its review-fix round:
1. The probe now also proves the non-`$()` sinks are reached: `svg.innerHTML`, the tooltips `tip/tp.innerHTML`, `insertAdjacentHTML` and `outerHTML` (the `OTHER` list in `owner-escape.dom.mjs`; a new sink site fails the test until it is listed).
2. The duplicated comment line in `owner-escape.dom.mjs` is removed.
3. `reworkCost` counts a PR with no entry in `prCost` as 0, not NaN; a test covers it.
4. `reworkCost` and `estimateAccuracy` both look PRs up through a `byN` Map.

The old page `legacy.html` (source `index.html`) is removed (D7, Q-085, no grace period); its script libraries and their tests went with it. `history.mjs`, `history-seed.json`, `events.json` and `blocks.json` stay: `token-report` and the workflow read them.

## 3. Architecture and pipeline

```
push to main · an issue the owner opens or labels with an owner-key / owner-limit marker (#1298) · manual run
  └─ .github/workflows/progress-dashboard.yml   (permissions: {} at top; concurrency group progress-dashboard)
       build job (contents/issues/pull-requests: read)
         1. checkout main (full history: tags, first-parent log, log -S are needed)
         2. checkout gh-pages → published/          (previous state.json, history.json)
         3. node tools/req-check/index.mjs --coverage-json > coverage.json
         4. node tools/progress-dashboard/history.mjs                         → history.json
         5. token-report dashboard --format json … --github > dashboard.json  (blocks exit-poc, defects, tech-debt, …)
         6. node tools/progress-dashboard/state.mjs --dashboard dashboard.json --prev published/state.json --out state.json
         7. node tools/progress-dashboard/levels.mjs --state state.json --prev-dir published → today/week/review/meta.json (D1, new page)
         8. upload artifact
       publish job (contents: write) — only copies twelve files to gh-pages:
         index.html  = tools/progress-dashboard/levels.html (the main page «Дашборд розробки», D7)
         owner.html  = tools/progress-dashboard/owner.html (answers, owner key, limit reading, batch sheet, product news)
         coverage.json, history.json, dashboard.json, state.json
         levels-view.mjs, levels-lib.mjs, today.json, week.json, review.json, meta.json
```

- The build job has no write rights. The publish job runs no repository code; it only copies files. Keep that split: anything that reads issues, PRs or the repo belongs in build.
- `state.json` is the single data source of the new page. The page fetches `state.json` (same origin), with the owner key `api.github.com`, and, when the owner opens a screenshot, the public PR (`pulls/<n>`, without the key) for its caption.
- The workflow is covered by `tools/pr-rules/test/progress-dashboard-workflow.test.mjs` (permissions, the six files, concurrency).

### Files

| File | Lines | Role |
|---|---|---|
| `owner.html` | ~1300 | The owner-actions page: HTML, CSS, one inline script. Published as `owner.html`; linked from the main page. |
| `state.mjs` | ~340 | The build script: reads every input, calls state-lib, writes `state.json`. Side effects (git, gh, files) live here. |
| `state-lib.mjs` | ~490 | Pure functions: parsing, SP, categories, spend split, forecasts, `publicState`. Everything here is unit-tested. |
| `levels.html`, `levels-view.mjs` | ~90, ~30 | New «Дашборд розробки» shell (D1): three level frames «Сьогодні», «Тиждень», «Розбір». Published as `index.html`; the view model is a pure function. |
| `levels-lib.mjs`, `levels.mjs` | ~130, ~30 | Pure functions of the level files (source ages, fallback, numbers shared with the reviewer queries, `assertPublic`) and the CLI that writes `today.json`, `week.json`, `review.json`, `meta.json`. |
| `thresholds.json` | | Age thresholds of the sources and the build budget; `resources`: the process-share limit, the «мало даних» count, the week length, the lead's PR list length, the micro-release plan prefixes (Д-55: change here, not in code). АН-12 (A10): the one file of all thresholds — also `completeness` (the daily completeness check reads it, `tools/token-report/completeness.mjs`), `reaction` (the term and the form of the «Що зроблено:» line, АН-10) and `register` (per threshold: indicator, action, owner, due). Add keys, never rename: the readers name them. |
| `test/levels.test.mjs` | ~190 | One test per Д-item of row D1. |
| `test/levels-week.test.mjs` | ~190 | One test group per Д-item of row D4 (Д-21, Д-23, Д-24, Д-25), the public-data test of the new fields. |
| `test/levels-d2.test.mjs` | ~190 | One test group per Д-item of row D2 (Д-10…Д-17), the public-data test of the new blocks. |
| `levels-d5.mjs` | ~190 | D5 «Тиждень», процес і довіра: pure functions of Д-26…Д-29, Д-31…Д-33, Д-36 (separate module so D2, D5, D6 merge cleanly). |
| `test/levels-d5.test.mjs` | ~230 | One test group per Д-item of row D5 and the public-data test of every new field. |
| `test/levels-resources.test.mjs` | ~190 | One test per Д-item of row D3 (Д-20, Д-22, Д-30, Д-34, Д-35) and the public-data test of every new field. |
| `test/levels-d6.test.mjs` | ~230 | One test group per Д-item of row D6 (Д-40…Д-47), null lines, and the public-data test of every new field. |
| `levels-d7.mjs` | ~35 | D7: the blocks that have no row in D2…D6 — «Хмара» (one line among the releases, В3) and the two links of «Розбір» (batch sheet, product news). Build-time, not imported by the page. |
| `test/levels-d7.test.mjs` | ~120 | One assertion per block of the card table «Чинні 18 блоків», the publish lists, the removed page, the public-data test. |
| `history.mjs`, `history-seed.json` | | Builds `history.json` (input of `token-report dashboard`). |
| `blocks.json`, `events.json` | | Data for the dashboard blocks and the process versions. |
| `test/state-lib.test.mjs` | ~450 | Unit tests of state-lib and the wiring of state.mjs. |
| `test/owner-escape.dom.mjs` | ~180 | Escaping probe in jsdom (§7.2). |
| `test/fixtures/state-probe.json` | | Cut-down state.json of the real shape, no real text. |
| `test/mkfix.mjs` | ~20 | Trims a real state.json into that fixture (§7.2). Not a test. |
| `test/dashboard-blocks…, efficiency…, history-v2…, sec772-hardening….test.mjs` | | Tests of the history builder and of the dashboard publish step (their page parts went with the old page). |

Rule of thumb: logic goes into `state-lib.mjs` as a pure function with a test; `state.mjs` only gathers inputs and calls it. #1293 moved the last four inline functions out of state.mjs.

### The new page (micro-release `dev-dashboard`, `docs/plans/release-dev-dashboard.md`)

- D1 builds the foundation only; the blocks of the levels come with D2…D6. D7 made the new shell the home page (`index.html`); the page of the owner's actions stays as `owner.html`.
- Level files: `today.json`, `week.json`, `review.json` (each with `blocks` and `numbers`) and `meta.json` (age of every source: `github` = `state.json` `asOf`, `limit` = the last limit snapshot; `ok`, `lastGoodAt`). «Сьогодні» does not wait for the others (Д-51).
- If the build of the level files fails, the previous files stay and `meta.json` says `ok:false` with `lastGoodAt`; the page shows «дані не оновлено з …». The page also says it when `meta.json` is older than `pageMaxAgeMin` (hourly schedule plus slack).
- What may be published (Д-57, П8): `assertPublic` in `levels-lib.mjs` — a list of keys per place, a scan of every string (e-mail, service token, OCID, IP, local path, session log, foreign URL, repository name, text over 120 characters). The test plants each of them. A new field is added to `PUBLIC_KEYS` on purpose.
- `levels-lib.mjs` has no file or network access; only `levels.mjs` reads and writes.
- D4 («Тиждень», результат і якість; `weekQualityBlocks` in `levels-lib.mjs`, a separate section so it merges with D3): inputs are the journal `docs/metrics/token-report.jsonl` (`kind:"pr"`: tokens by role, `diff`, `dir`, `work`) and the A6 facts `docs/metrics/github-facts.jsonl` (`gh-facts`: times, `rounds`, `syncs`, `remarks`, `ciMin`), both optional files for `levels.mjs --journal --facts`. The period is `week.periodDays` of `thresholds.json` back from the passed `now` (a PR counts by its merge time, else the journal time). Blocks: Д-21 tokens per actual SP (product group of `directions.json`; SP from the changed lines, `docs/process/sp.md`, Q-092) and tokens per PR for the rest, median and spread, the most expensive PRs; Д-23 median hours to the first review and to the merge, CI minutes, the slowest PRs, the lead's waiting; Д-24 share of PRs with a second round (threshold `secondRoundShareMax`), remarks by kind, PRs labelled «дефект», syncs per PR; Д-25 tokens of roles `f` and `c` as a share of PR tokens (threshold `reworkShareMax`).
- A fact without a source shows «немає даних», never 0: the lead's waiting (no source yet), the tokens of syncs (no journal role), a PR without A6 facts; a block carries `have` of `of` PRs. «Дефекти після злиття» is approximated by the PRs of the period with «Вид роботи: дефект»; the PR with the fault is not recorded. New public block fields: `spread`, `parts`; a broken or `null` journal line is skipped.
- **«Сьогодні» (D2).** `todayBlocks` in `levels-lib.mjs` (one function per block) builds the five blocks from `state.json`, the A7 daily lines `kind:"main-check"` of the journal and `sourceAges`; `levels.mjs` puts them in `today.json`. Thresholds: `today.*` and `reaction.reactionHours` of `thresholds.json` (each has a register line). A part without a source says «немає даних», never zero; a `null` or odd journal line is skipped. Only numbers and PR numbers are published (no question, decision or PR text); the test plants texts in the input and checks they do not reach the file.
  - Д-10 `d10-owner`: blocking questions, decisions without approval and PRs waiting for the owner, the longest wait of each (over `today.waitDays` → «вище порога»), and the SP the questions unblock. Д-11 `d11-broken`: open violations (age from the unbroken run of `main-check` days, over `reaction.reactionHours` → «вище порога», owner: the lead), the state of `main` (new `main` field of `state.json`, `mainState` in `state-lib.mjs`, from the check runs of the head of `main`; a failed read is «немає даних») and the stuck PRs. Д-12 `d12-limit`: share spent, forecast against the next reset, readings of the week (new `limit.weekSnapshots`) against days of the week. Д-13 `d13-release`: SP done of total, forecast date, move per day from the two newest `fcHistory` points (over `today.forecastShiftDays`). Д-14 `d14-trust`: age of the sources and incomplete sessions (`dataq.gaps7` of `sessions7`, over `today.incompleteShareMax`).
  - Д-16: on «Сьогодні» a block with state «у нормі» is drawn as one line (`viewModel` drops its details). Д-15: rows wrap, no fixed width over 390 px. Д-17: each block links (`href`, a relative `owner.html#…` address only) to the section of the owner page that holds the answer form and the limit reading form.
- **«Тиждень», ресурси (D3).** `levels.mjs` reads the public journal `docs/metrics/token-report.jsonl` (after corrections), `docs/process/directions.json` and `tools/token-report/prices.json` (options `--journal`, `--directions`, `--prices`) and `resourcesData` in `levels-lib.mjs` puts `resources` into `week.json` (only that file may carry it; `RESOURCE_KEYS` lists every field). Two periods: `day` is the anchor day, the latest day with records up to the build time (the daily records arrive a day late), and `week` is `resources.weekDays` days ending on it. Per period:
  - Д-20: tokens (input + cache write + cache read + output, the main number), share and dollars (a hint) by the 5 groups of the directory and, inside a group, by direction; a PR is split by `dirLines` (else `dir`), a lead day and an owner session by `split` (else `dir` or `category`). Lead and session directions with no group («Координація без PR», …) form the row group «Координація й сесії».
  - Д-34: the period total is counted straight from the records; groups plus the row «не розподілено» (records without a known direction, e.g. old records before A1) equal it.
  - Д-22: share of the group «Процес розробки» without the PRs whose `plan` starts with a prefix of `resources.microReleasePlans`, per day and for the period, against `resources.processSharePctMax`; the micro-release share and «Координація без PR» are separate rows. The share is of the period total, which includes the micro-release PRs.
  - Д-30: the lead's tokens by PR and by reason (the `coord` of `lead-day`, top `resources.leadTopPrs` PRs and «інші PR»), by direction (`split`), and the sums of `compactions` and `restarts` (`null`, «невідомо», when no record has them).
  - Д-35: a file direction with fewer than `resources.minPrsPerDirection` PRs in the period is marked «мало даних»; the page shows numbers only (no medians or comparisons are built yet; those come with D4).
  The page (`levels-view.mjs` `resourcesView`) has the day / week switch and draws strings only. No texts, e-mails, session or agent IDs are published; the test plants a field in every kind of object.
- **«Тиждень», процес і довіра (D5; `levels-d5.mjs`).** `levels.mjs` adds the D5 blocks to the week file after D4 (options `--change-log`, `--main-check`, `--snapshots`; defaults: `docs/process/change-log.jsonl`, none, `docs/metrics/limit-snapshots.jsonl`; the volume of the rule files from `tools/token-report/completeness.config.json`). All numbers are thresholds-driven: the `process` section of `thresholds.json` (read by `loadProcessThresholds`) plus `reaction.reactionHours`, `completeness.rulesLimit`, `sourceMaxAgeMin`; the register of АН-12 names each (zero thresholds `violationsMax`, `sizeExceptionsMax` are not in the register: it takes positive values only).
  - Д-26: one block per change of the A8 log in the last `process.changeWindowDays`: date, expected effect and indicator (texts that fail the public check become «немає даних»), before and after = the median tokens per merged PR in `week.periodDays` before / after the date, state «справдилось» (fell by `effectMinPct`), «ні», «ще рано» (before `checkOn`, no closing line) or «немає даних». The indicator is the same for every change; a change measured otherwise is read from its own metric text by a human (closing line).
  - Д-27: violations of the week by kind from the `main-check` lines (artifact of the daily check, `--main-check`; without them «немає даних»); time to reaction has no source yet (always «немає даних»); size exceptions = week PRs with the label `size-exception` in the A6 facts; the volume of the rules against `completeness.rulesLimit`.
  - Д-28: current release (SP done of total, forecast date), releases ahead (weeks to ready from `state.limit.forecast`), the scope moved in the week (`state.scope`). Д-29: used share of the limit, the shift of the forecast date over the period (from `state.fcHistory`: the shift, not a true accuracy, until a forecast can be compared with a fact), days with a limit snapshot against `snapshotsMinPerWeek`.
  - Д-31: age of `github` and `limit` against `sourceMaxAgeMin`, completeness (`have` of `of` over the week blocks) and the counts of fixed (`latest-totals`) and restored (`retro-step-split`) journal corrections. Д-36: the restored records are counted and named by target.
  - Д-32: every D5 block carries `threshold` and `over`; the page shows the threshold under the number and marks an exceeded one. Д-33: `series` (one median per week, `process.chartWeeks`) and `marks` («<week> <date> <процес|визначення>»); `chartView` makes the coordinates, the page draws an SVG with dashed marks. Definition changes are accepted as input (`definitionChanges`) but no file feeds them yet.
  - ПРЛ-18: the share of the current release's FR/AC/EC items changed after its tag `req-baseline-<key>` (block `prl18-changed`, «k з N», threshold `process.changedSharePctMax`). Input: `changed.json` of `node tools/req-check/index.mjs --changed-since <tag> --key <key> --changed-json <file>` (`levels.mjs --changed`, default `changed.json` beside `--state`); the workflow writes it only when the tag exists; without it the block says «немає даних». The file is a build input, not published.
  - Public data: new block keys `over`, `series`, `marks` (list in `PUBLIC_KEYS`); a `null` or broken line of any input is skipped, never thrown on.
- **«Розбір» (D6).** `breakdownData` in `levels-lib.mjs` (a separate section) puts `breakdown` into `review.json` from the corrected journal, the A6 facts (`--facts`), `directions.json`, the thresholds file (`breakdown.*`, `register`) and an optional `--history` list `{id, date, value}`; a null or broken line is skipped. Period: `breakdown.periodDays` ending on the last day with records. A gap is `null` and the page says «немає даних», never 0.
  - Д-40: `directions[]` — PRs, tokens of PRs / lead steps / sessions, tokens by role, median duration, second rounds, rework share, lines.
  - Д-41: `prs[]` — timeline, runs by role (tokens; the duration of a run has no source yet: `null`), rounds and reason (`round2`), CI, size, direction, lines by direction, `archive` = the PR number of the archive entry (A11; only the entry is named, never its content; the security review (`s`) has no link, Q-076). A second round is `rounds >= breakdown.secondRoundFrom`.
  - Д-42: `leadDays[]` — steps by PR, reason and direction, compactions, restarts, waiting. Д-43: `sessions[]` — id = date and ordinal, name = the closed category (the title and the session id are never published), shares by direction, PRs named as `#N` in the purpose.
  - Д-44: `filterPrs` (sort, group, direction, kind of work, period, second round). Д-45: `indicators[]` from the `register` of the thresholds file, definitions in `breakdown.indicatorDefs`. Д-46: `recordsLink` — every row of «Сьогодні» / «Тиждень» is a link to its records. Д-47: `parseHash` / `buildHash` — `#review?view=prs&dir=…&sort=…`; unknown parts are dropped.
  - Public data (Д-57): `BREAKDOWN_KEYS` and `breakdownProblems` list every key of every kind of object; the test plants a key in each.
- Limits of GitHub for a build within 10 minutes (Q-086): see the body of the D1 PR and the card's «Не перевірено».

## 4. Inputs of state.mjs

| Input | Read how | Used for |
|---|---|---|
| `dashboard.json` blocks `exit-poc`, `defects`, `tech-debt` | `--dashboard` | PoC exit conditions, S1/S2 defects, tech debt |
| previous `state.json` | `--prev` (from gh-pages) | `fcHistory` carry-over |
| issue #180 (session ledger), tables «## Сесії» … «## PR» | `gh api` | sessions: hours, usd, lead share, notes → daily spend, up to the ledger's last day |
| issue #180 comments, the latest «## Ходи ведучого» table (`wakes`) | `gh api` | only while no lead-day record has `coord`: the estimate of `spend.coord` |
| `docs/metrics/token-report.jsonl` (`pr`, `lead-day`) | file | daily spend for the days after the ledger's last day: one session per UTC day |
| issues labelled `bug` | `gh api` | fix category, quality (bugs per week) |
| issues labelled `owner-answer`, plus the owner's own issues of 60 days whose body has `<!-- owner-key: ` (#1298: an issue opened on GitHub's mobile site loses its label) | `gh api` | `answers`: what the owner already sent, and its state |
| issues labelled `owner-limit`, plus the owner's own issues with `<!-- owner-limit ` | `gh api` | limit readings entered on the page |
| closed and open PRs; check-runs of each open PR head | `gh api` | merged PRs, categories, stuck PRs, idle risks |
| `docs/metrics/token-report.jsonl` (records `kind:'pr'`) | file | per-PR: `pr`, `at`, `sp{sp,p10,p90}`, `rounds`, `tokens[{role, model, input, cacheWrite, cacheRead, output}]`, `plan` |
| `docs/metrics/limit-snapshots.jsonl` | file | weekly limit snapshots (`at`, `weeklyUsedPct`, `resetAt`) |
| `tools/token-report/prices.json` | file | USD per million tokens by model |
| `docs/plans/releases.md` | file | release order, names, SP, DoD additions, closing conditions, external conditions |
| `docs/plans/owner-questions-later.md` | file | the question register |
| `docs/plans/poc-wave-N.md`, `wave-N.md` | file | plan rows, owner questions of the wave |
| `docs/plans/release-<key>.md` | file | release card: goal, scenarios, approval state |
| `docs/decisions/log/*.md` | file | unapproved agent decisions, logged owner answers |
| `docs/validation/screenshots` | git log | screenshots added in 7 days |
| git tags `release-<key>` | git | release done |
| `git log --first-parent --numstat` on main | git | lines changed per squash commit → actual SP |
| `git log -S <Q-id>` | git | when a question first appeared |
| `req-check` on a worktree 7 days old | worktree | scope change (items per release now vs 7 days ago) |

`gh` must be authenticated (in CI: `GITHUB_TOKEN` of the build job). The repo comes from `GH_REPO`, else `GITHUB_REPOSITORY`, else `minakovval/Willowsum`.

## 5. state.json — every field, how it is computed, why

`schema: 1`. Only the keys in `STATE_KEYS` (state-lib) are published; `publicState` throws on any other top-level key and filters every day of `spend.split` to `DAY_KEYS`. Reason (#1290): `state.json` is served on gh-pages to anyone, and what it holds is copied into every built page, so it is easier to keep out of it what the page does not need than to review every field. (The repository itself is public too.) Nothing new is published unless someone adds it to the list on purpose. The ledger notes (`notes`) were dropped for this reason; `whyNotes` (≤170-character excerpts on spike days) stays because the page shows it.

STATE_KEYS (29): `schema, asOf, sha, repo, focus, runway, questions, actions, pocTag, current, releases, relPrice, cost, risks, pace, cloud, spend, limit, recent, quality, dataq, decisions, answers, shots, fcHistory, stuck, waste, estimates, scope`.
DAY_KEYS: `day, gap, gaps, total, dev, lead, proc, fix, leadEst, prs, sp, spF, priced, why, whyNotes, unrec, mixByCount, req, own` (two flags, 2026-12-13: a day after the last #180 record, and a day whose kinds are split by PR count; 2026-12-15: `req` is the «Вимоги» category, `own` the part of the day's total that came from sessions outside the lead, already inside the categories).

### 5.1 `asOf`, `sha`, `repo`
Build time (ISO), short main SHA, `owner/name`. The page shows age and turns on the «data are stale» banner after 24 h (most likely the build failed; links to the workflow runs). Under it the «Чекає ручного кроку ведучого» bar (`#lag`) names the sources the build cannot refresh by itself: costs recorded more than 3 h before the build (`dataq.ledgerLagH`, `cost.recordedUntil`), and owner answers open for more than 2 h (`answers`; only issues by the owner, the first part of `repo`, and not posted by an app, as in `pocSent`). `repo` is used by the page only if it matches `^[\w.-]+\/[\w.-]+$`, else `minakovval/Willowsum`.

**Live refresh** (owner, 2026-12-11: sections must update regularly, not once). An open page re-reads `state.json` every 3 minutes (`cache: "no-store"`) and whenever its tab becomes visible again; the age next to the stamp ticks every minute. A read whose `asOf` or `sha` differs from the shown one, and is not older, is a newer build:
- the page reloads itself and puts the scroll position back (`sessionStorage` `willowsum-dash-scroll`);
- unless the owner is using the page — a dialog open (the screenshot viewer), a field in focus, a field or choice changed from its default, or any pointer, key, wheel or touch input in the last minute. Then the bar `#fresh` says «Є свіжіші дані — на …» with an «Оновити» button, and each later poll reloads as soon as the page is left alone or hidden.
The page only shows what the last build wrote: how often the build runs is the workflow's business (`.github/workflows/progress-dashboard.yml`). Tests set `window.__dashPoll` (the interval) and `window.__dashReload` (the reload).

### 5.2 `questions` — the question register
- `parseRegister` reads `owner-questions-later.md`. Columns: `Q | Тип | Реліз | Вимоги | Питання | Варіанти | Потрібна до | Статус`. Open = status starts with «відкрите».
- Types and what they block (page table `TYPES`): П planning, Р development, Т acceptance, В release, У clarifying (does not block: the recommendation applies, the lead logs it as their decision, the owner may change it later). `blocking = type ≠ У`.
- Options are written «а) …; б) …». The recommendation is taken from «Рекомендація[ рев'ю| ведучого]: x» or a «(раджу|рек.)» mark on an option. Pros, cons, risks and mitigation are split out of «Плюс/Мінус/Ризики/Пом'якшення» labels, so the page can show them per option; risks are kept apart from cons. «Чому: …» after the recommendation is its rationale (`recWhy`), shown under the options.
- `since` = the earliest of the dates in the row and the first `git log -S <Q-id>` commit; `days` = waited days.
- `impact` (`questionImpact`): if open plan rows cite the Q-id → `{kind:'rows', rows, sp}` (sum of their SP). Otherwise, by type and release: `start` (Р), `accept` (Т), `tag` (В), `plan` (П), `none` (У), with the release's estimated SP.
- Order: blocking first, then release order, then type П, Р, Т, В, У, then days waited; then a stable re-sort by impact (rows first, then impact SP). Why: the owner answers top-down, and the question that frees the most agent work should be first.

### 5.3 Plan rows and waves
- `parseWave`: rows of 9-column tables whose first cell matches `^\d+|[A-Z]\d$`. SP is column 7.
- Release of a row: `releaseMatcher` — explicit key or name in the row, else a unique word of ≥6 letters of a release name.
- Phase of a row: `prep` (картка релізу, зачистка вимог, `--move`), `accept` (приймання), else `dev`.
- A row waits for the owner when the wave plan says «Питання власнику … рядки N чекають», or the row's note says «питання власнику», or the row cites an open blocking Q.
- A release with no wave dev rows takes them from the «Рядки наперед» table of its card (`parseCardRows`: # / Рядок / PR / SP; «не робимо» and «не оцінено» rows skipped). A row is closed by a merged PR titled `<requirement>: [UI-base ]<row id>…` (e.g. `DS-24: R6 (2)`). SP «≈ A–B (…)» in `releases.md` is the midpoint (`parseSp`).
- A row is closed when it is in a `poc-wave-*` file (historic), its plan status is «злито», or a token-report PR record has `plan` = this row, or a merged PR body has «Рядок плану: <file> №N». The PR body line is the reliable link; agents must keep writing it. The row may also be named by its card id («Рядок плану: release-main-flows.md G10», «№G13», the path in backticks): a wave row whose PR cell starts with «G10:» is that card row (`rowAliases`). «(частина k з n)» after the row closes it only for k = n; an earlier part, or a part with no «з n», leaves the row open, shown as «частково, злиті частини: …» (2026-12-13).

### 5.4 `releases`, `current`, `pocTag`
- `releaseStatus`: tag `release-<key>` → `done`; the first untagged release → `closing` if all its dev rows are closed or a later release has started; any closed dev row → `active`; a card or any rows → `preparing`; else `planned`.
- Phases per release: `prep` / `dev` / `cond` / `accept`. Conditions come from `releases.md`: «Що додається до DoD» (inherited by later releases), «Умови закриття релізів», «Зовнішні умови». The number of acceptance scenarios comes from the card. `cardPending` = the card says «чекає затвердження власника» or «власник ще не підтвердив».
- `current` = the first `active`, else the first `closing`, else the first not `done`. `spDone/spTotal` from its non-poc rows; goal from the card's «**Мета:**».
- `pocTag`: whether `release-poc` exists (ends the PoC exit conditions in focus).
- The `poc` focus item carries `all`: every PoC exit condition (1 — all PoC dev rows merged, 2–6 — from the release card) with `status` and `who` (`done`, `sent`, `owner`, `agents`), so the page lists the done ones too; `items` keep the owner's step-by-step instructions. `sent` (owner, 2026-12-11: «я це вже давно зробив, чому ніякої реакції?») is an owner condition with an open owner-answer issue (`pocSent`): its own key `cond:poc:N`, or for condition 4 the «Справжні виписки» scenario and for condition 2 every other scenario. The row says «ви надіслали DD.MM, ведучий ще не обробив», the title counts «чекає ведучого», and once conditions 2 and 4 are sent the scenario block starts closed. A closed issue still counts, unless the owner closed it as «not planned» (the page's «Відповісти ще раз»): once all of the condition's issues are closed the row says «ведучий обробив, але ще не позначив умову», because the condition itself turns done only in the `exit-poc` block (owner, 2026-12-11: answers are the source of truth).

### 5.5 `runway` — work left for agents without the owner
- Scope (owner, 2026-12-12: «проаналізуй кожну секцію дашборду»): open rows of every wave file whose release is not done, not only the two newest waves. `waves` = those wave files; `rels` = `runwayByRelease`: free SP per release `[{key, name, sp}]` in `releases.md` order, shown as «Головні флоу 135, Хмара 149…». Why: the two newest waves belonged to the next release, so the runway showed ≈0.8 day while the current release still had work.
- `runwayOf(waveRows, rels, statuses)` gives the whole block. A row of a release missing from `releases.md` has no status, so it counts as open and is listed under its own key (or «без релізу»): the parts in `rels` always add up to `freeSp`.
- `parseWave` skips a «Питання власнику … рядки N чекають» sentence once the plan records a dated answer (`(відповіді YYYY-MM-DD …)`) for every point the rows wait for: the points after «чекають» («B0, тобто п. 2 і 3»), else every asked point. A dated answer that names no points answers them all. Rows that wait for an unanswered point still wait for the owner.
- `freeSp` = open rows not waiting for the owner; `ownerSp` = rows waiting for the owner.
- Pace (`paceByMerge`, owner 2026-12-11: «перепровір ці данні, це явно не 12»): every PR merged in the last 7 days, on its merge date (not the date a token-report record was written, which lags by the daily batch). Its SP: the body's SP line, else its plan row's SP, else its actual SP from the diff (§5.6), so PRs merged without an estimate count too. `pace7` = the sum, `perDay = pace7 / 7`, `paceFrom` = how many PRs each source gave (`line`, `plan`, `diff`, `none`), `paceMerged` = the PR count. The page shows the split under the pace.
- `days = freeSp / perDay`. The page colours it: <2 bad, <5 warn, else good. Why: this is the number that tells the owner how urgent their answers are.

### 5.6 Actual SP and categories
- `linesByPr`: squash commits on main (first-parent numstat), skipping files `fileKind` calls `generated` (lockfiles, generated views, snapshots), handling renames.
- `spOfLines(lines)` = the nearest value of [1, 2, 3, 5, 8, 13, 21, 34] to (lines/100)^0.72. The curve was fitted so a typical PR's actual SP lands near its estimate; it is a size proxy, not a measure of value. Used where a PR has no estimate and for estimate accuracy.
- `categoryOf(pr)`: the body's «Вид роботи:» line decides first (required in every PR body since the owner decision 2026-12-07; read by `tools/pr-rules/lib/work-kind.mjs`): `дефект` → `fix`, `накладні` → `proc`, `робота` → `dev`, `зміна обсягу` → `req` («Вимоги», owner 2026-12-15). Older PRs without it: `fix` if it closes an issue labelled `bug` or the title matches `fix|hotfix|flaky|виправ|дефект|стабіліз|зламан`; `proc` if the title starts with `PRC-`/`CICD-`; else `dev`. `lead` is not a PR category: it is the lead's session cost (§5.7). `dataq.kindExplicit` counts the PRs with a valid line.
- PR cost `costOf`: prices.json per million tokens (`input`, `cacheWrite`, `cacheRead`, `output`); the model is matched by substring.

### 5.7 `spend` — daily spend split
- `parseSessions` (ledger #180): each session has hours, usd and notes. Lead share = crL / (crA + crL) from the cache-read columns, or 1 if the note says «лише ведучий».
- `journalSessions` (journal, days after the ledger): the lead had stopped adding rows to #180 on 2026-12-06, so the panel showed 0 USD from 12-07. Each UTC day after the ledger's last day becomes one session: the `lead-day` record priced by `prices.json` plus each PR record's `days` share of that day, priced at the PR's own average price per token. The rest of the ledger's last day is not taken from the journal, to avoid counting it twice. Spending since the weekly reset counts only the part of a session after the reset.
- `spreadDays`: a session's usd is spread evenly over its hours by UTC day. A session without usd marks its days as a gap (`gap`, `gaps`).
- Categories (`CATS`): `dev` «Розробка», `req` «Вимоги», `proc` «Процеси», `fix` «Дефекти», `lead` «Ведучий» — the same five steps the token-report split uses ([README «Розподіл сесії за кроками»](../token-report/README.md)). Every session is split into them (owner, 2026-12-15: «але не лише ведучого, а всіх сессій»): a `lead-day` record and an `owner-session` record by their `split` (`splitShares`: the step names and the old owner categories `робота/дефект/накладні/зміна обсягу`, via `SPLIT_CAT`; no `split` → the record's `category`; neither → `lead` for a lead day, `req` for an owner session), and agent PR sessions by the PR's «Вид роботи». So «Ведучий» is only the lead's coordination. A lead day recorded before the split existed has none and stays all `lead`; `spend.stepFrom` is the first day after the ledger with a lead-day `split` (the page names it). The journal is read through `applyCorrections` (`tools/token-report/records.mjs`), so a correction line replaces its record.
- `splitDays`: the fixed part of each session (`fixed`, from a `split`) goes to its categories directly. Of the rest, lead = day.lead + unknown × avgLead (avgLead = usd-weighted mean of known lead shares; `leadEst` marks the estimated part); agents = total − lead − fixed, split into dev/req/proc/fix by the cost of PRs merged that day; with no merges that day, by the category mix of PRs merged within ±3 days.
- Per day also: `prs`, `sp` (estimated), `spF` (actual), `priced` (= not a gap and day < `recordedUntil`, i.e. the ledger covers it).
- `explainSpikes`: a spike is a day > 1.6× the median of the 7 previous days with data and ≥ $150 above it; a drop is < 0.45× the median and ≥ $150 below. Needs ≥3 previous days; today is skipped (incomplete). Each gets `why` (text built from categories, PRs and sessions) and `whyNotes` (session notes, each ≤170 chars). A gap day gets why «Сума не записана…». A $0 day under a median of ≥ $150 gets why «$0 проти звичних ≈ $N…: сесій цього дня в #180 немає — агенти не працювали…» (plus how many PRs merged that day from sessions recorded on other days) and no share shift, instead of «на 100% менше». Why the $150 floor: on cheap days ratios alone flag noise.
- Sessions outside the lead (formerly the category «Інші сесії», `other`; owner, 2026-12-12: «це треба відображати на борді серед усіх інших витрат»): sessions outside the lead — the owner's cloud and local sessions and the separate sessions the lead creates — from `owner-session` records of `docs/metrics/token-report.jsonl` (`token-report owner-day` / `owner-import`, [decision 2026-12-11](../../docs/decisions/log/2026-12-11-owner-sessions-accounting.md)). `otherSessions` makes one session per record on its UTC day (`other: true`; the sum is the record's `usd`, else its `tokens` priced by `prices.json` as `tools/daily-summary` does, else none); they add to the #180 ledger, which holds only the lead with its agents; since 2026-12-15 they have no category of their own: each goes to the categories of its `split` (above), and the day's `own` / `spend.cats.own` says how much of the total they are. They count in the capacity and the limit, but not in `recordedUntil` (the ledger's lag). `dataq.other7` / `otherUsd7` count them over 7 days; with none, the data check warns that the sums leave them out.
- `coord` — what the lead's coordination went to (owner, 2026-12-16: «хочу розуміти алокацію витрат ведучого, на що саме прийшли ці ресурси»): `{ src, from, to, days, usd, kind: { dev, req, proc, fix, misc, none }, cause: { agent, workflow, background, github, merge, owner, platform }, top: [{ pr, cat, usd }] }`, or null. `leadCoord`: each lead-day record after the ledger with a `coord` field ([token-report README «`coord` запису `lead-day`»](../token-report/README.md)) shares out its day's «Ведучий» dollars (`split` day `lead`) by `coord.pr` (‰ by the PR of each lead turn) and `coord.cause` (‰ by what woke him); a PR's kind is its category (merged: `cat`; open or closed unmerged: `categoryOf`), `misc` for a number that is no PR of the repo (an issue), `none` for «—» (no PR); `top` — the five dearest PRs. While no such record exists, `src: 'estimate'`: `parseWakes` reads the latest «## Ходи ведучого, <from> – <to>» table in the #180 comments (`wakes`), a row weighs turns × average context, a cause count × the row's context, over the «Ведучий» dollars of those days. The page shows it as the fold «На що пішли витрати ведучого» under the category tiles, marked «оцінка» for an estimate; a state without `coord` hides it.
- Weeks are aligned to the limit reset (from snapshots). Each week has `perSp` = spend on priced days / priced SP, and `partial`.
- The page shows: category tiles, mix bar, a chart by week or by day (tabs `gtabs`), in USD or % of the week (`stabs`), drill-down from a week into its days (`scrumbs`), the `why` list, SP per week, price per SP per week.

### 5.8 `limit` — weekly limit and forecast
- Snapshots: `limit-snapshots.jsonl` plus readings from `owner-limit` issues (entered on the page; note «з дашборда», reset taken from the last file snapshot).
- `limitCapacity`: median over snapshots with ≥10% used of (spend since reset ÷ used share) = estimated USD capacity of one week. Below 10% the ratio is too noisy.
- Pace (`limitPace` → `limit.perDay`, `limit.pace {from, days, pct}`; owner, 2026-12-12: «як рахується цей предікшн?»): this week's own. `reading` — the latest limit reading of this week, at least half a day after the reset: `cap × pct ÷ days since the reset` (it includes sessions the ledger does not hold); else `record` — the ledger since the reset ÷ its days; in the first hours of a week `prevWeek` — the previous week's spend ÷ 7. Why: the old pace was the average of the last 7 calendar days (`cost.usdPerDay7`, still in `cost`), which counted the idle days after the previous week's limit ran out and today, not yet in the ledger, as $0 — $95 a day against ≈ $350 (63 % in 2.7 days), so the page said the limit would last to the reset when it would run out in under two days. The hero names the pace and its source.
- `usedEst` = `usedEstimate(…)`: recorded spend + the pace × the time not yet recorded in the ledger, but not below the latest limit reading of this week priced at the median capacity (`cap × weeklyUsedPct`) plus the pace since that reading, because the ledger lags behind what Claude shows. The floor uses the median capacity, so it can differ from the reading's own week. `exhaustAt` (when the limit runs out at this pace; none at a pace of 0) and `idleDays` (days to reset with nothing left) follow from it.
- Price of 1 estimated SP (`estSpPrice` → `relPrice.priceEst`, `limit.price`): the median weekly `perSp` (actual SP of every merged PR) over finished weeks, the first week left out, × `factVsEst` (actual SP ÷ estimate, from `estimateAccuracy`); `lo/hi` = the cheapest and dearest of those weeks × the same factor. `relPrice` also keeps `factPrice` (the median) and `weeks`. Before 2026-12-12 it was the spend of days where half the PRs had an estimate ÷ their estimates, which counted the cost of PRs without one but not their SP. This is the dashboard's own price, not the rolling 20–40 PR price of `docs/process/sp.md` §3, and the range is the cheapest and dearest finished week, not P50/P80 of §4. `factVsEst` comes from the PRs that carry an estimate, so multiplying the all-PR price by it assumes those PRs are typical of the rest.
- `limitForecast` (`forecast`): walks the releases ahead, adds their SP (releases without SP get `round(items × accRatio / 5) × 5`), converts SP → USD → limit weeks, and gives each release an `eta {early, mid, late}`. A release's SP is `forecastSp(r, current)` (`spFrom`): the current release — SP left in its open rows (`rows`); a release with wave rows (`est.planLeft`) — SP left in those rows, or, when its estimate comes from requirement items (`spFromItems`), `max(est.sp − closed plan SP, planLeft)` (`est`); without rows — `est.sp`. Why (owner, 2026-12-12): the releases.md figure ignored merged rows (Рахунки 63 vs 25 open). `est.plan`, `est.planLeft`, `est.planUsd` carry the wave-plan totals; the release list meta shows «N SP за планом» for a release with rows (not PoC, not item-based) so it matches «Поточний реліз». The page uses it for «needed by ≈date» on questions (`needWhen`: a Р/П question is needed before the previous release ends; others before their own release).
- `releaseSpend`: each priced day's spend goes to the releases of plan rows merged that day, by `spFact`; days without such PRs follow the last mix seen.
- `fcHistory`: one point per build day (the forecast's limit week per release), carried over from the previous `state.json` through `mergeFcHistory`: clean (`cleanFcHistory` drops malformed points), replace today's point, sort by day, keep 120. Shown as «how the forecast moved». Each point also keeps `why` = `fcWhy(forecast, spPerWeek)`: `{sp: {key: release SP}, before: {key: SP of the releases before it}, spw}` (`cleanWhy` drops malformed ones). On a shift the page's «чому?» opens a row under it that names only what changed between the two points — the release's own SP (link to `#scope`), the SP before it, or the speed by more than 2 % (link to `#limnote`) — or says the inputs barely moved and the date crossed a limit-week boundary. Points written before this field show the current numbers and say from which day the breakdown is kept.

### 5.9 `focus` — «Що потрібно від вас»
Items in order, each with `kind`:
- `wave`: owner questions of the current wave plan (`waveQuestions`, section «Що потрібно від власника»), each with options and recommendation. `logged` = an answer already found in the decision log (`ownerLogAnswers` + `findLoggedAnswer`).
- `qs`: blocking questions of the next 3 releases that are active, closing or preparing.
- `card`: a release card waiting for approval.
- `poc`: PoC exit conditions owned by the owner, while there is no `release-poc` tag; with acceptance scenarios to answer yes/no.
- `rest`: link to all questions.
Why this order: what blocks the work of this week first.

### 5.10 Other fields
- `actions`: the short list of next actions the page uses in «5 хвилин з телефону».
- `decisions` (`unapprovedDecisions`): bullets in the decision log of the last 7 days of the form «- Рішення (ведучого|виконавця|автора|агента) (DATE; власник не схвалював[; вага: гроші|дані|обсяг|дрібне])», grouped by file and date. Weight orders them (money, data, scope first). The owner approves per file or all at once.
- `answers`: `owner-answer` issues and the owner's own issues with an `owner-key` marker (`ownerIssues`; pull requests left out), 60 days: `n, title, state, created, closed, comments, keys`. `keys` come from `<!-- owner-key: … -->` and mark which page items are answered, so the page hides their forms and shows «надіслано / ведучий обробив». On the questions page an answered question leaves the open list for a closed block «Надіслано, чекає обробки ведучим · N» at the end, and every count of questions — the tiles, filters and blocking top of that page, the release chips, the forecast rows and «Блокують» of the current release — counts only the questions still waiting (`waitingQ`; the build's `qBlocking`/`qAll` are not shown) (owner, 2026-12-10: answered questions looked unanswered while the lead had not moved them into the register). The live list read with the owner's key updates the counts at once; the cards move at the next render, so nothing jumps under the owner's hand. «Якщо є 5 хвилин» and the focus list «блокуючих питань найближчих релізів» follow every change of the answers too (the list hides answered rows and counts the rest in its title). Besides the register's options every question (and every wave question) offers «Свій варіант» (sent as the answer `own`) and «Потрібне уточнення», both with a required comment; a clarification goes under the key `ask:<key>`, so the question keeps waiting, and its card shows «Уточнення надіслано …» (owner, 2026-12-10).
- `stuck` (`stuckPrs`): open PRs with reasons `owner` (label `owner-decision` and no line «Рішення власника (YYYY-MM-DD)» in the body: the owner still has to decide; the line must start the line, optionally as a list item, so a mention mid-sentence of an older decision does not count, and it is one line for the whole PR: with several questions, one recorded answer already moves the PR to `lead`), `lead` (label `owner-decision` and that line present: the label stays after the decision, so the PR waits for the lead and nothing is asked of the owner), `ci` (red check: failure, timed_out, cancelled, action_required; only the newest run of each check name counts — by run id, then completion time (start time for a run still going); on a full tie the run listed first stays — so a cancelled run with a newer run of the same name is not red, #1183; at most 4 names; running checks counted as `pending`), `idle` (≥ 48 h, `STUCK_IDLE_H`). Sorted by number of reasons, then idle time. The page shows, under each PR, what each reason expects from the owner (`WHY[w].act`: only `owner` asks for something), and «Що потрібно від вас» lists only `owner` PRs.
- `waste` (`reworkCost` + `unmerged`): over 7 days: `usd7` (cost of merged PRs), `rework7` (cost of roles `f` fix and `c` confirmation), `prs7`, `twoRounds7` (PRs with ≥2 review rounds), `dear` (top 6 by usd/SP), and `unmerged` (cost of PRs closed without merge). The 7-day window is counted by the PR's merge date (`merged_at`), not by the date of the cost record: one batch writes many PRs at once, so the record date would keep week-old PRs in «this week». A record whose PR is not in `merged` (closed without merge, or beyond the 100 closed PRs read) keeps the record date: it still counts in `usd7` and `prs7` for a week, on purpose, because that money was spent; it never enters `dear`, which needs `spFact`.
- `estimates` (`estimateAccuracy`): for estimated, merged PRs: share within ×0.5–2 of actual, `under`, `over`, the actual/estimate ratio, the ratio by week, the worst 5 of 14 days by |log k|, and how many actuals fell in P10–P90 (`inRange`).
- `quality`: review rounds over 14 days (1, 2, >2); bugs opened and closed per week; `fixShare`.
- `risks`: S1/S2 defects from the dashboard block, tech debt, open PRs idle ≥12 h.
- `cloud`: progress to the cloud release (tag `release-cloud`, `infra/start/kms.tf` present, questions of types Р and В).
- `pace`, `recent`: SP per week and recent merges.
- `cost`, `relPrice`: cost summaries and price of SP per release.
- `dataq` «Наскільки можна вірити цифрам»: `ledgerLagH` (hours since the ledger's last session), `gaps7` of `sessions7` (sessions without usd), `snapshotAgeD` (age of the last limit snapshot), `kindExplicit` (share of 14-day PRs with «Вид роботи:»). Why: every forecast above depends on these, and the owner should see when the numbers are weak.
- `scope`: items per release now vs 7 days ago, plus the top 8 changed features for the PoC, and `spPerItem` (SP of the sized release cards ÷ their items). The page shows it in SP, items × `spPerItem` (owner, 2026-12-07: «в СП, а не в пунктах»), or in items when no card is sized; it shows the PoC and one sum for the rest, because requirement items still carry the old slice tags (PoC v2, MVP, v1…) until they move to release keys. On failure `{error}` (the page says so; the build does not fail).
- `shots`: screenshot files committed in 7 days (the page loads them from raw.githubusercontent.com). A thumbnail opens the dialog `shotdlg` on the same page (owner, 2026-12-07): ←/→ buttons, arrow keys and a swipe of more than 40 px go through every screenshot of the week, wrapping around; neighbours are preloaded. Under the image: the PR title, the line of the PR body that names the file (fetched once per PR, without the key — GitHub allows 60 such requests an hour per address; on failure the line is left out), the file, the date and the PR link. All of it is set as text (`textContent`, DOM nodes), never as HTML. Ctrl/⌘/Shift-click still opens the file in a new tab; a browser without `<dialog>` keeps the plain link.
- `batch` (B2, `docs/plans/release-ui-base.md`): the batch review sheet. The newest batch of `design/canvas-proposals/` with at least one register item (`--batch YYYY-MM-DD` names another), read with `loadRegister` of `tools/screenshots/batch-register-lib.mjs` (B1): `{batch, counts, items[{id, title, kind, board, status, link, open, before, after}]}`, or `null` when no batch has items. `before` / `after` come from `items.<board file>.before|after` of the batch's `register.json` and are published only as an https address inside `raw.githubusercontent.com/<repo>/` (`snapshotUrl`), otherwise `null`; an item without a board has none. The page section «Аркуш перегляду партії» shows both snapshots, a comment field and «ОК» / «Дефект» for each item (owner decision Q-073 «а», 2026-12-11: one batch, an «ОК» on each board). Both buttons open a prefilled `owner-answer` issue (no token, nothing written to the repository) with the key `batch:<batch>:<item id>` (the item then shows «надіслано»); a defect needs a comment and names the item, its board and its snapshots in the issue. Empty register: a line saying so; item without a board: «без дошки». The section is a `details.fold`: folded while no item has a `before`/`after` snapshot (the summary says «знімків до/після ще немає»), open from the first draw once one has; only the first draw decides, so a redraw after an answer keeps the owner's choice (owner, 2026-12-12).

## 6. The page (`owner.html`)

Sections in order (ids): header `stamp`, banner `stale`; `focus` («Що потрібно від вас»: `quick` 5-minute list, `hero` runway, `todo` items, `sent` (folded by default), `sendcfg` key form); `visit` («Що змінилося», tabs `visittabs`: since the previous visit, stored in localStorage `willowsum-dash-visit`, or the last 1, 3 or 7 days; the choice is kept in `willowsum-dash-visit-range`; without the key visits are per browser, with it one visit across devices, see below); `stuck`; `waste`; `scope`; `decs`; `news` (screenshots added in `docs/validation/screenshots` and `docs/design`, not `docs/design/redesign-notes`, over 7 days; «Переглянув» on a PR and «Переглянув усе» hide it on this device, localStorage `willowsum-dash-seen-shots`, «Показати переглянуті» brings it back, owner 2026-12-10; keyed by PR number, so new shots added later to a PR already seen stay hidden); `limit` (`limhero`, `limtiles`, `limform`, a link to `releases`, `fchist`, `estbox`); `releases` («Релізи: стан і прогноз», `fcaxis` + `rel`: one folded row per release with its forecast line and date, owner 2026-12-10; the PoC stays on it after its development; a phase status the page does not know, such as `planned` before #1580's «заплановано», shows as its raw name instead of breaking the page, and a release in `closing` reads «закриття»); `questions` (`qtiles`, `qtop`); `current`; `pace`; `spsec` (cattiles, mixbar, `ssvg` + `gtabs`/`stabs`, `scrumbs`, `why` + `whymore`, `sptiles`, `wsvg`, `psvg`); `quality`; folded `cloud` and `risks` (a folded card keeps its own height, `section:has(>details.fold:not([open]))`); `dataq`. A second view `qview` (route `#questions`) lists all questions as cards with a type filter `qfilter` and the list `qlist`.

Items of `todo` (`details.fi`, key `t:<kind>:<file|key>`) fold with their instructions and start open. The PoC conditions are one list `pocall` (owner, 2026-12-07: «має залишитись лише перший перелік, який відкривається за потреби»): a condition on the owner is a row `details.cond` (key `p:<n>`, `data-shut`) that unfolds to its instructions and answer form and starts closed; an owner item missing from the list is added at its end. The keys the owner set against the default are kept in localStorage `willowsum-dash-fold` (at most 100).

### 6.1 Acting from the page
- Every action is a `form.fx` with `data-f=<kind>` (wave, q, card, cond, scen, dec, decall, lim, …). `BUILD[kind](form)` turns the form into an issue; `sync` enables the send button only when the form is complete.
- Without the key the page does not leave (the owner does not want to be sent to GitHub, #1298): the button shows an offer under it, «Налаштувати» (shows the key setup inside that card, so it works on the questions page too, where the dashboard and its `sendcfg` are hidden; «Зберегти» works in either place and then tells the card the key is saved). With a key that GitHub refuses (401, 403, 404) a send shows «Замінити ключ» under the error: the same setup in the card, and the new key replaces the old one (or the owner edits the key's access on GitHub) or «Цього разу через GitHub» (opens the prefilled `github.com/<repo>/issues/new` in a new tab; the owner presses «Submit» there). GitHub drops the label on its mobile site, which is why the build also reads the owner's issues by the marker.
- With the key: the page POSTs the issue itself via the API, then refreshes `sent` and marks answered items. `sent` reads the owner's own issues (`issues?creator=<owner>&state=all&since=<60 days>`), keeps those with an `owner-key` marker, and lists the open ones.
- Labels: `owner-answer` (answers, approvals, decisions), `owner-limit` (limit reading, body `<!-- owner-limit N -->`), `owner-decision` (a PR changes requirements, AGENTS.md or skills and needs the owner's decision; the label stays after it, so the dashboard reads the decision line in the body).
- One visit across devices (owner, 2026-12-07): with the key, and only when `/user` is the repository owner, the page reads the owner's issues (`issues?creator=<owner>&state=all&sort=updated&direction=desc&per_page=100`) and takes the newest whose body has `<!-- dash-visit: <encodeURIComponent(JSON)> -->`, the same `{ seen, cmp }` as localStorage. Both values are checked for shape; the one with the later `seen.at` wins, and a gap over 2 hours begins a new visit. The body is PATCHed only when `seen` or `cmp` differs from the issue's, so at most once a visit (2 hours); the first time the page creates the issue «Дашборд: позначка візиту (службова)» and closes it as not planned. Editing a body notifies nobody; the body has no `owner-key` / `owner-limit` marker, so it neither rebuilds the page nor counts as an answer. Any failure keeps this browser's count. Tested in `test/owner-views.dom.mjs`.
- Every answer body carries `<!-- owner-key: k1 k2 … -->`. Keys: `wave:<file>:<n>`, `q:<Q-id>`, `card:<rel>`, `cond:poc:<n>`, `scen:poc:<n>`, `dec:<file>`, `decall:<date>`. The next build reads them into `answers`; the page hides answered forms, dims an answered question card (`details.qc.q.answered`), leaves it out of «5 хвилин» and offers «Відповісти ще раз».
- Until a build or the live list shows a send, this browser remembers it: localStorage `willowsum-dash-sent`, `[{at, keys}]`, at most 50, 14 days (`mine`, `noteSent`, all in try/catch). The item shows «Надіслано … · чекає обробки» without an issue number; an answer with those keys created no earlier than 10 minutes before `at` replaces it. «Відповісти ще раз» forgets it (`forgetSent`). The GitHub choice is noted when the tab opens, so if the owner closes GitHub without sending, «Відповісти ще раз» undoes it.
- An issue opened or labelled by the owner with an `owner-key` or `owner-limit` marker rebuilds the page (workflow `issues: [opened, labeled]`, `build` job `if:`), so the answer shows within minutes, not at the next merge. No schedule. A labelled send fires both events; `build` has its own concurrency group `progress-dashboard-build` with `cancel-in-progress: true`, so only the newer build publishes (`labeled` stays for a label set by hand). The `if:` compares the author with `repository_owner`: should the repository move to an organisation, this never matches (fails closed) and must name the owner's login.
- The lead processes these issues: logs the answer in the decision log / register, closes the issue. This part is the lead's process (pr-pipeline), not the page's.

### 6.2 The owner key
- A fine-grained PAT, this repository only, permission Issues: write, 90 days. The page links to GitHub's «new token» form prefilled (`NEW`).
- Stored only in this browser: localStorage `willowsum-dash-token` (read in try/catch: a browser that refuses storage has no key, and the send button offers the setup). It goes only to `https://api.github.com` (CSP `connect-src`). `who` shows the login; `tokerr` the error (textContent); `tokoff` forgets it.
- Owner decisions 2026-12-06: the key must stay fine-grained, for Willowsum only, with the Issues permission only (no contents, no workflows, no other repository).
- An answer sent from the page is an `owner-answer` issue, which anyone holding a token could forge. So before acting on one that decides money, data or scope, the lead lists those answers to the owner and waits for confirmation (owner, 2026-12-06).
- Errors: 401 «токен не підходить або закінчився», 403/404 «у токена немає доступу до issue Willowsum».

## 7. Security

The page renders repository text (registers, plans, PR titles, issue titles, ledger notes) through `innerHTML`, on a public origin, in a browser that may hold a write token. So:

### 7.1 Rules in the page
- CSP meta: `default-src 'none'`; `script-src 'sha256-…'` (the one inline script); `connect-src 'self' https://api.github.com`; `img-src 'self' https://raw.githubusercontent.com`; style inline; `referrer no-referrer`.
- **The script hash must be recomputed whenever the script changes** (current: `LbQmVTGaCAyvkpEsJug1KiskiD3W0VOLI71Y93C/RKc=`). A test fails when it does not match. Compute: sha256 of the exact script text between `<script>` and `</script>`, base64.
- `esc()` escapes `& < > "` and must wrap every data value written into HTML, including IDs, keys, enums used in attributes, and numbers that come as strings.
- `go(href, text)` allows only `#…` and `https://github.com/…` links.
- `REPO` is used only when it has the owner/name shape.
- No CSS selectors built from data (radios are found from their form).

### 7.2 The escaping probe (#1291, in #1294)
`test/owner-escape.dom.mjs` renders `owner.html` in jsdom from `fixtures/state-probe.json` in three runs (without the key and with a previous visit 48 h before; with the key; with the key while GitHub answers 500 and the scope count failed), each twice: every text field gets a plain suffix, then a hostile one (`<i data-pwn>" data-pwn="&amp;`). It clicks tabs, folds, filters and chart points, and with the key sends an answer the stub API refuses with a hostile message. It asserts: no page errors; identical element/attribute shape; the hostile text shows as text as often as the plain one (>150 times); every `$("id").innerHTML =` sink is reached, and so is every other HTML sink site in the `OTHER` list (`svg`/`svgEl`/`tip`/`tp.innerHTML`, `insertAdjacentHTML`, `outerHTML`); a sink site the list does not name fails the test; with the key, requests go only to `api.github.com/repos/minakovval/Willowsum/…` and `/user`. Across the runs, every `esc()` call of the page runs at least once (the probe runs a copy of the page in which each call records its number), and every mention of an HTML writer (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `setHTMLUnsafe`, `parseHTMLUnsafe`, `createContextualFragment`, `srcdoc`, `DOMParser`, `document.write`) is spelled `x.innerHTML =`, `x.outerHTML =` or `x.insertAdjacentHTML(` — an allow-list, so `+=`, `??=`, `["innerHTML"] =`, `Object.assign(el, { innerHTML })` and the like fail and the sink lists cannot miss one.
- Needs jsdom (root devDependency 29.1.1), so it is not `*.test.mjs` and runs in the `web` job of `pr-checks.yml` after `pnpm install`.
- When the fixture shape changes (new field in state.json the page renders), regenerate the fixture from a real state.json with the trimming script: arrays cut to 3, free text replaced by «Текст N», dates/ids/numbers kept, `repo` = `owner/repo`. Run `node tools/progress-dashboard/test/mkfix.mjs <state.json> tools/progress-dashboard/test/fixtures/state-probe.json`.
- The committed fixture was also edited by hand after trimming, so that the probe reaches rare branches: a spike day with `why`/`whyNotes`, a question with `recBy`/`recNote` and its recommended option, a wave question with no answer, a `poc` focus item (conditions 1, 2, 5, 6 and a scenario), a closed wave (`rows: null`), a release with no dev waves, one with its own DoD and an external condition, a stuck PR waiting for the lead, and a forecast-history point 8 days old. A regenerated fixture must keep such cases: the «every sink reached» and «every esc() call» tests say what is missing.

Never commit real register or ledger text into the fixture.

### 7.3 Publishing rules
- `publicState` allowlist (§5). A new field: add it to `STATE_KEYS` (or `DAY_KEYS`) in the same PR, with the reason in the PR body.
- Every dashboard PR touches the pipeline → label `sensitive` → security-review.

## 8. How to run and test locally

```bash
# unit tests (no install needed)
node --test tools/pr-rules/test/*.test.mjs tools/progress-dashboard/test/*.test.mjs     # 564 pass
# escaping probe (after pnpm install)
node --test tools/progress-dashboard/test/owner-escape.dom.mjs                           # 18 pass
# reviewer's query set (АН-14): five weekly tables + a sample of 10 PRs; --week <start YYYY-MM-DD>
node tools/progress-dashboard/review-queries.mjs --week 2026-12-11
# build state.json on live data (needs gh auth and full git history incl. tags)
node tools/token-report/index.mjs dashboard --format json --jsonl docs/metrics/token-report.jsonl \
  --plans docs/plans --plan latest --history /tmp/history.json --events tools/progress-dashboard/events.json \
  --limits docs/metrics/limit-snapshots.jsonl --forecasts docs/metrics/forecast-journal.jsonl \
  --coverage /tmp/coverage.json --register docs/plans/owner-questions-later.md --releases docs/plans/releases.md \
  --github > /tmp/dash.json
node tools/progress-dashboard/state.mjs --dashboard /tmp/dash.json --prev <old state.json> --out /tmp/state.json
# view: put owner.html as index.html next to state.json and serve the folder
```
- Regression check used on every change so far: run state.mjs on main and on the branch with the same `--prev`, diff the outputs; explain every difference in the PR body.
- Visual check: Playwright at 1280 and 390 px, no horizontal scroll, no console errors except 404s for screenshots that are not local.

## 9. How to change it (checklist)

1. Logic → a pure function in `state-lib.mjs` + tests in `state-lib.test.mjs` named by the criterion (`PRC-02 (owner, <date>): …`). `state.mjs` only gathers and calls.
2. New published field → `STATE_KEYS`/`DAY_KEYS`, the fixture, and the page with `esc()`.
3. Page script changed → recompute the CSP hash; run the probe; check both widths.
4. A new `innerHTML` sink → make sure the probe reaches it (or list it in the probe with the reason).
5. Label `sensitive`; requirement line PRC-02; record owner decisions in the decision log; small author decisions listed in the PR body.
6. ≤1500 lines per PR. No new dependency without the rule: released ≥7 days ago, no install scripts, named in «New dependencies».
7. Thresholds are deliberate; changing one needs a reason in the PR body. Summary: runway colours 2/5 days; stuck 48 h; idle risk 12 h; spike 1.6× median and $150, drop 0.45× and $150, ≥3 previous days; limit capacity from snapshots ≥10%; price of an estimated SP from the median of finished limit weeks without the first one; estimates «within» = ×0.5–2; fcHistory 120 points; answers 60 days; decisions 7 days; quality 14 days; whyNotes 170 chars; stale banner 24 h; owner key 90 days.

## 10. Known gaps and ideas not done

- `publicState` filters only the top-level keys and the keys of a day; fields nested in a section are published as built (see the comment at `STATE_KEYS`).
- The probe proves every `esc()` call runs, not that every value the page writes passes through one; a new unescaped value still shows only as a changed shape or a missing hostile count, and only if the fixture reaches it.
- The stuck-PR reason `lead` does not know the lead's docs-PR queue order; the page says only that the PR waits for the lead.
- USD is an estimate from token prices; the weekly limit is a share of a subscription. Capacity is only as good as the owner's limit readings: the page asks for them (`limform`), and `dataq.snapshotAgeD` shows their age.
- Plan rows are linked to PRs by «Рядок плану:» / the token-report `plan` field. A PR without either does not close its row, and the runway overstates work left.
- Category depends on «Вид роботи:» or title patterns; `dataq.kindExplicit` shows the coverage.
- Days the ledger does not cover are gaps; their spend is unknown, not zero, and they are excluded from prices.
- The legacy page is removed (D7, Q-085); `history.mjs` is kept as the input of `token-report dashboard`.

## 11. Decisions and history

- Owner decisions 2026-12-06: the redesign (focus first; actions from the page without going to GitHub; daily chart kept next to the weekly one; the v2 proposals list accepted as a whole); the dependency rule. Log: `docs/decisions/log/2026-12-06-owner-dashboard-redesign.md`.
- Earlier logs: 2026-11-19 (coverage), 2026-11-27 (features and no-items), 2026-11-28 (token efficiency), 2026-12-04 (accounts, dashboard publish).
- Follow-up issues: #1290, #1291, #1293 (all closed by #1294 when it merges).
- #1298 (owner, 2026-12-06): the owner answered Q-034 on GitHub's mobile site, the issue lost its label and the question still looked unanswered, and the page had sent the owner to GitHub. Since then answers are found by the marker in the owner's own issues, sends are remembered in the browser until a build shows them, a marked issue rebuilds the page, and without a key the page offers the setup instead of leaving.

### D7: the transition

- The 18 blocks of the old owner page move by the card table «Чинні 18 блоків» (Q-084, блок В); `test/levels-d7.test.mjs` checks each against the built level files. «Аркуш перегляду партії» and «Що нового в продукті» are two rows of «Розбір» (`d7-batch`, `d7-news`) that lead to `owner.html#batch` and `#news`; «Хмара» is `d28-cloud` among the releases («не розгорнуто, через N релізів»).
- The main page is `levels.html` as `index.html`. Every module `levels.html` or `levels-view.mjs` imports (`levels-view.mjs`, `levels-lib.mjs`) is in the four publish lists of the workflow (`levels-published-imports.test.mjs`).
