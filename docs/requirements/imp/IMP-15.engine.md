# IMP-15@engine · Кілька рахунків в одному файлі
> Згенеровано з [IMP-15.md](IMP-15.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** engine · **Пріоритет:** S

**Зв'язки**
- Розширює: IMP-15@main-flows
- Залежить від: IMP-05@engine, IMP-08@engine, ENG-05@engine, ENG-06@engine
- Дизайн: Accounts
- Спільні правила: П-24
- Сценарії: UC-IMP-06, UC-IMP-30
- Модуль: import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/domain/imp15-multi-account.test.ts, apps/api/src/modules/file-parsers/application/imp15-workbook-accounts.test.ts, apps/api/src/modules/file-parsers/application/imp15-file-accounts.test.ts, apps/api/src/modules/import-sessions/application/imp15-file-accounts.test.ts, apps/api/test/imp15-file-accounts.it.test.ts, apps/api/src/modules/import-sessions/application/imp15-wide-confirm.test.ts, apps/api/test/imp15-file-accounts-apply.it.test.ts, apps/api/src/modules/import-sessions/application/imp15-account-balances.test.ts, apps/api/test/imp15-batch-apply.it.test.ts, `apps/api/test/imp08-created-accounts.it.test.ts`, `apps/api/src/modules/import-sessions/application/imp08-created-accounts.test.ts`, apps/api/src/modules/file-parsers/application/imp15-sheets-per-account.test.ts, apps/web/e2e/acc-main-flows-02-one-file-all-accounts.spec.ts, apps/api/src/modules/import-sessions/adapters/imp15-account-ceiling.test.ts, apps/api/src/modules/file-parsers/application/sec1611-block-head.test.ts, apps/api/src/modules/import-sessions/application/imp15-iban-tail.test.ts, apps/api/test/imp15-pinned-iban-tail.it.test.ts, apps/web/src/import/imp08b-review.test.tsx, apps/web/src/import/imp15-accounts-step.test.tsx, apps/api/src/modules/file-parsers/application/imp15-single-table-sheet.test.ts, `apps/api/src/modules/import-sessions/application/imp08-skipped-file.test.ts`, `apps/api/test/imp08-skipped-file.it.test.ts`, `apps/api/src/modules/import-sessions/application/eng05-file-accounts.test.ts`, apps/web/src/import/engine/accounts.test.tsx

**Мета.** Як користувач, я хочу імпортувати виписку, що містить кілька рахунків або карток, щоб не ділити її вручну.

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Функціональні вимоги**
1. Система повинна визначати рахунки всередині файлу таблиці чотирма способами: колонка рахунку в рядку (значення колонки — рахунок, а значення, що відрізняються лише регістром і пробілами, — той самий рахунок); аркуш на рахунок; блок на рахунок з ідентифікатором у шапці блоку; широкий формат — рахунки як колонки (кожна колонка суми — окремий рахунок, назва колонки — назва рахунку). Назви колонок, аркушів і блоків лише впорядковують варіанти. Поділ на рахунки доводять різні ідентифікатори рахунків у файлі або залишки, що сходяться для кожного рахунку окремо. Якщо доказу немає, крок «Рахунки» показує знайдений перелік рахунків і потребує підтвердження людини перед кроком «Перевірка». Роль колонки можна змінити в редакторі правил.
2. Аркуші з однаковими колонками читаються як одна таблиця одного рахунку лише тоді, коли кінцевий залишок одного аркуша дорівнює початковому залишку наступного або на аркушах той самий номер рахунку, і жоден аркуш не має іншої валюти. Назви аркушів (роки, місяці) лише впорядковують варіанти; якщо доказу немає, варіант обирає людина. Аркуш без операцій (зведення, порожній) пропускається. Пропущений аркуш не створює рядка на кроці «Рахунки», а картка файлу називає аркуш і причину: «читається як продовження таблиці» чи «без транзакцій».

**Критерії приймання**
1. **Given** XLSX з аркушами «2023», «2024», «2025» з однаковими колонками, де кінцевий залишок кожного дорівнює початковому залишку наступного, і аркушем «Зведення» без транзакцій **When** файл розібрано **Then** на кроці «Рахунки» немає рядків за аркушами, а картка файлу пояснює, що три аркуші прочитано як одну таблицю, а «Зведення» пропущено. (FR 2)
2. **Given** XLSX з аркушами «2023» і «2024» з однаковими колонками, без залишків і номерів рахунків **When** файл розібрано **Then** система не об'єднує аркуші сама: людина обирає, один це рахунок чи два, а до відповіді перехід до «Перевірки» недоступний. (FR 2)
3. **Given** таблиця з колонкою «Картка» з двома значеннями, без номерів рахунків і залишків **When** файл розібрано **Then** крок «Рахунки» показує обидва рахунки й чекає на підтвердження переліку; доки його немає, жоден рахунок не створено. (FR 1)
