# First-launch agent: the one exception to «agents never start cloud workflows»

**Створено:** 2026-12-31 · **Оновлено:** 2026-12-31

Applies to one session only: the local Claude agent that the owner's project thread starts on the owner's own computer
for the first cloud launch. Every other agent, in the cloud or local, keeps the rule in AGENTS.md step 7
([owner, 2026-12-31](../../docs/decisions/log/2026-12-31-owner-first-launch-agent.md)).

**Allowed, on `main` only, each after the owner's «так» in that session or its project thread:**

- run `infra` with `apply`, `image-build` and `delivery` (`gh workflow run`, signed in as the owner);
- run `tofu plan` and `tofu apply` in `infra/start-owner`, after showing the owner the plan;
- make the changes in the Oracle console, the DNS record, the repository variables and the server that the launch
  instructions name.

One «так» covers one named step. Before asking, the agent says what will change and what cannot be undone. Reading,
checking and `tofu plan` need no «так».

**Stops and asks the thread:** a plan with `replace` or `destroy`; a failed server script; a second delivery that does
not end with `result=ok`; anything the instructions do not name.

**Never:** sees, asks for or types a password, key or passphrase (the owner enters them); puts a secret, the server
address or a long cloud identifier in chat, GitHub or a file of the repository; accepts legal terms, pays or changes a
plan; loads real data; changes other records of a DNS zone or resources of another project; approves or merges a PR;
writes «Схвалюю» or «Approved».

**Ends** with the first delivery that finishes with `result=ok` and the erasure check after it. The next cloud PR then
removes this file and its links.
