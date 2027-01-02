---
name: incident-guide
description: Lead the work when something in live Mirasum broke, by the accepted incident guide and our runbooks. Use when the live app is down or wrong, data is lost or damaged, a stranger may have got access, a secret or personal data leaked, or when a PR changes backups, alerts, restore or these instructions.
---

# When something broke

**Створено:** 2027-01-02

The rules live only in [incident-guide.md](../../../docs/design/incident-guide.md), the commands only in `docs/ops/`.
Open the part you need, never the whole file.

**This skill gives no new rights.** You read nothing in production and change nothing there: the owner acts, you prepare
the exact step, say what it changes and whether it can be undone, and wait for their typed «так»
([agent-access.md](../../../docs/ops/agent-access.md)).

## Right now, in this order

1. Open «Порядок дій»: `sed -n '/^## Порядок дій/,/^## 1\. /p' docs/design/incident-guide.md`.
2. Tell the owner in two sentences what is known and the one step that stops the harm. Do not wait for the cause.
3. Before any restore or repair: the current state is copied, nothing is deleted.
4. Keep the record from the first minute, times in UTC: `sed -n '/^## Шаблон запису/,/^## Що ще/p' docs/ops/incidents.md`.
   Personal data or an open hole: the record stays with the owner, never in this public repository. Before you commit
   any record: `node tools/pr-rules/lib/passed-lines.mjs <file>`.

| What happened | Guide | Our instruction |
| --- | --- | --- |
| The app is down or wrong after a release | 1, 4 | [incidents.md](../../../docs/ops/incidents.md) «Порядок» |
| Data lost or damaged | 2, 4 | [restore-runbook.md](../../../docs/ops/restore-runbook.md) «Правила для всіх сценаріїв», «Який сценарій», «Підготовка», then only that scenario |
| The server or its keys are gone | 2, 4 | [recovery-kit.md](../../../docs/ops/recovery-kit.md), then [restore-runbook.md](../../../docs/ops/restore-runbook.md) A; C if a stranger may hold the keys |
| A stranger, a leaked secret or personal data | 2, 4 (4.3 first), 6 | restore-runbook.md C; [breach-procedure.md](../../../docs/privacy/breach-procedure.md): 72 hours run from the moment we know |
| A secret or personal data in a chat, PR or commit | 6 | [agent-access.md](../../../docs/ops/agent-access.md) «Як власник передає рядки», item 5: stop, quote nothing further |
| What to tell people | 5 | |
| It is over | 8 | [incident-log](../../../docs/ops/incident-log/README.md) |
| A PR on backups, alerts or restore | 7 | the runbook it changes |

## Before you say it is over

Go through `sed -n '/^## 9\. /,$p' docs/design/incident-guide.md`. Name what was not checked. Every lesson is an action
with a person and a date, not a wish.

## When they disagree

The requirement and the runbook in force win until they are changed. Name the difference to the lead, who asks the owner.
