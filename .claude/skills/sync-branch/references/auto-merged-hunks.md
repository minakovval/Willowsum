# Auto-merged hunks

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Read when git merged files that both sides changed (`sync-branch` §4).

Before committing:

1. List the files both sides changed: `git diff --name-only HEAD...origin/main` against your branch's own changed files
   (`git diff --name-only origin/main...HEAD`, taken before the merge); read every hunk of each file in both, then the
   merged result (`git diff HEAD` on the staged merge).
2. Grep for the **old forms** of anything main renamed, moved or removed (routes, env variables, function and file
   names, config keys, copy) and for the new forms your branch must now use. Example: main moved to hash routes
   (`/#/…`) while the branch built a fragment link; git merged both into `/#/password/reset#token=` with two `#`.
