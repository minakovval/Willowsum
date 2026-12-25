# Модуль reports

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Звіти і конструктор звітів.

Домен каталогу ARC-01: Сервіс. Реліз, з якого модуль у каталозі: MVP.
Модуль створено в PoC, бо його називає зріз PoC (див. «Вимоги»); рядок каталогу — питання власнику в PR каркасів (хвиля 2, рядок 1).

Каркас (ARC-01@poc, хвиля 2, рядок 1) не мав функцій; знімки підсумків, їх таблиця, черга і маршрути читання — нижче (C11). Подій модуль не публікує.

## Вимоги

Зрізи PoC, що називають модуль: FLW-38@poc. Функції додають PR цих зрізів.

C11, частина 1 (до ARC-10@accounts п. 2): правила знімків підсумків (`domain/summary-snapshots.ts`: подія робить знімок застарілим, прохід задачі перераховує протягом 5 хв, зміна під час перерахунку не губиться) і випадки використання з портом `SnapshotStore` (`application/summary-snapshots.ts`).

C11, частина 2 (до ARC-10@accounts п. 2): таблиця `snapshot_states` (стан знімка на простір і вид: застарілий від, остання зміна, обчислено), адаптер з умовним оновленням (`adapters/db/snapshot-store.ts`: запис лише поки рядок такий, яким його прочитали; інакше повтор на свіжому стані), черга модуля (`adapters/db/migrations/0002_queue.sql`) і задача `reports.refresh-snapshots` (`adapters/queue/job.ts`: прохід по застарілих знімках простору, наступний прохід за тим, що лишилось). C11, частина 2б (до ARC-10@accounts п. 2): обробник події `ledger.entry-recorded` (`reports.entry-recorded`: обидва знімки простору (net worth, історія) застарілі; час позначки — час обробки, не `recordedAt`), два розрахунки (`application/calculators.ts`: net worth з рахунків «у чистих активах» через `FxReporting.total`, історія — 12 кінців місяців; знімок «звіт» — разом із RPT-01 у capital-1), значення знімка в колонці `value` (міграція `0003_snapshot_value.sql`, пишеться тією ж умовною зміною, що й стан), читання зі знімка (`createSnapshotReader`), бюджет `SNAPSHOT_RECOMPUTE_BUDGET_MS` на ключ і на прохід, прохід у два етапи (розрахунок без блокувань, потім короткі умовні записи у порядку видів), щоденне відновлення мертвих задач (`createReportsRecovery`), стирання (`createReportsErasure`, крок `reports.records` у `data-erasure`), підключення у `src/wiring.ts`. Лічильники пулів з'єднань — `platform/telemetry/pool-gauges.ts`.

C11, частина 2в (до ARC-10@accounts п. 2): значення знімка net worth — дата, net worth, активи (рахунки «Готівкові»), зобов'язання (борг «Кредитних», додатний) і `usesRates`; суми по рахунках дає модуль accounts (`NetWorthHoldings`) за тими самими правилами, що й живий підсумок. Позначки застарілості: подія `accounts.net-worth-changed`; оновлення курсів (`createReportsRatesRefresh`: одразу з процесу scheduler і щоденною задачею `reports.rates-recovery`; лише значення з `usesRates` або ще не обчислені); кінець доби простору (задача `reports.day-turn`, яку ставить прохід). Читання (`createSnapshotReader(db, today)`) не віддає значення, обчислене для іншої дати. 

HTTP-читання (ARC-10@accounts п. 2, #2167): `GET /v1/net-worth` і `GET /v1/net-worth/history` (`adapters/http/routes.ts`; право `household.data.read`, ключ функції і прапорець `accounts.snapshots`, потрібен `accounts.manual`). Учасник з областю доступу отримує 404: знімок рахує всі рахунки, а «Рахунки» закриті політикою видимості за замовчуванням. Знімок, якого простір ще не мав, позначається на обчислення першим читанням. Порт маршрутів — `ReportsServices.today` (`src/api.ts`, `src/main.ts`).

Нараховані відсотки кредитів міняються і без проводки (#2212), тому знімки застарівають також від `categorization.categories-changed`, `transfer-matching.pairs-changed`, `transactions.pairing-changed` (дії з парами і будь-яка зміна рядка «Очікує») і `liabilities.terms-changed` (умови кредиту, напр. річна ставка).

## Публічний інтерфейс

`index.ts`: `reportsModule`, `createReportsWorkerQueue(db, sources)`, `reportsSubscriptions`, `createReportsRecovery`, `createReportsRatesRefresh(db, households).run(computedBefore)`, `createSnapshotReader(db, today).read(householdId, kind)`, `createReportsErasure(db)`. Адаптери (`adapters/index.ts`): `markSnapshotsStale` (позначає знімки простору застарілими й ставить задачу в транзакції зміни), `reportsWorkerQueue`, `eraseHouseholdReports`.

## Залежності

Шар: process. Модулі: accounts (подія `accounts.net-worth-changed`), ledger (подія `ledger.entry-recorded`), categorization, transfer-matching, transactions, liabilities (їхні події вище) (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає                     | Версія | Навіщо                                 |
| ---------------------------- | ------ | -------------------------------------- |
| `ledger.entry-recorded`      | 1      | знімки простору застарілі, перерахунок |
| `accounts.net-worth-changed` | 1      | знімки простору застарілі, перерахунок |
| `categorization.categories-changed` | 1 | те саме |
| `transfer-matching.pairs-changed` | 1 | те саме |
| `transactions.pairing-changed` | 1 | те саме |
| `liabilities.terms-changed` | 1 | те саме |

## Власні таблиці

Схема `reports`: `snapshot_states`, `jobs`, `outbox_events` (черга ARC-04). Міграції — `adapters/db/migrations/NNNN_slug.sql`.
