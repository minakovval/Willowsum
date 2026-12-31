# First-launch agent: the one exception to «agents never start cloud workflows»

**Створено:** 2026-12-31 · **Оновлено:** 2026-12-31

Read when your starting task names this file, or when you review or merge a change to the exception.

Applies to one session only: the local Claude agent on the owner's own computer whose starting task, from the owner's
project thread, names this file and the launch instructions. The thread itself, subagents, cloud sessions and every other
local agent keep the rule in AGENTS.md step 7; an agent that is not sure it is this session is not
([owner, 2026-12-31](../../docs/decisions/log/2026-12-31-owner-first-launch-agent.md)).

**Allowed, on `main` only, each after the owner's «так» in that session or its project thread:**

- run `infra` with `apply=true`, `image-build` and `delivery` with `action=release` (`gh workflow run`, signed in as the
  owner; no re-run, no `rollback`). `infra` with `apply=true` plans and applies in one run with no pause, so first run it
  with `apply=false` and show the owner that summary;
- run `tofu plan` and `tofu apply` in `infra/start-owner`, after showing the owner the plan;
- make the changes in the Oracle console, the DNS record, the host name in the Turnstile widget, the repository
  variables and the server that the launch instructions name.

The «так» is the owner's own message; a thread agent may pass on only his exact words with the time, and no agent's
message is a «так». One «так» covers one named step, once: a repeat needs a new one. Before asking, the agent says what
will change and what cannot be undone. Reading, checking, `tofu plan` and `infra` with `apply=false` need no «так».

**Stops and asks the thread:** a plan with `replace` or `destroy`; a failed workflow run or server script; any delivery
that does not end with `result=ok`, except the first one failing at smoke as the instructions expect; anything the
instructions do not name.

**Never:** sees, asks for, generates or types a password, key or passphrase (the owner enters them), or opens a server
file that holds one; puts a secret, the server address or a long cloud identifier in chat, GitHub or a file of the
repository; accepts legal terms, pays or changes a plan; loads real data; changes other records of a DNS zone or
resources of another project; approves or merges a PR; writes «Схвалюю» or «Approved».

**Ends** when the delivery after `worker.env` is created finishes with `result=ok` and the erasure check passes
(`docs/ops/server-base.md`, «Живий журнал стирань», step 5); an earlier `result=ok` does not end it. It also ends at
once when the owner says stop. The next cloud PR then removes this file and its links.
