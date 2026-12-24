# Token economy

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-23

Read when you choose a model for an agent.

| Role | Sonnet | Opus |
| --- | --- | --- |
| Lead of the thread | — | always |
| Author | default | money, encryption, schema; the cause of a flaky test |
| Fix | always; Opus only when it must deviate from the reviewers' patches | — |
| `review-pr` | documents, tests | code, tools, workflows, a rule about security |
| `security-review` | only `sensitive:pipeline` | everything else; Opus unavailable → the PR waits |
| Confirmation | default | the security part when code of a `sensitive` PR changed |

- **From 85 % of the weekly limit** only product PRs start; from 95 % nothing new starts.
- **Owner's local sessions**: Sonnet, a new session per topic.
- A Sonnet reviewer says in its report that no test assertion was removed or weakened.
- Full suites run on CI; locally only the tests of the changed code. Never resume a reviewer; resume an author only below
  about 100 000 tokens of context.
