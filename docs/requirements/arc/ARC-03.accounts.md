# ARC-03@accounts · Дані та ізоляція просторів
> Згенеровано з [ARC-03.md](ARC-03.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** accounts · **Пріоритет:** M

**Зв'язки**
- Розширює: ARC-03@poc
- Залежить від: —
- Дизайн: —
- Спільні правила: П-1, П-5, П-9, П-10, П-24, П-27
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/test/isolation.it.test.ts, apps/api/test/schema.it.test.ts, apps/api/test/bypass.it.test.ts, apps/api/test/guard.it.test.ts, apps/api/test/guard-coverage.it.test.ts, apps/api/test/guard-gates.it.test.ts, apps/api/test/bootstrap.it.test.ts, apps/api/test/compat.it.test.ts, apps/api/test/tmp-dir.test.ts, apps/api/scripts/lib/migration-compat.test.ts, apps/api/src/platform/db/module-db.it.test.ts, apps/api/src/modules/audit/audit.it.test.ts, apps/api/src/modules/audit/domain/entry.test.ts, tools/synthetic/src/synthetic.test.ts, tools/synthetic/src/family.test.ts, apps/api/test/sec599-import-batch-lifecycle.it.test.ts, apps/api/test/arc03-space-today.it.test.ts, apps/api/test/arc03-space-today-money.it.test.ts, apps/api/test/arc03-space-today-guard.test.ts, apps/web/src/space/arc03-web-today.test.tsx, apps/web/src/space/arc03-web-today-guard.test.ts, apps/api/src/modules/transfer-matching/application/arc03-one-sided-today.test.ts, apps/api/src/platform/space-today.test.ts, apps/api/src/modules/fx-rates/application/arc03-reporting-today.test.ts, apps/api/src/modules/accounts/application/arc03-hand-off-today.test.ts, apps/api/src/modules/budget/adapters/arc03-category-limits-today.test.ts, apps/api/src/modules/budget/adapters/obligations.test.ts, apps/api/test/fin12-terms.it.test.ts, apps/api/src/modules/household/domain/spaces.test.ts, apps/api/src/modules/fx-rates/application/sec1341-reporting-today.test.ts, apps/api/src/modules/accounts/sec1341-statements-today.test.ts, apps/api/src/modules/accounts/sec1341-worker-today.test.ts, apps/api/test/arc03-full-size.it.test.ts, tools/synthetic/src/profiles.test.ts

1. Система запису — PostgreSQL 17. Суми — NUMERIC(38,18) із кодом валюти; час — UTC.
2. Кожна таблиця з даними клієнтів має ідентифікатор простору. Ізоляція забезпечується двічі: фільтром у коді та політиками безпеки на рівні рядків у базі даних, які діють для ролі застосунку.
3. Кожен простір має поле «регіон даних» (зараз лише «eu») і власний ключ шифрування. Додати інший регіон можна окремим розгортанням із довідником «логін → регіон», без змін моделі.
4. Міграції схеми версіоновані в репозиторії і виконуються за схемою «розширити → перенести → звузити»: нова схема сумісна з попередньою версією коду; видалення колонок і таблиць — не раніше наступного релізу.
5. Журнал аудиту — лише дописування: роль застосунку не має прав на UPDATE і DELETE цих таблиць.
6. Синтетичний набір даних із 10 000 активів і 100 000 транзакцій на простір генерується скриптом для тестів і тимчасового середовища форми production.
7. Кожен простір має поле «часовий пояс» — назву IANA (наприклад, `Europe/Madrid`), її задають під час створення простору і змінюють у налаштуваннях простору. Календарну дату «сьогодні» для простору повертає одна функція платформи `today(space)`: поточний момент UTC, переведений у пояс простору (П-27; рішення власника 2026-11-16). Модулі не обчислюють «сьогодні» самі — ні з годинника сервера, ні як дату UTC, ні у фіксованому поясі — а беруть його з `today(space)`; тести підставляють годинник у цю функцію. Дати без часу зберігаються як дати і не перераховуються за поясом.

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Запит, що повертає дані іншого простору | 0, навіть якщо фільтр у коді забуто | Автоматичний тест для кожної таблиці з даними клієнтів |
| Таблиця з даними клієнтів без політики рядків | 0 | Перевірка схеми у CI |
| Міграція, несумісна з попередньою версією коду | 0 | Тест «старий код + нова схема» у CI |
| Модуль, що обчислює «сьогодні» сам, а не через `today(space)` | 0 | Автоматичний тест або перевірка CI за кодом модулів |

**Права доступу**
не стосується — архітектурна вимога до зберігання даних без власного екрана і без дій користувача; ізоляцію просторів задають пункти вище, а права користувачів — вимоги модулів.
