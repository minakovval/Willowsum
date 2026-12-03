# Рішення 2026-12-03: «сьогодні» простору в transactions, recurring і goals (ARC-03@PoC FR 7)

**Створено:** 2026-12-03 · **Оновлено:** 2026-12-03

Дрібні рішення виконавця PR «ARC-03: transactions, recurring and goals take «сьогодні» from today(space)» (рядок 178
плану хвилі 2, гілка `claude/adoring-cray-feh4dh-space-today`).

- Рішення ведучого (2026-12-03; власник не схвалював): обв'язка без бази household (лише тести модулів) отримує
  `defaultZoneTodays` модуля household — «сьогодні» в поясі простору за замовчуванням (`SPACE_DEFAULT_TIME_ZONE`,
  UTC), а не київську дату; `src/main.ts` завжди передає один `createSpaceTodays` усім трьом модулям, і тест
  `apps/api/test/arc03-space-today-guard.test.ts` це перевіряє.
- Рішення ведучого (2026-12-03; власник не схвалював): перевірка критерію «Модуль, що обчислює «сьогодні» сам» — тест
  за кодом модулів (як наявні перевірки `sec607`, `imp06`), а не правило eslint; модулі, які ще не перейшли на
  `today(space)` (accounts, budget, cashflow, debt-payoff, liabilities, import-recipes, fx-rates `reporting.ts`),
  перелічені в тесті й лише вибувають із переліку; дата джерела курсів НБУ (fx-rates `refresh.ts`, `rates.ts`,
  VAL-05) лишається київською за планом рядка 178.
- Рішення ведучого (2026-12-03; власник не схвалював): вебклієнт (`kyivToday` у `apps/web/src/recurring/data.ts` і
  на екранах, що його беруть) у цьому PR не змінюється — пояс простору API вже дає в налаштуваннях простору, перехід є
  окремим наступним кроком.
