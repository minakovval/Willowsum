# Модуль feature-flags

**Створено:** 2026-11-06 · **Оновлено:** 2026-12-29

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Прапорці функцій і аварійні вимикачі: кожна функція має прапорець, що вимикає її в production без релізу, і
вмикається поступово (тестові простори → частка просторів → усі); кожен модуль має аварійний вимикач, після якого
його маршрути відповідають «Тимчасово недоступно», а решта продукту працює. Рішення — [ADR-0004](../../../../../docs/adr/0004-feature-flags.md).

## Вимоги

CICD-06@poc (п. 1–3), ARC-01@poc (п. 7: кожна функція має ключ у каталозі функцій і прапорець), DAT-05@poc
(п. 7: вимкнена функція прихована; серверна частина). Інтерфейс власника для прапорців — пізніше (ADM).

## Публічний інтерфейс

`index.ts`:

- `featureFlagsModule` — опис модуля; маршрут `GET /v1/me/features` (`getMyFeatures`): ключі функцій, увімкнених
  для простору сеансу; вимкнені не перелічуються.
- `FLAGS`, `FLAG_KEYS` — каталог прапорців у коді: ключ = ключ функції `plan-catalog`; `kind` (`release` — тимчасовий,
  видаляється ≤ 30 днів після повного вмикання; `operational` — постійний вимикач), `onByDefault`, `owner` (роль або команда),
  `reviewBy`, для `release` — `fullyEnabledOn`. Модуль не завантажиться, якщо ключі прапорців і ключі функцій різняться.
- `createFlagRuntimeFor(db, options?)` → `FlagRuntime` (одна на процес API, `src/api.ts`):
  `isModuleAvailable(module)`, `moduleState(module)` (`on`, `killed` — вимикач, `unknown` — немає придатного стану; API
  відповідає 503 в обох останніх, але телеметрія рахує `unknown` як збій, ADR-0006), `isEnabled(householdId, flag)`,
  `isEnabledStrict(householdId, flag)` (те саме, але за невідомого стану — не завантажено, старший за 60 с або
  не відповів пошук тестового простору — кидає `FlagStateUnknown` замість «вимкнено»),
  `enabledFlags(householdId)`, `isEnabledForAll(flag)`, `refresh()`, `loaded`, `fresh`. Опція `onReloadHealth(клас помилки | undefined)` — один раз,
  коли перечитування починають падати, і один раз після відновлення (`main.ts` логує `flags.reload_failed` / `recovered`).
  Стан кешується; його вік рахується від початку завантаження; перший запит після `REFRESH_MS` (15 с) перечитує його і
  чекає не довше `LOAD_WAIT_MS` (2 с). Невдале чи зависле перечитування лишає останній стан, поки йому менше
  `KILL_SWITCH_MAX_DELAY_MS` (60 с — межа CICD-06); без такого стану модулі недоступні, прапорці вимкнені, `fresh` — false.
- `createFlagAdminFor(db, audit, modules)` → `FlagAdmin` — єдиний спосіб змінити стан: `setRollout(actor, key, rollout)`,
  `setKillSwitch(actor, module, disabled)`, `setTestHousehold(actor, householdId, isTest)`, `state()`, `overdue(now)`.
  Автор — `{ kind: "staff", id }` або `{ kind: "system" }`. Кожна зміна пише запис аудиту (`AUDIT_ENTITY`): прапорці й
  вимикачі — у журнал платформи (з полем `flag` чи `module`), позначка тестового простору — у журнал простору; зміна без
  різниці нічого не пише. Після `rollout <release-прапорець> all` скрипт нагадує записати `fullyEnabledOn`.
  Персонал викликає його через `node scripts/flags.ts` (`state`, `rollout`, `kill`, `revive`, `test-space`, `--actor`).
- `checkFlagsReady(runtime)` / `flagsReadiness({ loaded, fresh })` → `ok`, `flags-not-loaded` або `flags-stale` (готовність
  ролі `api`); `FLAGS_DB_TIMEOUTS` — `statement_timeout` і тайм-аут з'єднання 5 с, `query_timeout` 6 с для пулу модуля і
  пулу `ws_context` (`src/wiring.ts`). Запит «чи тестовий простір» чекає ≤ `LOAD_WAIT_MS`, потім — «ні» для цього запиту.
