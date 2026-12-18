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

## Wave plans from wave 8 on (owner, 2026-12-15)

The «Статус» cell of a row in `docs/plans/wave-N.md` (N ≥ 8; the table whose header has «Статус») follows the merges
without a person editing it. `--prs-file <f>` (one `{number, body}` JSON object per line, e.g.
`gh api --paginate "repos/<repo>/pulls?state=closed&per_page=100" --jq '.[] | select(.merged_at != null) | {number, body}'`)
turns it on:

- The row of a PR is its body line `Рядок плану: wave-N.md №R` (optionally `(частина k з n)`; the path `docs/plans/` and
  the `№` are optional). A PR counts only when it is on `main` (`git log`). No such line: the PR names no row. A line that
  names a managed wave file but has no numeric row (`wave-8.md G20`, `wave-8.md (статус)`) is a `::warning`. Plans of
  waves 1–7, `poc-wave-N.md` and release cards are not managed here (their tables: the blocks above).
- A row with merge history shows `злито (#a, #b)` when a PR closes it (no «частина», or the last part), else
  `частково: злито #a, #b; лишилось …`; the hand tail «лишилось …» stays, minus the PRs of it that have merged; when all of
  them are on main the row closes. A hand cell that says it is done («зроблено: злито #…», «PR #…») with no «лишилось» tail stays closed as
  `злито (#…)` while its PRs are on main; only a new PR line «(частина k з n)» with k < n, or a tail, makes it «частково». A row with no merge history keeps its hand wording («не почато»). `waves` in
  `docs/plans/status-sources.json` is the one-off list of PRs merged before the line was required (wave 8 as of #1816).
- `--write --prs-file …` rewrites the cells; without `--write` every divergence is a `::warning` and the exit stays 0:
  a cell marked «злито»/«частково» with no merged PR, a PR on main that names a row whose status does not list it, a
  status that lists a PR that is not on `main`. PR mode (`--base`) never reads the file.
- `.github/workflows/plan-status-sync.yml` (push to `main`) runs both and sends the result as one PR «plan-status: sync»
  from `bot/plan-status` (token `OWNER_ANSWERS_PR_TOKEN`, like `owner-answers-pr.yml`; without the secret it only warns).
  Nothing is pushed to `main`; a PR needs a human merge (`automerge`). A row with several PRs: write `(частина k з n)`.
