---
name: change-requirement
description: Change Willowsum requirements, screens or shared П-rules without code — move scope between releases (PoC to PoC v2 or MVP) with `--move`, reword an FR or AC, record an owner decision in the text. Decisions collected first, impact analysis, edits only in the requirement sources, views regenerated, every dependent slice updated or listed as a follow-up, one batch PR with the lighter review. Use when a task changes docs/requirements/ rather than implements one.
---

# Change a requirement

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-18

Input: a requested change to requirements, screens or shared П-rules (PRC-02), usually a batch. Output: one docs-only PR
for the whole batch, every dependent artifact updated or listed as a follow-up, views regenerated with 0 errors,
decisions in the decision log. Code is out of scope (`implement-requirement`). Format: `docs/requirements/README.md`,
«Source and generated release views».

**Edit only sources** (`<module>/<ID>.md`). The files `<ID>.<release key>.md` next to it are generated views: never
edit, create or delete one by hand; change the source and run `node tools/req-check/index.mjs --views`.

## 1. Collect the decisions first

1. Before the first edit, list every change of the batch with its decision: the owner's answer (date, where, quote) or
   the lead's decision on a small detail (AGENTS.md «Ambiguity»). A change without a decision is not made: put it under
   «Open questions for the product owner» and keep the old text.
2. One batch = one PR; do not mix in changes nobody decided.
3. Scope removed from PoC goes to PoC v2 by default; any other target needs the owner's explicit choice — ask before
   editing.
4. New product features in PoC are frozen: `pr-pipeline` §2, «PoC requirements freeze». Detail only the current
   release: `docs/requirements/README.md`, «Detail only the current release».
5. **UI texts are not edited here.** For a screen not yet built, a UI text changes in the screen's «Тексти» block in
   the live canvas (read it first), then one PR updates the snapshot `design/canvas/` and `uk.ts`/`en.ts`; a requirement
   says only what the text conveys and where («кнопка підтвердження на S-050 (текст — канва)») —
   `docs/design/ARTIFACTS.md`, «Тексти інтерфейсу: канва — єдине джерело». For a built screen the text changes in
   `uk.ts` (canvas-process rule 12а).
5б. **Approved board batch:** the board approval already covers the requirement changes that follow from it; one sweep
   PR first, then code (canvas-process rule 12б).
6. **Ambiguity sweep.** Every FR, AC, EC or NFR item, П-rule or glossary entry the batch adds or rewords is checked
   against the eight classes of ambiguity before the PR is opened; each finding is fixed in the text, asked as an owner
   question or recorded as a lead decision, and listed under «Impact» — [ambiguity checks](references/ambiguity-checks.md)
   (read when you write or reword an item).

## 2. Impact

1. Run `node tools/req-check/index.mjs --impact <ID | slice | S-id | board | П-n | UC-id | module>` for every target
   you change (a slice is `BUD-16@PoC`). To read one slice with its dependencies, decisions and coverage:
   `node tools/req-check/index.mjs --show <ID@release>`, not whole folders.
2. Update each dependent slice in the same PR (in its source), or list it under Follow-ups in the PR body; the lead
   opens the issue. No dependent slice is left silently unchecked.
3. State in the PR which releases the change touched and which it deliberately left unchanged, and why.

## 3. Moving scope between releases: `--move`

Split a large scope move or migration into parts: one agent, one part. Move items only with
`node tools/req-check/index.mjs --move <ID> --items FR4,AC5,EC2 --to "PoC v2" [--from PoC]`, act on every part of its
report, update the card part and module README row by hand — [full procedure](references/move.md) (read when you move
items or add a release to a requirement).

## 4. Housekeeping

1. Update the «Оновлено» line of every changed document that has one; keep «Створено».
2. Decision-log entries go in a **new file** `docs/decisions/log/YYYY-MM-DD-<short-slug>.md` (one file may hold the
   batch's entries) and say whose decision each is:
   - owner decision: «власник (YYYY-MM-DD, чат або PR; схвалено): …» with the source quoted;
   - lead decision: «рішення ведучого (YYYY-MM-DD): …», saying that the owner has not approved it.

## 5. Owner decision lines

A line `Рішення власника (YYYY-MM-DD): …` only for a decision the owner actually gave in chat or in the PR; quote the
source (date, where, the owner's words) in the decision log, in the requirement text where it belongs, and in the PR
body. No owner decision yet: no line; the question goes to «Open questions for the product owner» and the old text
stays.

## 6. Regenerate and check

From the repository root, in this order, 0 errors:

1. `node tools/req-check/index.mjs --views`;
2. `node tools/req-check/index.mjs --check-mentions`;
3. `node tools/req-check/index.mjs --check-fingerprints` — an item whose text you changed after its tests were checked
   fails, naming those tests: re-check them; if they still match, run `--update-fingerprints <ID> "<release>/<item>"`
   and explain under «## Why the tests and code still match», otherwise stop and tell the lead (the tests or code must
   change with the text: `implement-requirement`);
4. `node --test tools/req-check`.

Commit the sources and the regenerated views (on a conflict: `sync-branch`). The traceability files and the req-check
report are not committed; to read one, generate it with
`node tools/req-check/index.mjs --quiet --traceability --report docs/validation/req-check-report.md`. Run
`prettier --check` on the changed non-requirement files.

## 7. PR

Scratchpad files only under a prefix unique to the PR and role (`pr153-req/`); before PATCHing a PR body from a file,
check that it names this PR.

1. Title `<ID>: <what>`, or `PRC-02: <what>` for a batch over many requirements. Draft until the reviews are Ready. Body:
   `.github/pull_request_template.md`, with `Вид роботи: зміна обсягу` and `SP: N (P10 a · P50 b · P90 c рядків)`, your
   estimate before the work.
2. «Owner decision»: the decisions this PR implements, with quote and source (§5).
3. «Impact»: the `--impact` summary, the ambiguity sweep, a table «що змінено → у якому зрізі», the releases changed and
   left unchanged with the reason, the `--move` warnings and what was done with each, follow-ups, the results of §6.
4. «Sensitive areas touched»: tick it only if the change touches the requirements of a sensitive area (auth,
   permissions, isolation, encryption, money, retention).

**Local PR checks before every push and body change**:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/pr<n>-<role>/body.md
```

Exit 0 required; tick «Sensitive areas touched» if it lists `sensitive` — [details](../../references/local-pr-checks.md) (read when the output is unclear). GitHub 502 / 503 /
«token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

**Report to the lead** (form: `implement-requirement`, «Stop and hand over»), once, at most 5 lines: `PR: <url>`,
`Head: <full SHA>`, `Result: <CI; the batch's changes, counted>`, `Blockers: <… or —>`, `Owner questions: <… or —>`.
Everything else goes in the PR body.

## 8. Review (lighter rule)

One `review-pr` pass in a different session on a lighter model (unless a changed line touches a security rule), with
the fixed six-row checklist; a `security-review` only for moved or reworded lines that state a protection —
[checklist](references/review-checklist.md) (read when you review or brief that review).
