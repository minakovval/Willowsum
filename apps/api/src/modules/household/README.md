# Модуль household

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Простір, учасники, запрошення, ролі, передача ролі Owner. Зараз (ACC-01@poc, частина c): перший простір
«Родина <Прізвище>» під час першого входу, де користувач — Owner, і довідник «логін → простори», з якого API знає простір
і роль сесії. Рішення — [ADR-0010](../../../../../docs/adr/0010-first-space-and-daily-cleanup.md). Ключі просторів (ARC-06@poc):
власний ключ даних кожного простору, обгорнутий головним ключем через порт KMS, окреме шифрування полів, переобгортання
після ротації і знищення ключа — [ADR-0012](../../../../../docs/adr/0012-space-keys.md).

## Вимоги

ACC-01@poc п. 7 (AC5 — серверна частина); ACC-08@poc п. 1 (назва, Owner, регіон ЄС; граничний випадок «одне слово»),
п. 2 (назва для профілю — серверна частина), п. 4 (рівно один Owner: унікальний індекс, передачі немає), п. 5 і AC5
(перейменування Owner з аудитом); ACC-08@accounts п. 4, 6 і AC5–AC7, серверна частина (кілька власних просторів:
створення, перелік, перемикання, перейменування, стеля 10); ARC-06@poc п. 1, 2 (механізм), 3 (переобгортання), 5 (знищення ключа); ACC-06@poc п. 1, 2,
AC1, AC2 — серверна частина (валюта звітності — атрибут простору, EUR без вибору).
ACC-08@poc AC1 (особа-власник Person у `household.persons`; рішення 2026-11-13), AC6–AC9 (часовий пояс простору). Далі: UI «Налаштування → Простір» (поле «Часовий пояс»), назва в профілі й валюта — рядок 111.

## Публічний інтерфейс

`index.ts`:

- `householdModule` — опис модуля з маршрутами налаштувань простору (ACC-08@poc п. 2, 5; прапорець
  `household.space-settings`, ключ функції `household.core`; простір — той, у якому працює запит, див. «Перемикання
  просторів»):
  - `GET /v1/space` (`getSpace`, дозвіл `household.data.read`) → `{ name, dataRegion, reportingCurrency, timeZone,
    idleTimeoutMinutes }` — назва для профілю; `reportingCurrency` — валюта звітності простору (ACC-06@poc: завжди `EUR`, перелік розширюваний);
  - `PATCH /v1/space` (`renameSpace`, дозвіл `household.rename` — Owner) `{ name }` → `{ name, dataRegion, reportingCurrency }`
    (маршруту зміни валюти звітності в PoC немає; `reportingCurrency` у тілі ігнорується): назва
    1–60 символів (кодові точки, NFC, без пробілів по краях, один рядок без U+2028/2029 і bidi-керувань, не лише з невидимих символів), унікальність не потрібна; інакше 400
    `VALIDATION_FAILED`. Запис `household.space`/`update` (`name`: стара → нова) пишеться в журнал простору
    окремою транзакцією модуля `audit` до коміту перейменування (під замком запису простору): невдалий запис аудиту
    відкочує перейменування, але атомарності в одній транзакції немає (вона прийде з подіями, ARC-04). Та сама назва — без змін і без запису.
  - `PATCH /v1/space` приймає й `{ idleTimeoutMinutes }` (ACC-04@accounts п. 7, AC8; Owner, дозвіл `household.rename`):
    ціле 5–60 хв (типово 15), інакше 400 `VALIDATION_FAILED` і нічого не змінено; запис `household.space`/`update`
    (`idleTimeoutMinutes`: старе → нове) пишеться до коміту; те саме значення — без запису.
  - `PATCH /v1/space` приймає й `{ timeZone }` (ACC-08@poc AC8, AC9; Owner, той самий дозвіл `household.rename`): назва IANA
    (`Europe/Madrid`, `UTC`; не зміщення, не порожній рядок) — інакше 400 `VALIDATION_FAILED`, пояс і журнал без змін; тіло без
    `name` і `timeZone` — 400. Зміна діє лише наперед: дати без часу, залишки й минулі періоди не чіпаються; запис
    `household.space`/`update` (`timeZone`: старий → новий) пишеться до коміту; той самий пояс — без змін і без запису.
  - `GET /v1/spaces` (`listSpaces`, прапорець `household.spaces`, дозвіл `household.data.read`) →
    `{ spaces: [{ id, name, role, current }] }`, найраніший перший;
  - `POST /v1/spaces` (`createSpace`, той самий прапорець, дозвіл `household.create` — Owner поточного простору,
    `Idempotency-Key` на акаунт) `{ name, timeZone? }` → 201 з налаштуваннями нового порожнього простору та `id`;
    понад 10 власних — 422 `LIMIT_REACHED` (`limit: 10`). Простори, де акаунт не Owner, не рахуються.
