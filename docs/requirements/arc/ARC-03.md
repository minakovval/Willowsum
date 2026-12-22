# ARC-03 · Дані та ізоляція просторів

**Реліз:** poc; accounts (синтетичний набір із 10 000 активів і 100 000 транзакцій на простір) · **Пріоритет:** M

**Зв'язки**
- Зрізи: ARC-03@poc, ARC-03@accounts
- Модуль: —

**Релізні зрізи.** Кожен зріз повний для свого релізу: функціональні вимоги, правила, права, стани і критерії приймання, що діють у ньому, без посилань на інші зрізи. Зріз діє до релізу наступного зрізу.

| Реліз | Зріз | Що змінюється порівняно з попереднім зрізом |
| --- | --- | --- |
| poc | [ARC-03.poc.md](ARC-03.poc.md) | PostgreSQL 17, ідентифікатор простору і політики рядків, регіон і ключ простору, міграції «розширити → перенести → звузити», аудит лише на дописування, синтетичний набір |
| accounts | [ARC-03.accounts.md](ARC-03.accounts.md) | Синтетичний набір із 10 000 активів і 100 000 транзакцій на простір для тестів і тимчасового середовища форми production |

## Джерело зрізів

[лише poc] **Реліз:** poc · **Пріоритет:** M
[accounts] **Реліз:** accounts · **Пріоритет:** M

**Зв'язки**
- [лише poc] Розширює: —
- [accounts] Розширює: ARC-03@poc
- Залежить від: —
- Дизайн: —
- Спільні правила: П-1, П-5, П-9, П-10, П-24, П-27
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/test/isolation.it.test.ts, apps/api/test/schema.it.test.ts, apps/api/test/bypass.it.test.ts, apps/api/test/guard.it.test.ts, apps/api/test/guard-coverage.it.test.ts, apps/api/test/guard-gates.it.test.ts, apps/api/test/bootstrap.it.test.ts, apps/api/test/compat.it.test.ts, apps/api/test/tmp-dir.test.ts, apps/api/scripts/lib/migration-compat.test.ts, apps/api/src/platform/db/module-db.it.test.ts, apps/api/src/modules/audit/audit.it.test.ts, apps/api/src/modules/audit/domain/entry.test.ts, tools/synthetic/src/synthetic.test.ts, tools/synthetic/src/family.test.ts, apps/api/test/sec599-import-batch-lifecycle.it.test.ts, apps/api/test/arc03-space-today.it.test.ts, apps/api/test/arc03-space-today-money.it.test.ts, apps/api/test/arc03-space-today-guard.test.ts, apps/web/src/space/arc03-web-today.test.tsx, apps/web/src/space/arc03-web-today-guard.test.ts, apps/api/src/modules/transfer-matching/application/arc03-one-sided-today.test.ts, apps/api/src/platform/space-today.test.ts, apps/api/src/modules/fx-rates/application/arc03-reporting-today.test.ts, apps/api/src/modules/accounts/application/arc03-hand-off-today.test.ts, apps/api/src/modules/budget/adapters/arc03-category-limits-today.test.ts, apps/api/src/modules/budget/adapters/obligations.test.ts, apps/api/test/fin12-terms.it.test.ts, apps/api/src/modules/household/domain/spaces.test.ts, apps/api/src/modules/fx-rates/application/sec1341-reporting-today.test.ts, apps/api/src/modules/accounts/sec1341-statements-today.test.ts, apps/api/src/modules/accounts/sec1341-worker-today.test.ts, apps/api/test/arc03-full-size.it.test.ts, tools/synthetic/src/profiles.test.ts

#. [poc] Система запису — PostgreSQL 17. Суми — NUMERIC(38,18) із кодом валюти; час — UTC.
#. [poc] Кожна таблиця з даними клієнтів має ідентифікатор простору. Ізоляція забезпечується двічі: фільтром у коді та політиками безпеки на рівні рядків у базі даних, які діють для ролі застосунку.
#. [poc] Кожен простір має поле «регіон даних» (зараз лише «eu») і власний ключ шифрування. Додати інший регіон можна окремим розгортанням із довідником «логін → регіон», без змін моделі.
#. [poc] Міграції схеми версіоновані в репозиторії і виконуються за схемою «розширити → перенести → звузити»: нова схема сумісна з попередньою версією коду; видалення колонок і таблиць — не раніше наступного релізу.
#. [poc] Журнал аудиту — лише дописування: роль застосунку не має прав на UPDATE і DELETE цих таблиць.
#. [лише poc] Синтетичний набір даних у масштабі родини генерується скриптом для тестів: 4 банки, 2–3 роки транзакцій, кредит, перекази між власними рахунками і кілька валют. Генератора активів у цьому релізі немає.
#. [accounts] Синтетичний набір даних із 10 000 активів і 100 000 транзакцій на простір генерується скриптом для тестів і тимчасового середовища форми production.
#. [poc] Кожен простір має поле «часовий пояс» — назву IANA (наприклад, `Europe/Madrid`), її задають під час створення простору і змінюють у налаштуваннях простору. Календарну дату «сьогодні» для простору повертає одна функція платформи `today(space)`: поточний момент UTC, переведений у пояс простору (П-27; рішення власника 2026-11-16). Модулі не обчислюють «сьогодні» самі — ні з годинника сервера, ні як дату UTC, ні у фіксованому поясі — а беруть його з `today(space)`; тести підставляють годинник у цю функцію. Дати без часу зберігаються як дати і не перераховуються за поясом.

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Запит, що повертає дані іншого простору | 0, навіть якщо фільтр у коді забуто | Автоматичний тест для кожної таблиці з даними клієнтів |
| Таблиця з даними клієнтів без політики рядків | 0 | Перевірка схеми у CI |
| Міграція, несумісна з попередньою версією коду | 0 | Тест «старий код + нова схема» у CI |
| Модуль, що обчислює «сьогодні» сам, а не через `today(space)` | 0 | Автоматичний тест або перевірка CI за кодом модулів |
[лише accounts]
[лише accounts] **Права доступу**
[лише accounts] не стосується — архітектурна вимога до зберігання даних без власного екрана і без дій користувача; ізоляцію просторів задають пункти вище, а права користувачів — вимоги модулів.
