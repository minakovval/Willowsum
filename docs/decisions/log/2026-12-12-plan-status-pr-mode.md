# 2026-12-12 — plan-status: the PR check looks only at what the PR wrote

Lead decision, PR #1658 review round. The generated plan tables lag `main` by one PR after each delivering merge, so a
strict check on PRs would turn every open PR red after another PR merges. The PR check (`pr-checks`) now fails only
for table lines the PR itself added or changed that the generator does not produce (`--ref <head> --base <base>`).
Drift of `main` is reported by a job `plan-status-main` (strict mode, red run) and fixed by the next PR that runs
`node tools/plan-status/index.mjs --write`; no automatic push to `main`. See `tools/plan-status/README.md`.
