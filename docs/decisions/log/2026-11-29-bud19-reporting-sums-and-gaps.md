# BUD-19@PoC: sums in the reporting currency; coverage of FR 12 and EC4

**Рішення ведучого (2026-11-29; власник не схвалював).**

- `GET /v1/debts` returns `inReporting` (not `totals`: the lint rule NFR-06 reads a `total` key as an amount): «Загальний борг» and «Платежі на місяць» converted by `fx-rates` at today's rate; `null` when no amount has a rate, `unavailableCount` for debts left out («Курс недоступний»). Each debt stays calculated in its own currency (FR 9, EC4).
- A payment of a card counts as its «Гасити щомісяця» amount; a loan as its regular payment; a debt with no payment adds nothing to the payments.
- FR 12 (the split of a loan payment) is built in `cashflow` (BUD-08@PoC FR 7); BUD-19 only gets tests that name it.
- Open for the owner: how a rate is marked «змінна» (no such attribute on a liability exists), so FR 9's note and EC3 are not built.