- Прапорець підфункції має в каталозі `requires` (прапорець її функції): ввімкнений лише разом із ним. Маршрут із власним
  `access.flag` вимагає, щоб `requires` цього прапорця дорівнював ключу функції маршруту (`assertRoutes`).
- `flagReviewProblems(flags, today, featureKeys)`, `utcDay` — правила `pnpm check:flags` (зокрема ключ, який таблиця `flags` не прийме: `FLAG_KEY_PATTERN`); `bucketOf(flag, householdId)`
  — кошик 0–99 (FNV-1a від «<ключ>:<простір>»).
- Типи `FlagRuntime`, `FlagAdmin`, `FlagActor`, `FlagSnapshot`, `FlagDefinition`, `FlagKey`, `FlagKind`, `Rollout`,
  `RolloutStage`; константи `REFRESH_MS`, `LOAD_WAIT_MS`, `KILL_SWITCH_MAX_DELAY_MS`, `FULL_ROLLOUT_MAX_DAYS`, `ROLLOUT_STAGES`.

`onByDefault: true` (зараз `import.reading-engine`; лише за рішенням власника) — прапорець без збереженого стану на
етапі `all`, а не `off`. Збережений стан завжди сильніший: `off` вимикає й переживає перезапуск. Стан із урахуванням
типового дає `storedOrDefault(key, stored)`; `scripts/flags.ts state` показує типовий з `byDefault: true`. Невідомий
стан (не завантажений чи застарілий) і далі не «увімкнено». `pnpm local:dev` при старті піднімає `test` і `share`
цього прапорця до `all`; e2e-стек зберігає йому `test`, а `enableFlagForSpacesOf` (`test/e2e-support.ts`) вмикає для
сценарію.

Етапи (`Rollout`): `off` (типово: прапорець без збереженого стану, крім `onByDefault`), `test` (лише тестові простори), `share` + `percent`
1–99 (тестові простори + простори з кошиком < `percent`), `all`.

Маршрути API оголошують прапорець через `access.feature`; підфункція додає власний `access.flag`, і тоді потрібні обидва.
До читання тіла API відповідає 503 `MODULE_UNAVAILABLE`, поки вимикач модуля ввімкнено, і 404 `NOT_FOUND`, поки прапорець
вимкнений для простору (ADR-0004).

