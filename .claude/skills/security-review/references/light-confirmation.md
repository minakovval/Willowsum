# Light confirmation (`security-review` §0, detail)

**Створено:** 2026-12-17 · **Оновлено:** 2026-12-17

Read when a `sensitive` PR changes only test titles or comments in sensitive paths, or when you check that a reviewer
patch adds no directive comment.

For every sensitive file, `git diff origin/main...<head> -- <file>` shows only changed test titles (`describe` / `it` /
`test` strings) or comment lines, and the same file with those lines stripped is unchanged (`git diff -G'.' --word-diff`
helps).
- A title counts only as the literal string argument: no change to the call itself (`.skip`, `.only`, `.todo`,
  `.fails`, `.each`, `.concurrent`, `.runIf`/`.skipIf`, a new or removed `it`/`describe`) and no `${…}` expression in it.
- A comment counts only when it is not a directive. Directives: any added, removed or changed
  `eslint-disable`/`eslint-enable`/`eslint `/`global`, `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`,
  `@vitest-environment`/`@jest-environment`, `prettier-ignore`, `gitleaks:allow`, `istanbul` or `c8` ignore,
  `@type`/`@typedef` in a `.js`/`.mjs` file, a shebang, or a `#` line in YAML that is not a comment (inside a block
  scalar) → full review.
- Then post one short review: «Light confirmation: only test titles / comments in <files>», `Reviewed head: <SHA>` and the
  verdict line. Any logic, assertion, fixture or configuration change in a sensitive path → full review.
