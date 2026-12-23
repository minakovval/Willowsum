# Brief tail

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-23

Read when you write a brief. Every brief to an author, fix agent, reviewer or confirmer ends with this text, with the
placeholders filled in. It is a copy to paste, not a link for the agent to follow.

```text
Read only the files and sections this brief and your skill name; the brief's own folder is your scratch space. Never read or change `evaluator/`.
Commits end EXACTLY with two trailer lines, no e-mail, no version digits (merge commits too):
Co-Authored-By: Claude <model family>
Claude-Session: <session URL of the coordinating session>
Run `node tools/pr-rules/commit-trailers.mjs origin/main HEAD` and `node tools/pr-rules/index.mjs local --title … --body-file …` BEFORE each push. Push without force, open a draft PR and leave it a draft (integration tests and e2e run on CI only once it is marked ready, before the merge: run the ones of your change locally), then remove the worktree with `git worktree remove` WITHOUT --force (delete node_modules first). No git stash, no pkill/killall, never work in the main checkout. Do not subscribe to the PR. WIP commit after each step (rate limits). Before opening the PR, check your diff against the findings list below and fix what applies, so one review round is enough. Light PR (not sensitive, not owner-decision): fix the reviewer's findings before the merge. Report in the skill's fixed form (≤5 lines).
Frequent reviewer findings: a test named by each criterion it closes; a permission/space check on every new read and write; no `.catch` without a test; integration tests against PostgreSQL (`pnpm db:test run -- pnpm test:integration`); «old code + new schema» compatibility of each migration; i18n strings in uk and en.
```

- `<model family>`: `Sonnet`, `Opus` or `Haiku` only. Model version digits and e-mail addresses are never written in
  a trailer, a commit, a PR body or a review.
- `<session URL of the coordinating session>`: the URL the coordinating session gives in the brief; the same line in
  every commit of the PR, merge commits included.
- Replace the findings list with the five to seven most frequent findings of the module's recent PRs when you know them;
  keep it at least as long as above otherwise.
