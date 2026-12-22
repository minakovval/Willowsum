# Модуль data-erasure

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Видалення акаунта і всіх його даних на запит людини через власника продукту (NFR-12@poc п. 3), повторне застосування
видалень після відновлення з копії (NFR-16@poc п. 9). Закриття акаунта людиною самостійно — з MVP (ARC-01).
Рішення — [ADR-0013](../../../../../docs/adr/0013-erasure-in-append-only-tables.md) (варіант A, рішення власника 2026-11-13).

## Вимоги

NFR-12@poc п. 3 (запит, видалення протягом 30 днів, знищення ключа простору); NFR-16@poc п. 9 (журнал запитів поза
основною базою, повторне застосування після відновлення).

## Публічний інтерфейс

`index.ts`:

- `createDataErasure({ databases, erasureDatabases, log, objects, now? })` → `DataErasure`:
  - `request({ email } | { accountId })` → стан запиту — записує запит у журнал видалень (строк = +30 днів) і в журнал
    платформи (`data-erasure.request`, `dueAt`). Простір з іншим учасником — `SPACE_SHARED`, нічого не записано; повторний
    запит для того самого акаунта повертає наявний.
  - `run(requestId)` — простори беруться в момент виконання (записані в запиті плюс поточні простори акаунта); акаунт
    (identity), далі для кожного простору: масові дії (bulk-actions), транзакції (transactions), дерево категорій (categories), категорії транзакцій (categorization; після categories — споживача її подій), мерчанти (merchants), рахунки (accounts) і зобов'язання (liabilities), збережені вигляди й колонки користувачів (saved-views), журнал проводок (ledger), рецепти розбору (import-recipes), партії імпорту (import-sessions: розбори, пропущені рядки, черга), збережені файли (file-storage: кожен об'єкт під префіксом
    `spaces/<простір>/files/` за переліком префікса — і сироти, на які не вказує жоден рядок, — потім рядки `files`; збій сховища
    об'єктів зупиняє виконання до кроку ключа, повторний запуск доробляє), журнал аудиту простору (audit), останнім ключ разом
    із записом простору (household) і ще раз журнал аудиту простору (запис щоденної задачі ключів між кроками). Перед
    кожним видаленням — запис у журналі платформи (`bulk-actions.records`, `transactions.records`, `categories.records`, `categorization.records`, `merchants.records`, `import-sessions.records`, `file-storage.files`, `accounts.records`, `liabilities.records`, `saved-views.records`, `ledger.journal`, `audit.log`, акаунт, ключ). Завершення з усіма
    просторами — у журнал видалень і журнал платформи. Ідемпотентний.
  - `reapply()` — після відновлення повторює кожен завершений запит; повертає кількість.
  - `status()` — кожен запит: стан, строк, днів лишилося, прострочення.
- `ErasureError` (`ACCOUNT_NOT_FOUND`, `SPACE_SHARED`, `REQUEST_NOT_FOUND`), `ERASURE_DEADLINE_DAYS`, тип `RequestState`.

Хто викликає: лише `apps/api/scripts/erasure.ts` — дозволена дія власника продукту в production (зі схваленням власника
на кожен запуск). `erasureDatabases` дає `withErasureDatabases` (`platform/db/erasure-db.ts`), `log` — `erasureLog`
(`platform/adapters/erasure-log`; робоча — Object Storage (`WS_ERASURE_LOG_*`), без налаштувань відмовляє закрито), `objects` — сховище об'єктів, яким
користується процес API (`WS_S3_*`; локально без S3 — `WS_FILES_DIR` або пам'ять; розгорнутий запуск без S3 відмовляє).

## Очищення всіх даних (NFR-12 / ACC-07@accounts)

`POST /v1/space/clear-data` (`{ confirmation: "ВИДАЛИТИ", stepUpToken }`, лише Owner, прапор `data-erasure.clear-data`; очищає простір, названий заголовком `Willowsum-Space`, інакше найраніший — ACC-08@accounts) і
`GET /v1/space/clear-data` (`state`: `idle` / `running` / `completed`; окреме поле `failed: boolean` — `true` + `failedAt`, коли задача мертва і спроби вичерпано (`state` тоді `running`), інакше `false`) і `POST /v1/space/clear-data/retry` (Owner, без нового step-up: повертає в чергу мертву задачу найновішого запиту акаунта і лише її, у просторах самого запиту; запис `retried` у журналі видалень без даних; `409 CLEAR_NOTHING_TO_RETRY`, коли нічого повторювати). API записує запит зі `scope: "space"` у журнал видалень і ставить
задачу `data-erasure.clear-space` у чергу простору; воркер (`WS_ERASURE_ADMIN_URL`, `WS_ERASURE_LOG_DIR`) стирає простір
(`eraseSpaceData`, причина аудиту `user-request`), створює новий порожній простір (`ensureFirstSpace`) і дописує «completed».
Акаунт і сесії не чіпаються; `reapply()` після відновлення з копії поважає `scope`. Таблиці черги — `jobs`, `events` (RLS).
Без налаштованих сервісів стирання (немає `WS_ERASURE_LOG_DIR`) `GET /v1/space/clear-data` відповідає `500 INTERNAL` — помилка налаштування; `503 MODULE_UNAVAILABLE` лише для функції, вимкненої прапорцем. `pnpm local:dev` задає папку журналу всім ролям, а `WS_ERASURE_ADMIN_URL` — лише воркеру (тести: `scripts/lib/local-dev*.test.ts`).
Щоденна задача `data-erasure.clear-recovery` повертає мертві задачі в чергу.

## Залежності

Шар: process. Модулі: accounts, audit, bulk-actions, categories, duplicate-matching, file-storage, household, identity, import-recipes, import-sessions, ledger, liabilities, saved-views, transactions (`apps/api/module-rules.json`) — лише їхні інтерфейси видалення; `duplicate-matching` використовує лише тест AC6 (`planImport`), не робочий код.
Зовнішні сервіси: журнал видалень через порт `erasure-log`.

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Немає: запити живуть у журналі видалень поза основною базою, бо він мусить пережити відновлення бази з копії.