- Перемикання просторів (ACC-08@accounts п. 2, 7): заголовок `Willowsum-Space: <id>` у запиті API обирає простір;
  членство перевіряється на кожному запиті, без заголовка — найраніший простір акаунта; чужий, неіснуючий чи
  невалідний id — однаково 404 `NOT_FOUND`. Сервер «поточного простору» не запам'ятовує, тож вкладка зі старим
  станом не пише в інший простір. Тайм-аут сесії лишається найсуворішим з усіх просторів.
- Чернетки незбережених форм (ACC-04@accounts п. 3, серверна частина; прапорець `household.form-drafts`, ключ функції
  `household.core`, дозвіл `household.data.write` на всі чотири маршрути, акаунт — лише з сесії, простір — перевірений для
  цього запиту, як у решти маршрутів):
  `GET /v1/form-drafts` (`listFormDrafts`, ключі й час, без вмісту) і `GET`/`PUT`/`DELETE /v1/form-drafts/{formKey}`
  (`getFormDraft`, `saveFormDraft`, `deleteFormDraft`). Ключ форми — лише зі списку `domain/form-drafts.ts` (нова форма
  додає свій; форм входу й безпеки в ньому немає), вміст — JSON-об'єкт до 100 КБ і 32 рівнів, зберігається зашифрованим
  ключем простору (таблиця `space_form_drafts`), в аудит і логи не пишеться. Одна чернетка на (простір, акаунт, форма),
  останній запис перемагає; не більше 20 на акаунт у просторі; понад розмір чи кількість — 422 `LIMIT_REACHED` (NFR-15), збережені чернетки лишаються; строк — 7 днів. Чужа чи відсутня —
  404. Видаляється разом із простором (каскад).
- `createFormDraftCleanup(db, now)` → `(householdId)` → кількість видалених прострочених чернеток; щоденна задача
  `household.form-drafts` (`src/wiring.ts`).
- `householdResealPart(db)` → `ResealPart` чернеток для заміни ключа даних простору (NFR-01@poc п. 3).
- `spaceToday(timeZone, instant)` → `YYYY-MM-DD` — «сьогодні» простору в його поясі (AC8); `spaceTimeZone(name)` → назва або null.
- `createSpaceTodays(db, now)` → `SpaceTodays` — `today(space)` (ARC-03 FR 7, П-27): `today(householdId)` → `YYYY-MM-DD`,
  «сьогодні» простору в його поясі за годинником `now`; виклик прив'язаний до цього простору. Споживачі — transactions
  (FIN-03 AC29), recurring, goals (рядок 178 хвилі 2); один екземпляр у `src/main.ts`.
- `createSpaceDayEnds(db)` → `(householdId, date)` → перший момент, коли «сьогодні» простору в його поясі пізніше за
  `date` (перерахунок значень «на сьогодні» після зміни доби, reports).
- `defaultZoneTodays(now)` → `SpaceTodays` для обв'язок без бази household (лише тести модулів): «сьогодні» в поясі
  простору за замовчуванням (`SPACE_DEFAULT_TIME_ZONE`, UTC), щоб жоден модуль не тримав власного поясу.
