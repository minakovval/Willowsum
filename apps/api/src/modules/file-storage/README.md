# Модуль file-storage

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Сховище файлів просторів: перевірка типу за вмістом до збереження, межі ZIP-пакета під час розпакування, розміри на
потоці запиту, розбір в окремому воркері з межею пам'яті й часу, шифрування ключем простору, S3-сумісне сховище,
технічна межа 100 ГіБ на простір і віддача лише через підписані посилання ≤ 15 хв як завантаження з `nosniff`.
Приймаються CSV (і TSV), XLSX без макросів і XLS без VBA чи макросів, а також
архіви ZIP і GZ з цими файлами (IMP-01@import п. 8, 10, 16). Файли історії (`history-file`) лишаються без архівів. Архів перевіряється й розпаковується в окремому
воркері під стелями `ARCHIVE_LIMITS` (глибина ≤ 3, ≤ 200 файлів, ≤ 200 МіБ після розпакування, стиснення ≤ 200:1, без «..»
й абсолютних шляхів); сам архів не зберігається, одночасно процес тримає не більше 2 розпакованих архівів (429).

## Перевірка на віруси

BUD-13@import п. 4, IMP-19@import п. 6, NFR-01 п. 19. Порт `VirusScanner` (`scan(bytes)` → `clean | infected`, інакше
помилка); `store` перевіряє файл після типу і до збереження. Заражений — `FileRejectedError` `INFECTED`; перевіряльника
немає, тайм-аут чи незрозуміла відповідь — `FileScanUnavailableError` (API: 503 `FILE_CHECK_UNAVAILABLE`). У обох випадках
нічого не зберігається. Адаптери: `clamdScanner({ address, timeoutMs?, maxBytes? })` (INSTREAM), `testVirusScanner()`
(лише EICAR, `eicarTestString()`), `missingVirusScanner()`. Вибір — `main.ts` за `WS_CLAMD_ADDRESS` і `WS_FILE_SCANNER`
(`apps/api/README.md`). Інші модулі (фото активів) зберігають через `store`, тож перевірка одна.

Домен каталогу ARC-01: Документи. Реліз, з якого модуль у каталозі: PoC.

## Вимоги

ARC-06@poc п. 4 і рядки критеріїв «Файл, доступний без підписаного посилання», «Файл недозволеного типу у сховищі»,
«Віддача файлу», «Розбір в окремому процесі»; NFR-01@poc п. 4 і рядок «Підписані посилання»; NFR-15@poc п. 18, п. 31, AC4,
AC6 і рядок «Технічна межа сховища»; IMP-01@poc п. 3 (тип за вмістом), п. 13 (стелі), п. 14 (відхилення до читання клітинок),
п. 15 (тексти відхилень), AC2, граничні випадки 2 і 3 — серверна частина сховища. Партії, маршрути завантаження і відкриття
оригіналу, щоденне прибирання — рядок 39 (`import-sessions`), розбір рядків транзакцій — рядок 40 (`file-parsers`).

## Публічний інтерфейс

`index.ts`:

- `fileStorageResealPart(db, objects)` → `ResealPart` (NFR-01@poc п. 3; `platform/modules/reseal.ts`): об'єкти збережених файлів (призначення `file:<id>`; рядки файлів пакета під `FOR UPDATE`, об'єкт замінюється цілим; без сховища при наявних файлах — помилка) простору, запечатані заново новим ключем даних під час заміни ключів (`scripts/kms-rotate-data-keys.ts`); змінюється лише запечатане значення, повтор нічого не запечатує двічі.
- `createFileStorageErasure(db, objects)` → `{ eraseHousehold(householdId) }` (NFR-12@poc п. 3; #505 п. 2; лише модуль
  data-erasure перед знищенням ключа простору): кожен об'єкт під `spaces/<простір>/files/` за переліком префікса (і сироти без
  рядка; перелік повторюється, доки префікс не порожній), потім усі рядки `files` простору. Збій сховища — помилка, рядки
  лишаються, повтор доробляє; ідемпотентно. Повертає лише кількості.
