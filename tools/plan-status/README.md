# plan-status (PRC-02)

Generates the status tables between `<!-- generated:status:start … -->` and `<!-- generated:status:end -->` in
`docs/plans/*.md` from merged PRs (`git log`), `req-check --coverage` and `docs/plans/poc-exit-confirmed.json`.
The link «row → PR numbers» is data in `docs/plans/status-sources.json`.

```
node tools/plan-status/index.mjs --write                    rewrite the tables
node tools/plan-status/index.mjs                            strict: exit 1 when a table differs from the generated one (main)
node tools/plan-status/index.mjs --ref <sha> --base <rev>   PR mode
```

## Why two modes

A table lags `main` by one PR after every delivering merge (a PR cannot list its own number), and every other merge
moves what the generator computes. A strict check on a PR would turn every open PR red after each merge and force
`--write` after each sync. So:

- **PR mode** (`pr-checks`, `--ref <head> --base <base>`) checks only what the PR itself wrote. The file is read at the
  PR head; a block line that is not in the file at the PR's merge base (so the PR added or changed it) must be a line
  the generator produces at the PR head. A PR that does not touch the tables, or another PR merged after the base,
  never fails it. A status typed by hand, or a stale line the PR itself edited, fails and names `--write`.
- **Strict mode** (no `--base`) runs on `main` in the workflow `plan-status-main` (push to main, red run): drift of `main` is
  reported, never pushed. It is fixed outside the PR check: the next PR that touches the tables (or a plan-status PR)
  runs `--write`. Nothing is pushed to `main` automatically.

`--ref` and `--base` must be revisions (a value starting with `-` is refused, exit 2).