- `createHouseholdServices({ audit, spaces, displayName, keys, now })` → `HouseholdServices` — порти маршрутів модуля (`src/api.ts` → `ctx.services`); без `spaces` і `displayName` маршрути `/v1/spaces` відповідають 500, без `keys` — маршрути чернеток.
- `createHouseholdSpaces(db, audit, kms)` → `HouseholdSpaces` (`kms` — порт `key-management`, `platform/adapters/kms`):
  - `ensureFirstSpace({ accountId, displayName, timeZone? })` → `{ householdId, role, created }` — простір «Родина <Прізвище>»
    (останнє слово імені; одне слово → «Родина <Ім'я>»; до 60 символів) у регіоні `eu` з акаунтом як Owner і особою-власником (`persons`, `is_owner`, ім'я Owner; запис `household.person`/`create` з маскованим іменем), лише якщо в
    акаунта немає жодного простору. Ідемпотентний, також для паралельних викликів (замок на акаунт у транзакції). Аудит —
    у журналі простору: `household.space` (`name`, `dataRegion`) і `household.member` (`role`). Ключ даних простору
    обгортається через KMS до транзакції і зберігається разом із простором (`encryption_key_ref` = `dek:<key_id>`); без KMS
    простір не створюється. Часовий пояс нового простору — з браузера (`timeZone` акаунта, збережений під час реєстрації, ACC-05 п. 3), без коректної назви IANA — `UTC` (AC6, AC7). Валюта звітності нового простору — `EUR` для будь-якої локалі (ACC-06@poc п. 2, AC1); запис
    аудиту `household.space` має і `reportingCurrency`.
  - `createSpace({ accountId, displayName, name, timeZone? })` → `created` / `limit` / `invalid` — новий власний простір
    з ключем і особою-власником; підрахунок і створення під замком акаунта, тож два запити одразу не займуть останнє
    місце двічі.
  - `membershipOf(accountId, requested?)` → `{ householdId, role }` або null — найраніший простір акаунта або названий,
    лише якщо акаунт у ньому.
  - `spacesOf(accountId)` → простори акаунта з назвами й ролями.
  - `idleTimeoutMinutes(accountId)` → найменший тайм-аут бездіяльності сесії (хв) просторів акаунта або null
    (ACC-04@accounts п. 7; identity бере його через порт `FirstSpace`).
  - `spaceIds()` → ідентифікатори всіх просторів з учасником — для щоденних задач планувальника (FIN-04 п. 9, прибирання
    черги за строком) і проходів воркера (ARC-04).
- `createSpaceDirectory(db)` → `{ spaceIds, membershipOf, idleTimeoutMinutes }` — лише перелік просторів і простір акаунта, без KMS і решти `HouseholdSpaces`; `db` — будь-що з
  `inHousehold` і `transaction` (перевірка цілісності на вимогу `pnpm local:integrity` передає виконавця лише для
  читання, FIN-04).
