# Пропозиції 2026-12-11: перший імпорт даних

**Створено:** 2026-12-11 · **Оновлено:** 2026-12-11 (знімок канви після рішень у коментарях)

Знімок канви «Willowsum · Перший імпорт: ідеальний флоу»
(https://claude.ai/artifact/99wHuWbbwkTexJMy8zkKiN, версія `1797008828-5f64`). Нотатки, гіпотези й висновки рецензентів —
[first-import-ideal-flow.md](../../../docs/design/first-import-ideal-flow.md). Окремі рішення власник ухвалив у коментарях 11 груд. 2026 р. (дошка `RuleGaps`, `requirements-draft.md`); флоу загалом ще не погоджено.

- `Main.dc.html` — огляд: кроки флоу, що змінилось після рецензій, відкриті питання.
- `Entry`, `Files`, `Accounts`, `Review`, `Result` — перший імпорт, кроки 0–5; крок 3 — `CategoriesScaleZh`.
- `Categories` — «Архів · замінено на «3а · Категорії…»» (рядки груп відхилено, ПВ-22).
- `CategoriesScaleZh`, `CategoriesPicker`, `ReviewDupes5` — деталі кроків «Категорії» і «Перевірка».
- `ResultA`, `ResultC2` — «Готово» з відкритою плиткою і банер на «Транзакціях», якщо розбір не закінчено.
- `RulesStep1`, `RulesStep2`, `RulesEdit`, `ContextualTable2` — правила з історії після імпорту, зміна умови і
  правило в момент спрацювання.
- `BankMergeDupes`, `ReImport`, `Unfinished`, `UnfinishedUndo` — злиття з першою випискою банку, повторний імпорт
  оновленої таблиці, незавершений імпорт і відкат.
- `RuleGaps` — прогалини в правилах CMP/SCR і рішення власника за кожною.
- [requirements-draft.md](requirements-draft.md) — тексти вимог за рішеннями з канви, для внесення через
  `change-requirement`.
- `canvas.json` — розміщення дощок; `ds/willowsum/tokens.json` — токени дизайн-системи, з якими канву збирали.

Файли типу артефакту (`artifact-type/`, `support.js`) не копіювали. Усі дані на дошках вигадані.
