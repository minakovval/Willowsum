# Local PR checks (description and labels)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Read when you are about to push, open a PR or change a PR body and need the details of the local check.

Before `git push`, opening the PR or PATCHing its body, write the body to your own scratchpad file and run, from the
worktree root:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/pr<n>-<role>/body.md
```

It runs offline what the CI job `traceability` (description) and the label job check, on `git diff origin/main...HEAD`:
the title's requirement ID, the template sections, the labels CI will set. Exit code 0 is required: fix every `ERROR`
line. It lists `sensitive` labels → tick «Sensitive areas touched»; it lists `owner-decision` → the body records the
owner decision the PR implements. Always fetch first: a stale `origin/main` lists the wrong files. `--base <ref>`
compares with another ref; `--root <dir>` checks another checkout.
