# IMP-01@engine · Завантаження файлів, партії та оригінали у сховищі
> Згенеровано з [IMP-01.md](IMP-01.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** engine · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-01@main-flows
- Залежить від: ENG-02@engine, ENG-06@engine, ENG-07@engine, ENG-13@engine
- Дизайн: Files
- Спільні правила: П-8, П-10, П-21, П-24
- Сценарії: UC-IMP-01, UC-IMP-02, UC-IMP-10
- Модуль: import-sessions, file-parsers, transactions
- Перевіряється: apps/api/src/modules/file-parsers/application/imp01-short-utf8.test.ts, apps/api/src/modules/file-storage/adapters/inspection/inspect.test.ts, apps/api/src/modules/file-storage/adapters/isolation/run.test.ts, apps/api/src/modules/file-storage/application/upload-budget.test.ts, apps/api/src/modules/import-sessions/domain/imp01-batch-states.test.ts, apps/api/test/imp01-import-batches.it.test.ts, apps/api/test/imp01-import-batch-lifecycle.it.test.ts, apps/api/test/sec599-import-batch-lifecycle.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-parse-step.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-apply.test.ts, apps/api/test/imp01-apply.it.test.ts, apps/api/test/sec647-apply.it.test.ts, apps/api/src/modules/import-sessions/application/sec647-apply.test.ts, apps/api/test/imp01-apply-b.it.test.ts, apps/api/test/sec655-apply-b.it.test.ts, apps/api/test/imp04-rollback.it.test.ts, apps/api/src/modules/file-parsers/application/imp01-bank-status.test.ts, apps/api/src/modules/import-sessions/application/imp01-bank-status.test.ts, apps/api/src/modules/file-parsers/application/imp01-excel-table.test.ts, apps/api/src/modules/import-sessions/application/imp01-no-plan-limits.test.ts, apps/api/src/modules/categorization/domain/bud01-dictionary.test.ts, apps/api/test/bud01-import-categories.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-history-record.test.ts, apps/web/src/importHistory/imp01-history.test.tsx, apps/web/e2e/imp01-history.spec.ts, apps/api/src/modules/file-storage/adapters/isolation/inspect-concurrency.test.ts, apps/api/src/modules/file-storage/adapters/isolation/sec917-inspect-turns.test.ts, apps/api/src/modules/file-parsers/application/imp01-shared-strings-cap.test.ts, apps/api/src/modules/file-parsers/application/imp01-revolut-states.test.ts, apps/api/src/modules/import-sessions/application/imp01-revolut-template.test.ts, apps/api/src/modules/import-sessions/application/sec1143-revolut-pending.test.ts, apps/api/test/imp04-apply-c.it.test.ts, apps/web/src/import/imp08c-result.test.tsx, apps/api/src/modules/import-sessions/domain/imp01-draft-policy.test.ts, apps/api/test/imp01-draft.it.test.ts, apps/web/src/import/imp08a-files.test.tsx, apps/web/src/import/g13-draft.test.tsx, apps/web/e2e/acc-main-flows-06-unfinished-import.spec.ts, apps/api/test/imp01-main-flows-record.it.test.ts, apps/web/src/importHistory/mf11-history.test.tsx, apps/web/src/import/imp01-draft-cancel.test.tsx, apps/web/e2e/imp01-draft-cancel.spec.ts, apps/api/test/imp01-remove-file.it.test.ts, apps/web/src/import/imp01-remove-file.test.tsx, apps/web/src/import/imp01-one-file-retry.test.tsx, apps/api/test/imp01-one-file-retry.it.test.ts, apps/api/src/modules/file-parsers/application/imp01-repeated-header.test.ts, apps/api/src/modules/file-parsers/application/imp01-rows-above-header.test.ts, apps/web/src/import/imp01-files-step.test.tsx, apps/api/src/modules/file-parsers/domain/engine/excel/not-statement.test.ts, apps/api/src/modules/file-parsers/domain/engine/excel/kind.test.ts, apps/api/test/imp01-pending-balance.it.test.ts, apps/api/test/imp01-pending-figures.it.test.ts, apps/api/test/imp01-pending-spending.it.test.ts, apps/api/src/modules/duplicate-matching/domain/imp01-revert-pending.test.ts

**Мета.** Як користувач без підключеного банку, я хочу масово завантажувати виписки й експорти транзакцій з банків та інших сервісів у будь-якому поширеному форматі, щоб отримати свої транзакції в продукті без ручного введення, а оригінали файлів зберігалися як докази.

**Функціональні вимоги**
1. До партії можна завантажити один або багато файлів за раз. Підтримувані формати — CSV, TSV і XLSX. Файл старого Excel (.xls, Excel 97–2003) відхиляється до розбору з порадою зберегти його як XLSX. Формат визначається за вмістом, а не за розширенням. Система визначає й тип даних файлу: виписка банку або таблиця користувача з розбором. Тип показано на картці файлу як факт; питання про нього з'являється лише тоді, коли від відповіді залежить результат: колонка категорій у виписці — «ваш розбір чи категорії банку».
2. Повідомлення про відхилення називає причину словами й те, що робити далі: «Старий формат Excel (.xls). Збережіть файл як XLSX і завантажте знову», «Файл є вебсторінкою, а не таблицею», «Виписка інвестиційного рахунку без грошових сум», «Графік платежів позики, операцій немає», «Кодування файлу не підтримується», «У файлі немає транзакцій».
3. Рядки, які не пройшли рахунком, отримують позначки «В обробці» (ще не пройшли) або «Невдала» (не пройдуть). Стан береться лише з колонки стану файлу. Значення стану, якого файл не доводить, є полем картки підтвердження «Ці гроші пройшли рахунком?»; відомі слова й шаблон бібліотеки лише ставлять варіант першим, для Revolut це «В обробці» для PENDING і «Невдала» для REVERTED, DECLINED і FAILED. Рядок «в обробці» створює транзакцію з позначкою; позначка не блокує застосування і не робить рядок «потребує перегляду». Така транзакція входить у підсумки доходів і витрат, але не входить у залишок рахунку, доки не надійде виконаний рядок. Рядок «невдала» не створює транзакції: його показано в перегляді з позначкою і причиною, а в підсумку імпорту він рахується окремо, не в «Створено». Виконаний рядок тієї самої операції в наступній виписці замінює транзакцію «в обробці» (сума й дата банку, текст, нотатка, теги й категорія людини зберігаються) і входить у залишок; строк і допуск суми для заміни — за вимогою до дублікатів, а для транзакції без дати строк рахується від дня, коли застосовано її імпорт; той самий рядок «в обробці» вдруге — дублікат; рядок «невдала» тієї самої операції скасовує її. Операції, застосовані до релізу engine, лишаються такими, як записані. Рішення власника (2026-12-24): операція «в обробці» не входить у залишок рахунку.

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.


**Ліміти плану**

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** файл .xls (Excel 97–2003) **When** його завантажено **Then** файл відхилено до розбору з порадою зберегти його як XLSX, решта файлів партії розбирається. (FR 1)
2. **Given** виписка брокера лише з кількістю паперів, без жодної грошової суми **When** її розібрано **Then** файл відхилено з причиною «Виписка інвестиційного рахунку без грошових сум», транзакцій не створено. (FR 2)
3. **Given** залишок рахунку 100,00 EUR і рядок «в обробці» −20,00 EUR, стан якого підтвердила людина **When** партію застосовано **Then** транзакція має позначку «В обробці», залишок рахунку — 100,00 EUR, витрати місяця більші на 20,00 EUR. (FR 3)
4. **Given** застосована транзакція «в обробці» −20,00 EUR **When** застосовано наступну виписку з виконаним рядком тієї самої операції −20,20 EUR **Then** транзакція одна, її сума −20,20 EUR, позначки немає, залишок рахунку менший на 20,20 EUR. (FR 3)
5. **Given** застосована транзакція «в обробці» −20,00 EUR **When** у наступній виписці та сама операція має стан «невдала» **Then** транзакцію скасовано, залишок рахунку не змінився, витрати місяця менші на 20,00 EUR. (FR 3)

**Граничні випадки**
