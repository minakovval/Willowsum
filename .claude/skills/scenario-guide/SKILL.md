---
name: scenario-guide
description: Apply the accepted scenario guide to a Willowsum path of several steps (sign-up, import, adding an account, inviting, notifications). Use when a PR or a design adds a step, changes the order of steps, adds a question to the user, or changes how a path starts, breaks off or ends.
---

# Path by the scenario guide

**Створено:** 2027-01-01

The rules live only in [scenario-guide.md](../../../docs/design/scenario-guide.md): open the sections you need, never the
whole file. To rethink a whole flow with the owner use `flow-redesign`; this skill is its yardstick.

## Before you build or draw

1. Describe the path with the guide's template:
   `sed -n '/^## Шаблон опису/,/^## Списки/p' docs/design/scenario-guide.md`. A small change: only the rows it touches.
2. Open the sections that fit: `sed -n '/^## 3\. /,/^## /p' docs/design/scenario-guide.md`.

| You change | Sections |
| --- | --- |
| First visit, sign-up, empty start | 2 |
| Number or order of steps, a new question | 3 |
| What the program guesses or does itself | 4 |
| Leaving and coming back, «Назад», long work | 5 |
| What happens when a step fails | 6 |
| Summary, last step, next step | 7 |
| A path people repeat | 8 |
| Letter or notification | 9 |
| Consent, price, money, leaving | 10 |
| Invitation, shared data | 11 |
| How to check the path on people | 12 |

3. Read «Що вирішено окремо» at the top: four places where the owner chose the
   guide's way; each holds only once its requirement is changed.

## Before you hand it over

1. Open «Найперше: 12 питань» and the lists that fit: `sed -n '/^## Списки перевірки/,/^## Джерела/p' docs/design/scenario-guide.md`.
2. Walk the path from an empty account to the end, then once with a failure and once with a break in the middle.
3. Fix what fails. What you leave goes into the PR body: rule number, reason in one sentence.

## When they disagree

The requirement in force wins until it is changed. Do not choose yourself: name the rule and the requirement to the
lead, who asks the owner. Each single screen of the path: [screen-guide](../screen-guide/SKILL.md).
