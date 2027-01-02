---
name: screen-guide
description: Apply the accepted UX/UI guide to one Willowsum screen before and after building it. Use when a PR adds or changes a screen, dialog, form, table, chart, widget, wizard step or an error, empty or loading state.
---

# Screen by the UX/UI guide

**Створено:** 2027-01-01

The rules live only in [ux-guide.md](../../../docs/design/ux-guide.md) (about 2000 lines: never read it whole). This
skill says which part to open. Look and sizes come from the design system, steps from `screen-from-canvas`.

## Before you build

1. Open the sections that fit, one at a time: `sed -n '/^## 6\. /,/^## /p' docs/design/ux-guide.md`.

| You build | Sections |
| --- | --- |
| Table or list | 1, 5 |
| Card, widget, «Головна» | 2, 3, 5 |
| Chart | 4, 5 |
| Form, settings | 6, 20 |
| Delete, cancel, bulk change | 7 |
| Import step | 8 |
| New page, menu, tabs | 11 |
| Period or date | 19 |
| Sign of a sum, hidden sums | 18 |
| Shared data, AI assistant, landing | 20, 21, 16 |
| Animation; phone width | 14, 15 |
| Any new screen | 12 (states), 10 (texts), 13 (accessibility), 17 (two languages); 9 when no row fits |

2. In the plan, write the numbers of the rules that decide something on this screen.

## Before you hand it over

1. Open «Найперше: 12 питань» and the lists for your kind of screen:
   `sed -n '/^## Списки перевірки/,/^## Джерела/p' docs/design/ux-guide.md`.
2. Go through them on the finished screen, not on the code: with data, empty, loading, with an error, with long texts.
3. Fix what fails. What you leave goes into the PR body: rule number, reason in one sentence.

## When they disagree

A requirement wins over the guide. Do not choose yourself: name the rule and the requirement to the lead, who asks the
owner. A several-step path, not one screen: [scenario-guide](../scenario-guide/SKILL.md).
