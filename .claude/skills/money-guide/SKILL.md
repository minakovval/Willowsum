---
name: money-guide
description: Apply the accepted money guide to Willowsum code and screens that count, store or show money. Use when a PR or a design touches sums, currencies, rates, rounding, spending and income totals, transfers, loans, duplicates, pending operations, balances, reconciliation or ledger entries.
---

# Money by the money guide

**Створено:** 2027-01-02

The rules live only in [money-guide.md](../../../docs/design/money-guide.md): open the sections you need, never the whole
file. How amounts are typed in code is in `AGENTS.md` «Hard rules»; the ledger's own design is
[ADR-0011](../../../docs/adr/0011-ledger-journal.md).

## Before you build

1. Say in one line what happens to the money: from where, to where, how much, in which currency, on which date.
2. Open the sections that fit: `sed -n '/^## 4\. /,/^## 5\. /p' docs/design/money-guide.md`.

| You touch | Sections |
| --- | --- |
| Storing or passing a sum, splitting it | 1 |
| A rate, a conversion, rounding | 2 |
| Totals of spending, income, savings | 3 |
| A transfer, its pair, its fee | 4 |
| A loan or a credit card | 5; 3.2 |
| Pending, duplicates, a repeated import | 6 |
| A balance, reconciliation, a correction | 7 |
| A sum on the screen | 8; the screen itself: [screen-guide](../screen-guide/SKILL.md) |
| A ledger entry or its daily check | 9, with the samples «звідки, куди» |

3. Turn every rule you touch into a test with real numbers: two currencies, a currency without cents (JPY), exactly half
   a cent, a refund, the same file twice.

## Before you hand it over

1. Go through the list: `sed -n '/^### Що перевірити, коли зміна/,/^### Що вирішив/p' docs/design/money-guide.md`.
2. Find the same sum on every other screen that shows it: one function counts it, not two.
3. Fix what fails. What you leave goes into the PR body: rule number, reason in one sentence.

## When they disagree

The requirement in force wins until it is changed. Do not choose yourself: name the rule and the requirement to the
lead, who asks the owner. The known discrepancies wait in the queue (#2766): do not fix them on the way.
