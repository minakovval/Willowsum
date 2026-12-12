# Nightly evaluator run: who reacts

Read when the workflow «Evaluator scenarios» (`.github/workflows/evaluator.yml`) is red, or when you change it.

`pnpm evaluator` runs the evaluator agent's scenarios every night on `main` and on a PR that changes `docs/requirements/**`.
The scenario folder `evaluator/` is read and changed only by the evaluator agent (AGENTS.md «Evaluator»); this file and the
workflow are outside it.

- **On a PR** the run is informational: it is not a required check and does not block the merge. A red run on a
  requirements PR is a hint that a scenario the change makes stale will fail tonight; the author mentions it in the PR
  body, the lead plans the evaluator update with the PR.
- **Nightly red run** (the run page, «Summary» and the artifact `evaluator-results`): the lead sees it in the morning
  review of `main` (with `daily-main-check`; the same day), reads the failing scenario's name and message, never the scenario code, and
  decides once:
  1. the requirement changed and the scenario is out of date → the evaluator agent updates the scenario (PR that
     changes only `evaluator/`);
  2. the app does not do what the requirement says → a defect (`docs/process/defects-and-debt.md` §2), fixed by the
     author of the code; the scenario stays as it is;
  3. the run did not start (exit code 2: no scenarios, a bad port, the app or the database did not come up) → a
     workflow or environment problem: the lead fixes it like any red CI (`investigate-ci-failure`).
- A red run is not left for a second night: the lead names the owner of the next step in the day's report.