- `createSpaceKeys(db, audit, kms)` → `SpaceKeys` (ARC-06@poc):
  - `seal(householdId, field, text)` → `ws1.…` — AES-256-GCM ключем простору, прив'язано до простору й поля (до 4096 символів);
  - `open(householdId, field, sealed)` → текст; інакше `SpaceKeyError` (`SEALED_VALUE_INVALID`, `SPACE_KEY_MISSING`,
    `SPACE_KEY_DESTROYED`, `SPACE_KEY_ROTATING` — ключ даних простору саме замінюється);
  - `sealBytes(householdId, purpose, bytes)` / `openBytes(householdId, purpose, sealed)` — байти файлу (≤ 256 МіБ) ключем
    простору, AES-256-GCM, прив'язано до простору й призначення `<вид>:<id>` (ARC-06@poc п. 4; file-storage: `file:<id>`);
    чуже призначення чи простір — `SEALED_VALUE_INVALID`;
  - `rewrapAll()` → `{ rewrapped, provisioned, failed }` — щоденна задача `household.space-keys` (`src/wiring.ts`); нова
    обгортка перевіряється розгортанням до збереження; кожне переобгортання — запис `household.space-key`/`update`
    (`masterKeyVersion`) у журналі простору;
  - `rewrapFrom(source, { dryRun })` → `{ found, rewrapped, failed }` — разове переобгортання з іншого KMS (NFR-01@poc п. 3,
    NFR-15@poc п. 26; безпековий огляд #722): кожен ключ, обгорнутий версією, що її `source.owns(version)`, розгортається
    `source.kms` і обгортається поточною версією KMS модуля (перевірка розгортанням, запис `household.space-key`/`update`
    у журналі простору, як у `rewrapAll`). Ідемпотентне; `dryRun` лише рахує. Лише лічильники — без ключів, обгорток чи
    id просторів. Викликає команда `scripts/kms-rewrap.ts` (її запускає й `pnpm local:dev`).
  - `unopenable(source)` → кількість ключів просторів, не обгорнутих версіями `source`, які KMS модуля не розгортає
    (NFR-01@poc п. 3; огляд #726): більше нуля — файл ключа загублено й створено знову або він іншої інсталяції.
    Команда переобгортання перевіряє це першою і тоді нічого не змінює (`KeyFileMismatchError`, вихід 1). Лише лічильник.
  - `rotateDataKeys({ source, parts, dryRun, batchSize })` → `{ found, rotated, failed, values }` — заміна ключа даних
    (NFR-01@poc п. 3; безпековий огляд #726): кожен простір, чий ключ міг бути обгорнутий ключем фіксованої мітки
    (`space_keys.exposed`: так для всіх ключів до міграції 0005 і для ключів версій `local-N`; ні — для ключа, вперше
    обгорнутого іншим головним ключем), або чия заміна не завершилась, отримує новий ключ даних, обгорнутий KMS модуля
    (не ключем фіксованої мітки — інакше `RotationTargetError`). Кожна частина `parts` (`ResealPart` з
    `platform/modules/reseal.ts`: модулі accounts, import-recipes, import-sessions, file-storage) запечатує значення
    простору заново пакетами, кожен пакет — одна транзакція ролі свого модуля; значення, яке вже відкривається новим
    ключем, не чіпається (повтор ніколи не запечатує двічі). Потім у транзакції під замком запису простору новий ключ
    стає на місце старого (`encryption_key_ref` = `dek:<новий>`), обгортка старого видаляється; записи
    `household.space-key`/`create` (новий, `encryptionKeyRef`) і `/delete` (старий) — у журналі простору першими.
    Відновлюване: новий ключ (лише обгортка) і завершені частини — у `space_key_rotations`; поки рядок є, `seal`, `open`,
    `sealBytes`, `openBytes` і `fieldOpener` простору відмовляють з `SPACE_KEY_ROTATING`; `destroy` видаляє й рядок
    заміни. Перед першим записом (і в `dryRun`) кожне значення простору відкривається старим ключем (і новим, якщо
    заміна вже почалась, `ResealPart.unopenable`): є значення, яке не відкриває жоден, — простір не починається
    (`failed`, `unopenable` — кількість за частиною, без id і значень), лишається зі старим ключем і працює. `dryRun`
    лише перевіряє і рахує. Лише лічильники. Викликає команда `scripts/kms-rotate-data-keys.ts`
    (`pnpm local:dev --rotate-data-keys [--dry-run | --abort]`).
  - `abortDataKeyRotations({ source, parts, batchSize })` → `{ found, aborted, failed, values, unopenable }` — вихід із
    незавершеної заміни: усі значення простору запечатуються назад старим ключем (те, що вже під ним, не чіпається;
    те, що не відкриває жоден ключ, лишається як є і рахується), потім запис `household.space-key`/`delete` нового
    ключа в журналі простору і рядок `space_key_rotations` видаляється під замком. Старий ключ лишається (`exposed`),
    наступний `rotateDataKeys` замінить його знову.
  - `destroy(householdId)` → `{ destroyed }` — спершу запис `household.space-key`/`delete` у журналі платформи, потім
    знищення ключа; простір `pending:` позначається `destroyed:<id простору>` і ключа вже не отримає.
  - `fieldOpener(householdId, field)` → `FieldOpener` `{ householdId, field, key }` — відкривач одного запечатаного поля
    для ізольованого воркера (рядок 41, частина 3; IMP-06 п. 1, NFR-01 п. 6): ключ даних простору в окремому `ArrayBuffer`;
    той, хто викликає, переносить `key` у воркер (`transferList`), тож у потоці API він від'єднується; якщо не переніс —
    `wipeFieldOpener`. У воркері `openWithFieldOpener(opener, sealed)` → текст лише свого простору й поля; чужий простір чи
    поле, змінений, витертий чи перенесений ключ — `SEALED_VALUE_INVALID` (відмова закрито). Значення існує лише у воркері.
- `openWithFieldOpener`, `wipeFieldOpener`, тип `FieldOpener` — для воркера file-parsers (решта коду поля так не відкриває,
  тест `file-parsers/imp06-account-open-guard.test.ts`).
- `createSpaceErasure(db, audit)` → `SpaceErasure` (NFR-12@poc п. 3; ADR-0013): `spacesOf(accountId)` — простори акаунта й
  кількість учасників; `eraseSpace(householdId)` — останній крок видалення простору: знищення ключа (запис у журналі
  платформи першим) і в тій самій транзакції під замком запису простору — видалення запису й рядків «логін → простір».
  Ключ, виданий щоденною задачею між читанням і замком, теж знищується (повторна перевірка під замком). Викликає лише
  `data-erasure`.
- `firstSpaceName`, `spaceName` (перевірка нової назви), `SPACE_NAME_MAX`, `SPACE_REPORTING_CURRENCY` (`EUR` — валюта звітності
  кожного простору в PoC; суми у валюті звітності — `createFxReporting` модуля fx-rates із цією валютою), `SPACE_ROLES`, `SPACE_KEY_ERROR_CODES`, `SEAL_MAX_LENGTH`, `SpaceKeyError`, типи
  `SpaceRole`, `SpaceMembership`, `SpaceKeyErrorCode`, `RewrapResult`, `RewrapSource`, `RewrapFromResult`.

Хто викликає: `main.ts` передає `createHouseholdServices({ audit, spaces, displayName })` у `mountApi`; `ensureFirstSpace` модулю identity (порт `FirstSpace`), `membershipOf` — у `src/api.ts`,
який будує того, хто викликає захищені маршрути, а `spaceIds` — щоденній перевірці журналу (ledger), прибиранню черги за строком і воркеру (ARC-04, `main.ts`); `createSpaceKeys` — щоденній задачі ключів (`schedulerDailyTasks`).
`createSpaceKeys` експортовано, бо `main.ts` (корінь композиції) будує єдиний набір `SpaceKeys` і передає його іншим модулям як порт (file-storage, import-recipes, accounts та ін. отримують `SpaceKeys` від викликача, самі ключів не створюють), а скрипти `scripts/lib/kms-rewrap.ts` і `kms-rotate-data-keys.ts` (NFR-01) викликають його поза застосунком; код інших модулів його не імпортує — це закріплює тест `ARC-01@poc FR 2` у `src/platform/modules/rules.test.ts`.

## Залежності

Шар: platform. Модулі: audit (`apps/api/module-rules.json`) — записи про створення простору і власника, про ключі.
Зовнішні сервіси: KMS лише через порт `key-management` (`src/platform/adapters/kms`; робочий адаптер OCI Vault — до деплою).
Локально (NFR-01@poc п. 3, NFR-15@poc п. 26) головний ключ екземпляра з реальними даними (`WS_REAL_DATA=true`, так запускає
`pnpm local:dev`) — випадковий 256-бітний ключ інсталяції у файлі `WS_KMS_KEY_FILE` (`kms/key-file.ts`: створюється при
першому запуску, режим 0600, поза репозиторієм, базою даних і змінними середовища; процес не стартує, якщо файл можуть
читати інші користувачі або він у git-дереві). Ключ фіксованої мітки (`kms/local.ts`, версії `local-N`) — лише для тестів і
CI; екземпляр із реальними даними з ним не стартує.

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `household`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

| Таблиця          | Що                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `households`     | Простір: `household_id` (ключ), назва (1–60), `data_region`, `reporting_currency` (ISO 4217; у PoC перевірка бази — лише `EUR`, міграція 0004), `encryption_key_ref` (`dek:<key_id>`; `destroyed:<key_id>` після знищення; `pending:<id>` у просторів, створених до ARC-06, доки задача не дасть ключ), `session_idle_minutes` (5–60, типово 15; міграція 0007). Під політикою простору |
| `space_keys`     | Обгорнутий ключ даних простору: `key_id`, `master_key_version`, `wrapped_key` (base64url), час створення і переобгортання. Відкритого ключа немає. Під політикою простору                                                                                                                                                      |
| `idempotency_keys` | Ключі ідемпотентності `POST /v1/spaces` (таблиця платформи, міграція 0008), під політикою простору, видаляються разом із простором |
| `account_spaces` | Довідник «логін → простори»: `account_id`, `space_id`, роль; унікальний індекс `account_spaces_one_owner` — не більше одного Owner на простір (ACC-08 п. 4). Без політики простору (його читають до прив'язки простору); лише ідентифікатори й роль; виняток із причиною в `schema-exemptions.json`                            |
| `space_form_drafts` | Чернетки незбережених форм: простір, `account_id`, ключ форми, зашифрований вміст, час збереження і строк. Під політикою простору; читає і пише лише автор; видаляється з простором (каскад) або після строку |

Синтетичні дані: `synthetic.ts` — один запис простору і один «обгорнутий ключ» (випадкові байти) на синтетичний простір і одна
чернетка форми, вміст якої (випадкові байти) не відкриває жоден ключ.
