# Модуль import-recipes

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-28 (ENG-09 FR 7: `remember` каже замінені поля, `has` — чи є формат у рахунку; того самого дня ENG-09, частина 3: маршрути перегляду, зміни й стирання пам'яті рахунку; раніше, частина 1: порівняння форматів і сховище; раніше, 2026-12-03 (IMP-09@poc FR 8: підпис формату в розборі; раніше, 2026-11-29 (IMP-07@poc п. 7, AC2: підпис формату шаблону й `similarFormat`; раніше, 2026-11-27: NFR-01@poc п. 3: `importRecipesResealPart` для заміни ключів даних; раніше, 2026-11-26: IMP-07 a, рядок 49: шаблони — область «рахунок» / «простір», версії й відновлення, перевірка версії, «застарілий», автопідбір за відбитком і рахунком, лічильник використань, типізований рецепт у контракті); 2026-11-20 (`forFormat` і `fingerprint` для кроку розбору; рецепт для розбору з запечатаним значенням прив'язки, рядок 41, частина 3; раніше: рецепти простору, рядок 40, частина 2))

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Бібліотека шаблонів і профілів джерел.

Домен каталогу ARC-01: Імпорт. Реліз, з якого модуль у каталозі: PoC.

Рецепт розбору (IMP-06@poc a, рядок 40 плану хвилі 2, частина 1): схема рецепта версії 1 — дані, не код (файл, ролі
колонок, дати, числа, знак, валюта, прив'язка до рахунку, фільтри, витяг полів; рядки й колонки — з 1), перевірка з кодом
помилки і шляхом поля (`columns[3].role`): до 32 КБ UTF-8, вкладеність до 6, невідомі ключі на будь-якому рівні, до 64 правил
колонок, до 20 правил із шаблонами, шаблони — безпечний діалект `file-parsers`; у текстах рецепта немає U+0000 та інших керівних символів (`INVALID_CHARACTER`,
#607 п. 5).

IMP-15 G2 частина 2 (IMP-06@main-flows FR 1): роль колонки `account` («рахунок», колонку називає рецепт) і поле `sheets` (аркуші книги: `account` / `continuation` / `skip`, до 50, назви унікальні; записується, ще не застосовується воркером). Тест: `domain/imp06-account-role.test.ts`.

Рецепти простору (частина 2 рядка 40): зберегти, список, один рецепт, видалити — за прапорцем випуску `data.import`, права
`household.data.read` / `write`; учасник з областю доступу рецептів не бачить (404); рецепт іншого простору — 404. До 200
рецептів у просторі (технічна стеля, 422 `LIMIT_REACHED`, не 402). Значення прив'язки до рахунку (IBAN, номер, маска)
запечатане ключем простору й показується лише останніми 4 символами (NFR-01 п. 6). Записи аудиту — через чергу модуля
(ADR-0015) з щоденним поверненням мертвих завдань; без назви і правил. Застосування рецепта до файлу — воркер розбору
(рядок 41): API-процес не викликає `match` і `readDelimitedFile`.

Шаблони (IMP-07@poc a, рядок 49): збережений рецепт — шаблон простору з областю «простір» або «рахунок» (`accountId` —
рахунок цього простору; чужий чи невідомий — 404, закритий — 409 `ACCOUNT_CLOSED`). Назва унікальна в межах області й
рахунку без урахування регістру (409 `TEMPLATE_NAME_TAKEN`); до 100 шаблонів у просторі (`RECIPES_PER_SPACE`, 422
`LIMIT_REACHED`). Кожне збереження й відновлення — нова версія; зберігаються останні 20 (`TEMPLATE_VERSIONS_KEPT`).
Збереження й відновлення вимагають `expectedVersion` — інакше 409 `TEMPLATE_CHANGED` з `currentVersion`. Шаблон зі старою
версією схеми — `stale` (не підбирається, обраний — 409 `TEMPLATE_STALE`). Автопідбір: шаблон рахунку файлу, потім простору,
нещодавно оновлений першим. Лічильник використань і час останнього — з кроку розбору (один раз на розбір).

## Вимоги

Зрізи PoC, що називають модуль: FLW-10@poc, IMP-06@poc, IMP-07@poc, IMP-09@poc, IMP-10@poc. Функції додають PR цих зрізів.

Бібліотека шаблонів (IMP-10@poc): файли `apps/api/import-library/templates/*.json`, синтетичні зразки з очікуваними
рядками в `import-library/samples/`. П. 11, AC10: опубліковані шаблони з автозастосуванням банків родини — `monobank.card.csv`,
`revolut.account.csv`, `bbva.account.xlsx`, `bbva.loan.xlsx`, `raiffeisen-ua.account.csv`; зразки — файли генератора
`tools/synthetic/family.ts --seed willowsum --start 2024-01-01 --years 2`. Регресія (`regressSample`, `check:import-library`)
порівнює суми за значенням у точних десяткових («350» з клітинки Excel і «350.00» — одна сума).

## Публічний інтерфейс

`index.ts`:

- `createImportRecipesAccountMemory({ db, keys, audit, clock, newId })` (ENG-09@engine; викликає import-sessions: `find` під час читання, `remember` після «Застосувати»; `forget` ще ніхто: видалення рахунку в продукті немає) → `find(householdId, accountId, table)`: найсхожіший формат рахунку (`formatId`, `version`, порядковий номер «Формат N», `similarity`, змінені колонки, `recall` — значення кожного поля з номерами колонок нового файлу або причина `format-changed` / `ambiguous` / `undistinguished`), або null, коли схожого від 0,5 немає; `remember(householdId, accountId, actorId, source, confirmed)` — після «Застосувати», під замком рахунку, той самий `source` (id файлу партії) нічого не додає, у відповіді `corrected` — назви полів, чиє запам'ятоване значення це підтвердження замінило (FR 7); `has(householdId, accountId, formatId)` — чи є формат у пам'яті рахунку; `forget(householdId, accountId, actorId)` — усі формати й версії рахунку (ENG-09 FR 5; викликає той, хто видаляє рахунок). Колонки нумеруються з 1. Чи бачить людина рахунок, перевіряє той, хто викликає. `keys` — `sealBytes` / `openBytes` household. `alignName`, `ACCOUNT_FORMAT_FIELDS`, `isAccountFormatWord` (чи можна зберегти слово стану чи типу), `AccountFormatError` (недійсне підтвердження). Пошук відкриває чинну версію формату, найновішу того самого вигляду й новіші за неї з тими самими назвами (без такого вигляду — усі з цими назвами), за хешами структури, і після своєї транзакції; записи аудиту мають id рахунку (`accountId`).
- `importRecipesResealPart(db)` → `ResealPart` (NFR-01@poc п. 3; `platform/modules/reseal.ts`): запечатане значення прив'язки до рахунку шаблонів і їхніх збережених версій (`recipes`, `recipe_versions`, поле `importRecipes.accountValue`) простору, запечатані заново новим ключем даних під час заміни ключів (`scripts/kms-rotate-data-keys.ts`); змінюється лише запечатане значення, повтор нічого не запечатує двічі.
- `PUT /v1/import/recipes/{recipeId}` (тіло `{ name, recipe, expectedVersion, fingerprint?, accountId? }`; рецепт із тією самою
  прив'язкою без значення зберігає запечатане), `GET …/{recipeId}/versions` (до 20, без правил),
  `POST …/{recipeId}/versions/{version}/restore` (тіло `{ expectedVersion }`; рецепт версії стає новою, назва й область —
  поточні). Відповідь шаблону: `scope`, `accountId`, `version`, `updatedAt`, `stale`, `useCount`, `lastUsedAt`; `recipe` —
  типізований (`recipeSchema`, переліки розширювані).
- Підпис формату (IMP-07@poc п. 4, п. 7, AC2): збереження й `PUT` приймають `signature` (`FormatSignature` file-parsers
  з `reading.format.signature` розбору файлу); відбиток — його хеш (інший відбиток разом з підписом — 422 `INVALID_VALUE`
  `signature`); підпис зберігається з шаблоном і його версіями, у відповідях не повертається; без відбитка, що
  змінився, `PUT` лишає підпис, зі зміненим — скидає. `reader.similarFormat(householdId, signature, accountId?)` →
  `{ recipeId, similarity }` — шаблон рахунку файлу чи простору (не застарілий) з найвищою схожістю заголовків від 0,5
  (`SIMILAR_FORMAT_FROM`); лише повідомляється, ніколи не застосовується.
- IMP-07@engine FR 1: `reader.orderingTemplates(householdId, signature, accountId | null)` — шаблони, що лише впорядковують
  варіанти відкритих полів нового рушія: свої того самого й схожого формату (`templatesForOrdering`), далі бібліотечний.
- `importRecipesModule` — маршрути `/v1/import/recipes` (зберегти: тіло `{ name, recipe, fingerprint?, accountId? }`, недійсний
  рецепт — 422 `RECIPE_INVALID` з `recipeErrors` (код і шлях поля); список без правил), `/v1/import/recipes/{recipeId}`
  (рецепт без значення прив'язки, `accountValueLast4`; видалити).
- `createImportRecipesServices({ keys, audit, clock, newId })` → `ImportRecipesServices` (src/api.ts, main.ts).
- Пам'ять рахунку для людини (ENG-09@engine FR 6, FR 13, FR 14), `/v1/import/accounts/{accountId}/formats`: `GET` — формати з чинними версіями (колонки й кожне запам'ятоване поле); `PUT …/{formatId}/fields/{field}` (`{ expectedVersion, value, columns }` або `{ expectedVersion, undistinguished: true }`) — нова версія з підставою `person`, стара версія форми — 409 `TEMPLATE_CHANGED`, та сама відповідь нічого не пише; `DELETE …/{formatId}` і `DELETE …/formats` («Стерти все») — з усіма версіями. Права й прапорець `data.import` — як у шаблонів; рахунок (також закритий) має бути в просторі (`accounts`), інакше 404; `newEngine` у `createImportRecipesServices` вимкнений (або `keys` без `sealBytes` / `openBytes`) — 404. Аудит: «Формат N» полем `format`, значення поля — `describeField` (колонки номерами, слова станів і типів лише кількістю). Зміна править лише чинну версію: файл старого вигляду читається старою (FR 5). Перелік імпортів, на які вплинула зміна (FR 7), віддає import-sessions.
- `createImportRecipesWorkerQueue(db, audit)` — черга воркера (`import-recipes.hand-off`, `HAND_OFF_JOB`).
- `createImportRecipesHandOffRecovery(db, households)` — щоденне повернення мертвих завдань (до `queue.retention-cleanup`).
- `createImportRecipesReader(db)` → `forParse(householdId, recipeId)` → `{ id, recipe, accountValueSealed }` або null
  `pinnedIbanTail(householdId, accountId)` (IMP-15@main-flows п. 4, рішення власника 2026-12-18, «5. в») — останні 4 символи IBAN, закріпленого в збереженому налаштуванні імпорту рахунку (шаблон області «рахунок» з прив'язкою `iban`), або null; ніколи не ціле значення.
  (рецепт чужого простору, невідомий чи не UUID): у транзакції простору під його політикою; значення прив'язки лишається
  запечатаним — його відкриває лише воркер розбору відкривачем поля `ACCOUNT_VALUE_FIELD` (`importRecipes.accountValue`);
  `fingerprint` — відбиток формату рецепта або null; `stale` — стара схема (IMP-07 п. 5). `forFormat(householdId, fingerprint,
accountId?)` — шаблон для відбитка: рахунку файлу, потім простору, нещодавно оновлений; без чужого рахунку й застарілих
  (IMP-07 п. 6) або null. `recordUse(householdId, recipeId, parseId, at)` — використання шаблону (IMP-07 п. 12).
- `createImportRecipesErasure(db)` → `eraseHousehold(householdId)` → `{ recipes, jobs }` — лише для `data-erasure`; стирає й пам'ять рахунків простору.
- `RECIPES_PER_SPACE`, `TEMPLATE_VERSIONS_KEPT`.
- `createImportRecipesServices({ …, accounts? })` — `accounts.postingAccount` (модуль accounts, `src/main.ts`) для області «рахунок».
- `validateRecipe(input)` — рецепт як JSON-текст або значення → `{ ok: true, recipe }` або `{ ok: false, errors }`
  (`RecipeError`: `code`, `path`, `reason` для `UNSAFE_PATTERN`); коди — `RecipeErrorCode`.
- `readOptionsOf(recipe)` — файлові правила рецепта як `ReadOptions` модуля file-parsers.
- `rulesOf(recipe, expectedFingerprint?)` — правила рецепта для `StatementOptions.rules` file-parsers (аркуш і часовий пояс не застосовуються, EC2);
  `recipeFromAnalysis(analysis, reading)` — рецепт, що відтворює автоматичний результат (FR 4, AC1; невпевнені рішення пропускає).
- `recipeSchema`, `RECIPE_SCHEMA_VERSION`, `RECIPE_LIMITS`, `COLUMN_ROLES`, `RECIPE_ENCODINGS`, `RECIPE_DELIMITERS`; тип `Recipe`.

## Залежності

Шар: subject. Модулі: audit (записи про рецепти — версія схеми й лічильники, без назв і правил), file-parsers (безпечний
діалект шаблонів, файлові правила як параметри читання). Ключ простору — порт `keys.seal` (household), без залежності від
модуля
(`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `import_recipes`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

- `recipes` — рецепт простору: назва (≤ 120, без керівних символів), версія схеми, рецепт (jsonb, без значення прив'язки),
  `account_value_sealed` і `account_value_last4`, відбиток формату (`fp1:` + SHA-256, лише хеш), хто й коли створив;
  `account_id` (область «рахунок»), `version`, `updated_at`, `use_count`, `last_used_at`, `last_used_parse` (міграція 0004).
- `recipe_versions` — останні 20 версій шаблону (ті самі перевірки, значення прив'язки лише запечатане); видаляються з шаблоном.
- `account_formats`, `account_format_versions` (міграція 0007) — формати рахунку (до 20 на рахунок, найдавніше підтверджений випадає) та їхні версії (до 20). Вміст версії (вирівняні назви колонок, слова станів) лише запечатаний ключем простору (`account-format:<format>-<version>`); відкрито — ідентифікатори, порядковий номер, версія, час, автор, джерело. Замінюється ключ даних через `importRecipesResealPart`.
- `jobs`, `outbox_events` — черга модуля (ARC-04, міграція платформи дослівно); `idempotency_keys` — ключі ідемпотентності
  маршруту збереження (ARC-07).

## Тести

`domain/imp06-recipe-schema.test.ts`, `domain/imp06-recipe-text.test.ts`, `application/imp06-validate-recipe.test.ts`,
`domain/imp07-template-schema.test.ts`, `test/imp07-templates.it.test.ts` (шаблони, версії, автопідбір на розборі),
`domain/eng09-account-format.test.ts`, `domain/sec2689-account-number.test.ts`, `test/sec2689-account-memory.it.test.ts`, `test/eng09-account-memory.it.test.ts` (пам'ять рахунку), `domain/eng09-account-format-change.test.ts`, `domain/eng09-account-format-replaced.test.ts` (замінені поля), `test/eng09-account-memory-routes.it.test.ts` (перегляд, зміна й стирання), `application/imp06-recipe-rules.test.ts` (рецепт у воркері розбору), `test/imp06-import-recipes.it.test.ts` (маршрути на PostgreSQL: межа простору, ролі, ліміти, аудит, стирання).