Прапорці: `household.core` — `operational`, власник `product-owner`, перегляд до 2027-02-04; `identity.sign-in` — `release`
(ACC-01: реєстрація і вхід), власник `product-owner`, перегляд до 2027-02-12; `household.space-settings` — `release`,
потребує `household.core` (ACC-08@poc: назва простору і перейменування, `/v1/space`), власник `product-owner`, перегляд до
2027-02-13; `identity.profile` — `release`, потребує `identity.sign-in` (ACC-05@poc: профіль і зміна пароля зі step-up,
`/v1/profile`, `/v1/session/step-up`; лише етап «all»), власник `product-owner`, перегляд до 2027-02-14;
`accounts.manual` — `release` (FIN-01@poc: ручні рахунки, `/v1/accounts`), власник `product-owner`, перегляд до
2027-02-14; `transactions.manual` — `release`, потребує `accounts.manual` (FIN-03@poc a: ручні транзакції, `/v1/transactions`),
власник `product-owner`, перегляд до 2027-02-14; `categories.tree` — `release` (BUD-01@poc a: дерево категорій,
`/v1/categories`, `/v1/category-groups`), власник `product-owner`, перегляд до 2027-02-15; `transactions.states` —
`release`, потребує `transactions.manual` (FIN-03@poc b: «Очікує» у формі і `/v1/transactions/{id}/hide`, `/show`),
власник `product-owner`, перегляд до 2027-02-15; `transactions.attributes` — `release`, потребує `transactions.manual`
(BUD-13@poc, FIN-03@poc b: розділення, `/v1/transactions/{id}/split`), власник `product-owner`, перегляд до 2027-02-15;
`transactions.transfers` — `release`, потребує `transactions.manual` (FIN-03@poc b: перекази між власними рахунками,
`/v1/transactions/{id}/transfer`, `/v1/transfer-proposals`), власник `product-owner`, перегляд до 2027-02-15;
`transactions.duplicates` — `release`, потребує `transactions.manual` (FIN-03@poc b: дублі, `/v1/duplicate-proposals`,
`/v1/transactions/{id}/merge`, `/not-duplicate`), власник `product-owner`, перегляд до 2027-02-15.
`data.bulk_actions` — `release` (DAT-03@poc a: масові дії, `/v1/bulk-actions`), власник `product-owner`, перегляд до 2027-02-15.
`goals.savings` — `release` (BUD-05@poc a: цілі накопичення, `/v1/goals`), власник `product-owner`, перегляд до 2027-02-15.
`transactions.merchants` — `release` (BUD-14@poc a: мерчанти, `/v1/merchants`, `/v1/transactions/{id}/merchant`), потребує
`transactions.manual`, власник `product-owner`, перегляд до 2027-02-15.
`recurring.payments` — `release` (BUD-07@poc a1: пропозиції регулярних платежів, `/v1/recurring/proposals`), потребує
`transactions.manual`, власник `product-owner`, перегляд до 2027-02-15.
`categorization.rules` — `release` (BUD-14@poc b1: правила категорій, `/v1/category-rules`), потребує
`transactions.merchants`, власник `product-owner`, перегляд до 2027-02-15.
`categorization.suggestions` — `release` (FIN-03@poc FR 30, FR 31: підказки категорії форми «Нова транзакція»,
`/v1/category-suggestions`), потребує `categorization.rules`, власник `product-owner`, перегляд до 2027-02-17.
`categorization.import-categories` — `release` (BUD-01@poc FR 4, AC1, AC9–AC11: категорія імпортованої транзакції — «як раніше»,
категорія банку, словник ключових слів і MCC — кроком задачі `transactions.created`), потребує `categories.tree`, власник
`product-owner`, перегляд до 2027-02-28.
`categorization.history-rules` — `release` (BUD-21@poc a: файл історії з розбором, `/v1/import/history-files`; c: виведення правил, `/v1/category-rule-derivations`), потребує
`data.import`, власник `product-owner`, перегляд до 2027-02-27.
`import.reading-engine` — `operational`, `onByDefault` (ENG-08@engine FR 16: новий рушій читання файлів, увімкнений для всіх просторів, поки `off` не збережено; старий лишається запасним; рушій питає `isEnabledStrict`), потребує `data.import`, власник `product-owner`, перегляд до 2027-03-29. `import.legacy-currencies` — `release` (IMP-02@import FR 9, FR 10: розбір виписки читає локальні назви валют, застарілі коди з позначкою наступника, RUR як RUB і валюту в заголовку суми; воркер розбору передає прапор як `StatementOptions.legacyCurrencies`), потребує `data.import`, власник `product-owner`, перегляд до 2027-03-15.
`transactions.review` — `release` (BUD-12@poc a: «До розбору», `/v1/transaction-review`,
`/v1/transactions/{id}/review/confirm`, `/reopen`, масова дія «Підтвердити категорії»), потребує `transactions.manual`,
власник `product-owner`, перегляд до 2027-02-16.
`transactions.history` — `release` (FIN-03@poc п. 27: «Історія змін» транзакції, `/v1/transactions/{id}/history`),
потребує `transactions.manual`, власник `product-owner`, перегляд до 2027-02-17.

Функції без простору (реєстрація і вхід) перевіряють прапорець «для всіх»: `isEnabledForAll(flag)` — увімкнено лише на
етапі `all` (і так само кожен прапорець із `requires`), бо до входу немає простору для тестової групи чи частки (ADR-0009).

## Залежності

Шар: platform. Модулі: plan-catalog (ключі функцій), audit (записи змін) (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `feature_flags`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

| Таблиця           | Що                                                                                                                                                                                                             | Дані клієнтів                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `flags`           | Стан випуску прапорця: `key` (частини через крапку з `[a-z0-9_-]`, ≤ 100 символів — `FLAG_KEY_PATTERN`, `0002_flag_key_underscore.sql`), `stage`, `percent` (0 / 1–99 / 100), `fully_enabled_at`, `changed_at` | Ні (виняток у `schema-exemptions.json`) |
| `kill_switches`   | Вимикач модуля: `module`, `disabled`, `changed_at`                                                                                                                                                             | Ні (виняток у `schema-exemptions.json`) |
| `test_households` | Позначки тестових просторів з історією: `household_id`, `marked_at`, `unmarked_at` (поточна — `unmarked_at IS NULL`, одна на простір)                                                                          | Так: політика рядків простору           |

Синтетичні дані: `synthetic.ts` (`test_households`, типово 1 позначка на простір).