- `fileStorageModule` — опис модуля (маршрутів і подій ще немає).
- `createFileStorage({ db, audit, keys, objects, linkKey, scanner, now?, isolation?, spaceBytes? })` → `FileStorage`:
  - `store({ householdId, actorId, kind: "statement" | "history-file", fileName, declaredBytes?, budget, body })` → `StoredFile` — порядок:
    межа простору за заявленою довжиною (без читання потоку) → читання потоку під бюджетом запиту → перевірка типу і стелі в
    окремому воркері (`runIsolated` з `platform/process/isolated.ts`, спільний з file-parsers; одночасно не більше
    `isolation.concurrent` перевірок, типово `PARSE_CEILINGS.concurrent`, решта чекає черги — `platform/process/turns.ts`) → шифрування ключем простору → у транзакції під блокуванням меж простору (`pg_advisory_xact_lock` на
    `space-limits:<простір>`, `SPACE_LIMITS_LOCK`) повторна перевірка 100 ГіБ, рядок, об'єкт `spaces/<простір>/files/<файл>`,
    запис аудиту. Відхилення — `FileRejectedError` (`rejection`: `code`, `status` 413 або 422, `ceiling`, `message.uk|en`), і
    нічого не збережено ні в сховищі, ні в базі;
  - `receive(request)` (той самий запит, що й `store`) → `Received` `{ files: { fileName, store() }[], done() }`: ZIP чи GZ
    дає свої файли, кожен перевіряється й зберігається окремо через `store` (відхилений не зупиняє інших), інший файл — сам;
    відхилення всього архіву — `FileRejectedError` (зокрема `ARCHIVE_TOO_LARGE`), нічого не збережено; `done()` викликати
    після останнього `store`;
  - `store` з `kind: "attachment"` (BUD-13@import FR 4, EC6): JPG, PNG, HEIC, PDF за вмістом, до 20 МіБ; ті самі байти
    серед вкладень простору не зберігаються вдруге — повертається наявний файл із `duplicate: true`;
  - `find(householdId, fileId)`, `link(householdId, fileId, ttlMs?)` → `{ token, expiresAt }` (≤ 15 хв),
    `open(householdId, token, fileId?)` (з `fileId` — лише посилання саме цього файлу) → `Download` `{ status: 200, headers, body }`: `content-type` за вмістом,
    `content-disposition: attachment`, `x-content-type-options: nosniff`, `cache-control: private, no-store`, CSP `sandbox`;
    посилання іншого простору, підроблене, прострочене чи на видалений файл — `FileNotFoundError` (одна відповідь);
  - `read(householdId, fileId)` → байти оригіналу для серверного кроку того самого простору (крок розбору import-sessions,
    IMP-01 п. 5), ніколи не відповідь клієнту; файл іншого простору чи невідомий — `FileNotFoundError`;
  - `budget(declaredRequestBytes?, limits?)` → `UploadBudget` під спільною пам'яттю завантажень процесу
    (`uploadMemoryBytes`, `WS_UPLOAD_MEMORY_MIB`, типово 512 МіБ; IMP-19 follow-up #1627, рішення власника 2026-12-18):
    файл резервує пам'ять до першого байта (за заявленою довжиною, ≤ 100 МіБ) і тримає її до кінця `store`;
    те, що не вміщується, одразу отримує `UploadMemoryBusyError` (API: 429 `RATE_LIMITED`, `Retry-After: 60`), без очікування;
  - `remove(householdId, fileId, actorId)` (`actorId` null — системна задача, запис аудиту від системи: щоденне прибирання партій імпорту, IMP-01 п. 20) — рядок і запис аудиту в одній транзакції, об'єкт — після її коміту (невдалий коміт лишає і рядок, і об'єкт); `usage(householdId)` — байти всіх файлів простору.
