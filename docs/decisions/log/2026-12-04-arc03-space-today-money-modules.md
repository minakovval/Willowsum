# Рішення 2026-12-04: «сьогодні» простору в budget, accounts, cashflow і debt-payoff (ARC-03@PoC FR 7)

**Створено:** 2026-12-04 · **Оновлено:** 2026-12-04

Дрібні рішення виконавця PR «ARC-03@PoC: budget, accounts, cashflow and debt-payoff take «сьогодні» from
today(space)» (рядок 8 плану хвилі 4, #1014, гілка `claude/adoring-cray-feh4dh-w4r8-today`).

- Рішення ведучого (2026-12-04; власник не схвалював): `deps.today` чотирьох модулів стає
  `(householdId) => Promise<string>`, як у transactions, recurring і goals; функції бюджету, що раніше читали
  `deps.today()` самі (`inputRates`, `livePlanToday`), тепер отримують уже прочитане «сьогодні» аргументом, тож одна
  операція бере одну дату простору.
- Рішення ведучого (2026-12-04; власник не схвалював): «сьогодні» курсу НБУ для «Грошей разом» і сум «Боргів»
  (fx-rates `reporting.ts`, `date: null`) у цьому PR лишається київським, як і було; для простору не в Києві біля
  опівночі дата залишку (простору) і дата курсу (Києва) можуть розійтися на день. Це вже наявний follow-up у переліку
  `apps/api/test/arc03-space-today-guard.test.ts` («приблизно» за `today(space)`).
- Рішення ведучого (2026-12-04; власник не схвалював): e2e беруть дату модулів бюджету й боргів із `worldToday()`
  (пояс простору за замовчуванням, UTC); `budgetModuleToday()` вилучено, а
  `apps/web/src/space/e2e-world-today.test.ts` не дає повернути його в e2e. Модуль liabilities ще рахує київський
  день (окремий follow-up у тому самому переліку).
