# ARC-04@accounts · Фонові задачі та події
> Згенеровано з [ARC-04.md](ARC-04.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** accounts · **Пріоритет:** M

**Зв'язки**
- Розширює: ARC-04@poc
- Залежить від: ARC-03@accounts
- Дизайн: —
- Спільні правила: П-24, ARC-01
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/src/platform/queue/queue.test.ts, apps/api/test/arc04-queue.it.test.ts, apps/api/test/arc02-roles.it.test.ts, apps/api/test/sec174-queue.it.test.ts, apps/api/test/arc04-accounts-hand-off.it.test.ts, apps/api/test/arc04-transactions-hand-off.it.test.ts, apps/api/test/arc04-accounts-manage-hand-off.it.test.ts, apps/api/test/arc04-liabilities-hand-off.it.test.ts, apps/api/test/sec266-liabilities-hand-off.it.test.ts, apps/api/test/arc04-liabilities-erasure-race.it.test.ts, apps/api/src/modules/transactions/application/arc04-hand-off-stale.test.ts, apps/api/test/arc04-transactions-deleted-lock.it.test.ts, apps/api/test/imp01-import-batches.it.test.ts, apps/api/test/imp01-import-batch-lifecycle.it.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/test/main-wiring.test.ts, apps/api/src/platform/config/config.test.ts, apps/api/test/arc04-heavy-per-space.it.test.ts, apps/api/test/arc04-defer.it.test.ts

1. Черга задач зберігається в PostgreSQL; окремий брокер повідомлень не використовується. Інтерфейс черги дозволяє замінити її на керовану чергу без змін у модулях.
2. Події між модулями публікуються в тій самій транзакції БД, що й зміна даних (таблиця вихідних подій). Подія не втрачається і не публікується для відкоченої зміни.
3. Кожна задача ідемпотентна: повторне виконання дає той самий результат.
4. Повтори з експоненційною затримкою, до 8 спроб; після цього задача потрапляє в чергу невдалих, а в журнал сервера пишеться подія рівня «помилка» без даних простору.
5. Задачі одного простору не блокують задачі інших: діє справедливий розподіл і ліміт одночасних важких задач (імпорт, OCR) на простір.

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Втрачені події при збої процесу | 0 | Тест з примусовою зупинкою воркера |
| Затримка події від запису до обробки | p95 ≤ 5 с | Навантажувальний тест на тимчасовому середовищі форми production |
| Задачі в черзі невдалих | Подія рівня «помилка» в журналі сервера при кожній | Автотест |

**Права доступу**
не стосується — архітектурна вимога до черги задач і подій без власного екрана і без дій користувача; права задають вимоги модулів.