- `uploadBudget(declaredRequestBytes?)` — бюджет одного запиту завантаження, спільний для його файлів: запит, заявлений понад 600 МіБ,
  відхиляється першим `read` до жодного байта (не при створенні, тож перевірка місця в `store` іде першою й повний простір
  отримує своє повідомлення про 100 ГБ, NFR-15 AC4); файл понад 100 МіБ або запит понад 600 МіБ — на потоці, читання зупиняється.
  Кожен шлях завантаження читає файли лише через нього; `done()` повертає резервування спільної пам'яті (`store` викликає
  його на кожному шляху). `uploadMemory(limitBytes)` — ця спільна пам'ять (не менше одного файлу, 100 МіБ).
  `DEFAULT_UPLOAD_MEMORY_BYTES` — 512 МіБ.
- `linkKey(bytes)` — ключ підписів посилань (≥ 32 байти, із секретів розгортання); токен `v1.<файл>.<строк>.<HMAC-SHA256 над
простором, файлом і строком>`, порівняння за сталий час.
- `FILE_LIMITS`, `PARSE_CEILINGS`, `SIGNED_LINK_MAX_TTL_MS`, `REJECTION_CODES`, `rejection`, `CONTENT_TYPES`, `FILE_FORMATS`,
  `FILE_KINDS`, `SPACE_LIMITS_LOCK`, `UploadMemoryBusyError`; типи `StoredFile`, `StoreRequest`, `Download`, `UploadBudget`, `LinkKey`, `Rejection`,
  `RejectionCode`, `FileFormat`, `FileKind`.

- `cleanFileName(name)` — назва файлу так, як її зберігає модуль (один рядок, без шляху, ≤ 255 символів).

Одиниці — двійкові (100 МіБ, 600 МіБ, 200 МіБ, 100 ГіБ), рішення ведучого 2026-11-17. Хто викликає: `import-sessions` (рядок
39: маршрути завантаження й відкриття оригіналу). `main.ts` створює сховище з `WS_S3_*` і `WS_FILE_LINK_KEY`; у staging і
production без них процес API файлів не зберігає (подія `files.storage_missing`), локально — пам'ять процесу; `pnpm local:dev`
дає всім процесам одне сховище й один ключ посилань: S3 з `pnpm local:up` або без Docker каталог `WS_FILES_DIR` (лише локально:
конфігурація відмовляє в ньому в staging і production).

## Залежності

Шар: subject. Модулі: audit (записи про збережені й видалені файли — лише вид, формат і розмір, без назви й вмісту),
household (`SpaceKeys.sealBytes` / `openBytes` — шифрування ключем простору) (`apps/api/module-rules.json`).
Зовнішні сервіси: S3-сумісне сховище лише через порт `object-storage` (`src/platform/adapters/object-storage`: `test` — у
пам'яті, `live` — S3 API з підписом `aws4fetch`); KMS — через household.

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `file_storage`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

- `files` — збережений файл простору: вид (`statement` або `history-file` — файл історії, BUD-21), формат і тип за вмістом, назва для завантаження, розмір оригіналу,
  SHA-256, ключ об'єкта. Самих байтів у базі немає.

## Тести

`adapters/inspection/inspect.test.ts` (тип за вмістом, ZIP, XLS, стелі), `adapters/inspection/archive.test.ts` (архіви, формати без читача), `adapters/isolation/run.test.ts` (воркер, пам'ять,
час), `adapters/isolation/inspect-concurrency.test.ts` (перевірок одночасно), `application/upload-budget.test.ts`, `application/upload-memory.test.ts`, `application/upload-memory-store.test.ts`, `application/signed-link.test.ts`, `domain/rejection.test.ts`,
`file-storage.it.test.ts` (PostgreSQL, тестове сховище), `file-storage.s3.test.ts` (локальне S3-сумісне сховище, `pnpm test:s3`,
CI-частина `checks`). Видалення простору — `test/nfr12-file-erasure.it.test.ts`, `adapters/db/erasure.test.ts` (запобіжники кроку), `test/nfr12-erasure-script-deployed.test.ts` (скрипт без сховища). Синтетичні файли — `synthetic-files.ts`, `synthetic-cases.ts`.
