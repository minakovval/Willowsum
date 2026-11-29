# Модуль import-sessions

**Створено:** 2026-11-13 · **Оновлено:** 2026-11-29

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Сесії імпорту, зіставлення колонок, перевірки, відкат.

Домен каталогу ARC-01: Імпорт. Реліз, з якого модуль у каталозі: PoC.

Партії імпорту (IMP-01@PoC b, рядок 39 плану хвилі 2): створення партії, завантаження одного чи багатьох файлів (multipart,
на потоці, під одним бюджетом запиту), оригінали лише через `file-storage` (вид «виписка»), підписані посилання ≤ 15 хв на
оригінал, стани партії (IMP-19@PoC п. 5) і «не вдалося розібрати», коли відхилено всі файли (п. 6). Записи аудиту — через
чергу модуля (ADR-0015) з щоденним поверненням мертвих завдань. За прапорцем випуску `data.import`. «Скасувати», «Видалити»
незастосованої партії з оригіналами і щоденне прибирання незастосованих партій через 30 днів від останньої дії (п. 12, п. 20,
IMP-19 п. 6; частина 2 рядка 39). Розбір рядків — рядок 40.

Перегляд партії (IMP-05@PoC частина 2, рядок 42): перевірки кожного прийнятого файлу з розбору (file-parsers `StatementChecks`;
масковані значення — лише «…» і 4 останні символи) з розривом історії відносно останньої застосованої виписки того самого
рахунку в просторі (п. 3: застосування завершене, не «в процесі»; найпізніший кінець періоду, потім остання дія партії); рішення (п. 10) для рядка, групи
«потребує перегляду» / «потребує уточнення» (файл чи партія), прочитання суми з «застосувати до файлу» (п. 7: прочитання з
більшою кількістю знаків, ніж у валюті, — 422 `READING_TOO_PRECISE`), порядок дня й місяця, підтвердження позначок, «Так, це
правильний рахунок» (п. 4), вибір залишку при розбіжності контрольних сум (п. 2: `update` / `keep`); готовність до
застосування (п. 11) з відмовами «Підтвердіть рахунок», «Потрібні уточнення», «Потрібен перегляд рядків», «Не підтверджені
позначки» і планом для кожного файлу. Застосування партії — наступний зріз: воно викликає `readiness`.

Крок розбору (IMP-01@PoC п. 5, п. 6, п. 9, п. 10, п. 15, п. 21; IMP-19@PoC п. 4, п. 5; рядок перед 44–46): «Розібрати» ставить
партію «в обробці» й кладе в чергу модуля одну важку задачу на кожен прийнятий файл (ARC-04 п. 5: воркер виконує не більше
своєї межі важких задач, а парсер — не більше 2 воркерів розбору водночас). Задача читає оригінал (file-storage `read`), розбирає
його в ізольованому воркері (file-parsers) з обраним рецептом або рецептом простору, знайденим за відбитком формату, і з
обраним рахунком; відкривач поля прив'язки береться лише тоді, коли настала черга воркера. Розібрані рядки (читання, аналіз,
рядки-події) запечатуються ключем простору (`sealBytes`, призначення `parse:<id розбору>`), як оригінали у file-storage;
перевірки — `recordChecks` з розривом історії (масковані значення перевіряються ще раз на межі, #637 п. 3). Печатка прив'язана до файлу й розбору (`parse:<id файлу><id розбору>`); розбір понад
32 МіБ як UTF-8 відхиляється з `CORRUPTED`; годинна стеля рахується під рекомендаційним замком простору. Останній файл
переводить партію в «розібрано», «потребує перегляду» (є відхилений файл, файл без рахунку, позначка, уточнення чи
непідтверджений знак) або «не вдалося розібрати» (відхилено всі). Книга XLSX читається як таблиця (IMP-01 п. 4); XLS поки відхиляється з `FORMAT_NOT_PARSED`.

## Вимоги

Зрізи PoC, що називають модуль: FLW-10@PoC, FLW-17@PoC, IMP-01@PoC, IMP-02@PoC, IMP-04@PoC, IMP-05@PoC, IMP-07@PoC, IMP-08@PoC, IMP-14@PoC, IMP-16@PoC, IMP-17@PoC, IMP-18@PoC, IMP-19@PoC, JRN-05@PoC, JRN-06@PoC; BUD-21@PoC (партія файлу історії, частина a; мітки, b; рядки для виведення правил, c). Функції додають PR цих зрізів.

## Публічний інтерфейс

`index.ts`:

- `importSessionsResealPart(db)` → `ResealPart` (NFR-01@PoC п. 3; `platform/modules/reseal.ts`): запечатані розбори файлів (`file_parses.rows_sealed`, призначення `parse:…`; до 8 за транзакцію) простору, запечатані заново новим ключем даних під час заміни ключів (`scripts/kms-rotate-data-keys.ts`); змінюється лише запечатане значення, повтор нічого не запечатує двічі.
- `importSessionsModule` — маршрути `/v1/import/batches` (створити, список, одна партія), `/v1/import/batches/{batchId}/files`
  (multipart, до 50 файлів; файл, для якого немає місця, — у `refused` без рядка), `POST /v1/import/batches/{batchId}/cancel` («Скасувати»), `DELETE /v1/import/batches/{batchId}`
  («Видалити» з оригіналами; застосовану — 409, її спершу відкочують; відкочену можна видалити), `/v1/import/batches/{batchId}/files/{fileId}/link` (підписане посилання),
  `/v1/import/originals/{token}` (відкрити оригінал як завантаження). Права: `household.data.read` / `write`; учасник з
  областю доступу партій не бачить (404). Партія чи файл іншого простору — 404.
- `createImportSessionsServices({ files, audit, clock, newId })` → `ImportSessionsServices` (src/api.ts, main.ts).
- `createImportSessionsWorkerQueue(db, audit)` — черга воркера (`import-sessions.hand-off`, `HAND_OFF_JOB`).
- `createImportSessionsHandOffRecovery(db, households)` — щоденне повернення мертвих завдань (до `queue.retention-cleanup`).
- `createImportSessionsCleanup({ db, files, audit, households, now, newId })` — щоденна задача `import-sessions.cleanup`
  (src/wiring.ts, лише з `files`): незастосовані партії через 30 днів (`UNAPPLIED_RETENTION_DAYS`) від останньої дії — з
  оригіналами; дописує видалення, що зупинилося на півдорозі. Записи аудиту — від системи.
- `POST /v1/import/batches/{batchId}/decisions` (до 200 рішень, усі або жодного; рішення в тому самому слоті замінює
  попереднє; лише в станах «розібрано» і «потребує перегляду», інакше 409; 422 `READING_TOO_PRECISE` /
  `IMPORT_DECISION_INVALID` з індексом рішення; відповідь — рішення цього запиту), `GET …/decisions` (сторінка за слотом,
  `limit` ≤ 100, `cursor`), `GET …/readiness` (`ready`, `refusals` з кодами
  `READINESS_CODES` і текстами — файл без рахунку теж «Підтвердіть рахунок» з `missing: true`, вибір залишку й розрив
  історії кожного файлу; файл без перевірок — 409). Права
  `household.data.write` / `read`; партія іншого простору — 404.
- `createImportSessionsReview({ db, audit, now, newId })` → `record(householdId, RecordInput)` (партія «в обробці»; новий запис
  файлу скидає рішення цього файлу й партії) і `readiness(householdId, batchId)` → `BatchReadiness` (відмови і `FilePlan`:
  залишок, виключені, перевернуті й «імпортувати все одно» рядки, прочитання, порядок дат). `READINESS_CODES`,
  `READINESS_MESSAGES`; типи `DecisionInput`, `Refusal`, `FilePlan`, `Readiness`, `FileReview`.
- `POST /v1/import/batches/{batchId}/apply` («Застосувати»; IMP-01@PoC п. 11, IMP-04@PoC п. 7, AC9; частина a): з
  «розібрано» або «потребує перегляду» і готовністю IMP-05 (інакше 409 `IMPORT_NOT_READY` з кодами; файл без рахунку —
  `confirm-account`); рядок без дати, однієї суми чи валюти, з комісією, з більшою кількістю знаків, ніж у валюти рахунку
  (і «як прочитано» теж) — 422 `IMPORT_ROWS_REFUSED` з номерами рядків; вибір «Оновити залишок» та інший порядок дат
  — 409 `IMPORT_APPLY_UNSUPPORTED`; план понад 50 000 наявних — 422
  `IMPORT_PLAN_TOO_LARGE`; закритий рахунок — 409 `ACCOUNT_CLOSED`. Пише нові рядки (план `duplicate-matching`,
  «повтор» і «можливий дубль» — теж) через `ImportedTransactions` модуля transactions; частина c (#654 п. 6): злиття з
  ручною (IMP-04 п. 5) і збіг ключа з ручною (`duplicate` з `merge`) — рядок записано, ручну злито в нього (`mergeInto`;
  дата й опис банку, категорія й нотатка ручної, #658), «замінено» (п. 6) — проведена записана, очікувана злита в неї (`replaces`); зв'язок, який інша
  транзакція вже не приймає (змінилась після плану), — злиття стає «можливим дублем», заміна — новою, збіг ключа —
  дублем без запису;
  повторний і одночасний запит повертає той самий результат (`first: false`), нічого не створює. Три кроки: результат
  «в процесі» (партія вже «застосовано»), запис транзакцій (один раз на партію за ключем модуля transactions), лічильники
  й аудит; відмова на другому кроці повертає партію в попередній стан. Права `household.data.write`; партія іншого
  простору — 404. `createImportSessionsServices({ …, apply? })` — `apply.transactions` (`createImportedTransactions`).
  `APPLY_UNSUPPORTED`, `ROW_ISSUES`; тип `ApplyServices`. BUD-01 п. 7 (#722 D): `apply.cardPayments?` —
  `CardPaymentTransfers` модуля transfer-matching (за формою): застосування, що записало партію (`first: true`), позначає
  її платежі на кредитну картку з власного рахунку простору як переказ; збережений результат нічого не позначає вдруге;
  помилка там не скасовує застосування — пари лишаються пропозиціями (WARN `import_sessions.card_payment_deferred`).
  Частина b (#654): кожне застосування — спроба з власним id (`attempt_id`); запит, що приєднується, пише під тим самим
  id. Відмова на кроці запису спершу відкликає спробу в transactions (`settle`, під блокуванням імпорту): якщо запит, що
  приєднався, уже записав рядки, застосування завершується з їхніми лічильниками; інакше партія повертається в попередній
  стан, а пізніший запис тієї спроби — 409 `BATCH_STATE_CONFLICT`, нічого не записано. Понад `APPLY_ROWS_MAX` (100 000)
  рядків — 422 `IMPORT_PLAN_TOO_LARGE` (`rows`); понад 4 застосування простору водночас — 429 `RATE_LIMITED`; гаманець
  рахунку замінено під час плану — 409 `BATCH_STATE_CONFLICT`. Опис і контрагент плануються такими, як їх зберігає
  transactions (`importedText`: 1 000 і 200 символів). Партія в усіх відповідях має `applying` — «застосовано», а
  застосування ще «в процесі».
- `GET /v1/import/batches/{batchId}/rollback` (`getImportBatchRollback`; IMP-16@PoC п. 4, рішення власника 2026-11-26,
  № 13; дозвіл `household.data.read`, учасник з областю — 404, партія іншого простору — 404, як невідома): що каже діалог
  відкату до підтвердження — `rollback.transactions` (N — відкочується з «Залишити змінені вручну»), `changed` (M —
  змінені вручну після застосування), `transfers` (сторони переказу, лишаються завжди); null — партію не можна відкотити
  (не застосовано, ще застосовується, минуло 7 днів або відкочено). Лічильники дає `ImportedTransactions.rollbackPreview`.
- `POST /v1/import/batches/{batchId}/rollback` («Відкотити»; IMP-04@PoC п. 8, AC7, AC8, AC12; IMP-16@PoC п. 1–5, п. 9;
  рядок 44; тіло `{ mode?: "keep-changed" | "all" }`, за замовчуванням «Залишити змінені»): лише з «застосовано» із
  завершеним застосуванням (інакше 409 `BATCH_STATE_CONFLICT`), не пізніше 7 днів (`ROLLBACK_DAYS`, `rollbackUntil`) від
  застосування — інакше 409 `IMPORT_ROLLBACK_EXPIRED` «Строк відкату минув»; транзакції відкочує модуль transactions
  (`ImportedTransactions.rollback`), потім партія «відкочено», результат (`mode`, `counts`, `kept`) зберігається з
  результатом застосування, запис аудиту (стан, режим, лічильники). Режим, автор і час — ті, з якими відкотив модуль
  transactions (перший запит), не повторного. Повторний і одночасний запит — той самий результат (`first: false`); збій
  між кроками завершує наступний запит (і після 7 днів) або щоденне відновлення. Закритий рахунок — 409 `ACCOUNT_CLOSED`.
  Лише Owner (IMP-16 п. 1): інший учасник або учасник з областю — 403 `FORBIDDEN` до читання партії; партія іншого
  простору — 404. Партія в усіх відповідях має
  `rollbackUntil` (лише «застосовано»). `createImportSessionsServices({ …, apply })` — `apply.transactions` з портом
  `categories` (`createTransactionCategoryRead` модуля categorization, `src/main.ts`).
- `createImportSessionsApplyRecovery({ db, transactions, audit, households, now, newId })` — щоденна задача
  `import-sessions.apply-recovery` (#654): застосування «в процесі» довше за `STUCK_AFTER_MS` (15 хв), до 20 на простір за
  запуск — записане завершується лічильниками запису й записом аудиту від того, хто застосовував; не записане —
  відкликається, партія повертається в попередній стан. Також відкат, який модуль transactions виконав понад 15 хв тому
  (`ROLLBACK_STUCK_AFTER_MS`, за останні `ROLLBACK_RECOVERY_DAYS` = 14 днів, `rolledBackSince`), а партія ще
  «застосовано» (запит обірвався між кроками B і C), — партія «відкочено» з записаним режимом, автором і лічильниками та
  записом аудиту від того, хто відкочував (`recoverStuckRollbacks`). Перед завершенням (IMP-16@PoC п. 6) викликається
  `ImportedTransactions.releasePairs` — пари повернення й холду відкочених транзакцій роз'єднуються, якщо запит обірвався до цього;
  збій — партію не завершено, лічиться як невдалу.
- `createImportSessionsApplications({ db })` (IMP-04@PoC п. 3, 7):
  `sameFileApplied(householdId, batchFileId, accountId)` — п. 3: застосована партія (не ця, не на видаленні, не «в
  процесі») з файлом того самого вмісту (SHA-256 байтів) на тому самому рахунку, найраніша; відкочена — ні; файл без
  відбитка (завантажений раніше) — null. `find(householdId, batchId)` — збережений результат (`inProgress`, лічильники).
  Записує результат лише маршрут застосування (`recordOnce` прибрано). Партія іншого простору — `BatchNotFoundError`.
  Типи `ApplicationResult`, `StoredApplication`.
- `POST /v1/import/batches/{batchId}/parse` («Розібрати»; тіло `{ files?: [{ fileId, recipeId?, accountId? }] }`; з «завантажено»,
  «розібрано», «потребує перегляду», «не вдалося розібрати», інакше 409; файл не цієї партії, рецепт чи рахунок не цього простору або закритий рахунок —
  422 `IMPORT_PARSE_INVALID` зі шляхом поля; понад `PARSE_FILES_PER_HOUR` (200) файлів простору за годину — 429
  `RATE_LIMITED`, #624), `GET …/parse` (стан кожного файлу, причина відмови текстом IMP-01 п. 15, рецепт і «збіг» / «змінився»
  / «невідомо», рахунок, версія рушія, кількість рядків, перевірки й розрив історії; `detected { bank?, bankInDirectory?, currency?, mask?, accountMatch? }` — що файл каже про свій рахунок для «Створити рахунок», IMP-08 п. 2, рядки 230 і 230b: банк довідника accounts за точним чи нормалізованим збігом, інакше назва, яку файл друкує (`bankInDirectory: false`; до 100 символів і 4 цифр, `bankName` file-parsers), одна валюта, картка чи IBAN лише як «…» і 4 останні символи; `accountMatch` — як ці факти лягають на рахунки простору (`accountFor`, домен: хвіст картки чи IBAN, далі банк лише з одним рахунком): `picked` — один рахунок (файл без обраного людиною рахунку отримує його і розбирається для нього), `several` — людина обирає, `none` — жоден не підходить, «Створити рахунок»; поля немає — файл ще не розібрано; `progress`), `GET …/files/{fileId}/rows`
  (сторінка рядків-подій з ногами в точних десяткових; IBAN і номери карток у текстах банку — лише 4 останні символи; не
  розібраний файл — 409). Права `household.data.write` / `read`; партія іншого простору — 404.
- Розбір передає в воркер правила рецепта (обраного чи знайденого за відбитком): `rulesOf(recipe, fingerprint)` import-recipes → `statement.rules`, і сьогоднішню дату сервера (`today`, годинник сервісу) — IMP-06@PoC п. 4, 9, 10; тест `test/imp01-parse-step.it.test.ts`.
- `createImportSessionsServices({ …, parse? })` — `parse`: `recipes.forParse`, `accounts.postingAccount`, `keys.openBytes` для
  маршрутів розбору (без них — 500). `createImportSessionsWorkerQueue(db, audit, parse?)` — з `parse` (`modules`: file-storage
  `read`, рецепти, рахунки, ключі `fieldOpener` / `sealBytes`, парсер, `banks?` — довідник банків accounts `bankDirectory` для `detected.bank`; `candidates?` — accounts `createAccountCandidates` (установа і 4 останні символи активних рахунків) для `accountFor`; `now`, `newId`) воркер виконує `import-sessions.parse-file`
  (`PARSE_FILE_JOB`); мертві задачі розбору щодня повертає та сама задача відновлення.
- Оригінал виписки для панелі кроку «Перевірка розпізнавання» (IMP-08@PoC FR 4, AC2, AC15; лише читання,
  `application/original.ts`, `adapters/original.ts`, `adapters/http/review-routes.ts`): `GET …/files/{fileId}/review/original?page=N`
  — одна сторінка рядків файлу текстовими клітинками (50 рядків, до 40 колонок, до 120 символів у клітинці; `lines`, `pages`,
  `headerRow`, `columns`, `width`). Номери рядків — ті самі, що в рядках перевірки (з 1), тож вибраний праворуч рядок
  знаходиться ліворуч. Клітинки читає ізольований воркер розбору (`OriginalReader.readOriginal` у file-parsers) із збереженого
  оригіналу кодуванням і роздільником, які обрав розбір, і файловими правилами рецепта; байти файлу клієнту не йдуть. IBAN і
  номер картки в клітинці масковані до 4 останніх символів (`maskedOriginal`, як тексти огляду). Інший простір, учасник з
  областю й чужий файл — 404, нерозібраний файл — 409. `createOriginalService({ files, recipes, reader })` (main.ts) —
  `ParseServices.original`; без нього маршрут відповідає 500. Клітинок немає в журналах і помилках.
- Повторний розбір (IMP-07@PoC FR 8–12, AC3–AC6; `application/reparse.ts`, `domain/reparse.ts`,
  `adapters/http/reparse-routes.ts`): `POST /v1/import/batches/{batchId}/files/{fileId}/reparse/preview` (тіло
  `{ recipeId }` — шаблон простору, або `{ recipe }` — рецепт із редактора, лише Owner, не зберігається) — що зміниться:
  рядки до/після, змінені, додані, видалені, `decisionsCarried`, `decisionsAtRisk`, до 200 змін по рядках (дата, сума,
  валюта, опис, контрагент, стан до і після; тексти з маскою IBAN і картки), `formatChanged`; нічого не пише, використання
  шаблону не рахує. `POST …/reparse` (те саме + `confirmed`, `formatChangeReviewed`): без підтвердження — 422
  `REPARSE_NOT_CONFIRMED` (`errors[].path` — чого бракує; шаблон іншого формату вимагає й `formatChangeReviewed`);
  застосована чи відкочена партія — 409 `IMPORT_BATCH_APPLIED` «Партію вже застосовано»; файл, розібраний тим часом
  ще раз, — 409 `BATCH_STATE_CONFLICT`; оригінал не прочитано — 422 `IMPORT_REPARSE_REFUSED` з `rejection.code`.
  Перечитується збережений оригінал в ізольованому воркері розбору (рахунок файлу той самий); новий розбір запечатується
  на місці старого, перевірки записуються знову, рішення файлу й партії переносяться: рядкові — на той самий рядок нового
  прочитання (дата, сума за значенням, валюта, опис без регістру й зайвих пробілів; однакові — за порядком появи), кожне
  лише якщо нові перевірки його приймають. Один запис аудиту (`files.reparse` — `<id>@<версія>` або `editor`, кількості
  рядків, змін і рішень), використання шаблону — один раз. `ParseServices.reparse` — `createImportParsePorts(modules)`
  (ті самі порти, що в задачі розбору; main.ts); без нього маршрути відповідають 500.
  Межа простору (#624, рецензія безпеки #803): розбори години плюс повторні розбори години — до `PARSE_FILES_PER_HOUR`,
  водночас до 2 повторних розборів простору (`createReparseGate`, у процесі); понад — 429 `RATE_LIMITED`.
- Крок «Перевірка розпізнавання» (IMP-08@PoC FR 6, FR 7, AC3–AC6; IMP-06@PoC FR 8; рядок 137, серверна частина 1 з 2; лише
  читання, `adapters/http/review-routes.ts`): `GET …/files/{fileId}/review/rows` (сторінка за рядком, `filter` — стан,
  `sign-unconfirmed`, `changed`): стан рядка (`ok`, `needs-review`, `needs-clarification`, `error` — причина `ROW_ISSUES`
  застосування, `excluded`), рішення людини (власне чи групи), `changed` (знак перевернуто чи обрано інше прочитання), основа
  знака, прочитання суми з кандидатами для рішення `reading` і доказами «чому так», `bankStatus` (`processing` / `failed` зі
  стовпця «Статус» банку, IMP-01 п. 16; не змінює стан рядка; застосування не створює транзакції для рядка `failed` і рахує такі рядки окремо — `failed` у лічильниках результату, IMP-01 п. 16, IMP-08 AC10); `GET …/files/{fileId}/review` — лічильники за станами, група «знак не підтверджено» з
  рішенням групи, рішення рушія з альтернативами, оцінками, прикладами й доказами, кодування й роздільник (тексти файлу
  масковані до 4 останніх символів); `GET …/files/{fileId}/duplicates` (IMP-04 п. 1–6 до застосування; сторінка за рядком) —
  рядки, які застосування не запише як нові, і з чим збіг, тим самим планом (`fileRows`, `sameFileApplied`, `planImport`)
  проти транзакцій рахунку як вони є зараз; `afterEarlierFile` — раніший файл партії з тим самим рахунком (застосування
  бачить його рядки, перегляд — ні). Ті самі правила, що в готовності: `dispositionsOf`, `closesQuestion`. Права
  `household.data.read`; партія чи файл іншого простору — 404; не розібраний файл — 409. `createImportSessionsServices({ …,
preview? })` — `preview.candidates` (`createImportCandidates` модуля transactions); без нього перегляд дублів — 500.
- Крок «Результат» (IMP-08@PoC FR 11, FR 12, AC7; рядок 138, серверна частина; лише читання): `GET
/v1/import/batches/{batchId}/result` (`getImportBatchResult`) — партія, збережений результат застосування (ті самі
  `result.counts` і `appliedAt`, що у відповіді «Застосувати»; крок відкривається знову за адресою) і `followUp` — що лишилося
  після застосування, як простір є зараз: `cardPaymentTransfers` (платежі на картку, записані як переказ, IMP-03 п. 15; поки
  0 — застосування їх ще не записує), `transferProposals` (`count` пропозицій «Пари · N» зі стороною цієї партії, `more` —
  читання обмежене `CANDIDATES_MAX`), `uncategorized` (показані транзакції партії, не розділені й не сторона переказу, без
  категорії — черга «До розбору»). Кожне число — від модуля-власника через його публічний інтерфейс (`application/result.ts`,
  `followUpOf`; сторінки по `RESULT_PAGE` = 1 000). Партія без завершеного застосування — 409 `BATCH_STATE_CONFLICT`;
  права `household.data.read`; партія іншого простору чи учасник з областю — 404. `createImportSessionsServices({ …,
result? })` — `result.transactions` (`createImportBatchTransactions` модуля transactions), `result.categories`
  (`createTransactionCategories` модуля categorization), `result.proposals` (`createImportBatchProposals` модуля
  transfer-matching), підключено в main.ts; без них маршрут — 500.
- Файл історії з розбором (BUD-21@PoC п. 1, 3–6, 24, 26; прапорець і ключ функції `categorization.history-rules`,
  вимкнений — 404): `POST /v1/import/history-files` (multipart, один файл; ті самі перевірки, що у виписки; оригінал
  виду «файл історії»; той самий SHA-256 ще збережений → та сама партія, `existing: true`), `GET …/{batchId}` (крок
  «Перевірка розпізнавання»: ролі колонок з причинами й альтернативами, формати, приклади з замаскованим описом, дерево
  категорій файлу, значення колонки переказу й рахунку, підсумок, `missing`, `canConfirm`), `POST …/reading` (виправлення
  ролей і форматів → новий `parseId`, читання у фоні), `POST …/confirm` (`parseId`, значення переказу, рахунки; відповіді
  запечатані; `HISTORY_NOT_READY` 409, `HISTORY_ANSWER_INVALID` 422), `DELETE …/{batchId}` («Видалити файл»). Партія виду
  `history` ніколи не застосовується: маршрути виписок її не знаходять (404), у історії імпортів її немає; щоденне
  прибирання видаляє її через 30 днів без дії, як незастосовану. `historyTx(q)`, `PARSE_HISTORY_JOB` (важка задача,
  щоденне відновлення `dead`), `HistoryServices { keys, accounts, labels? }` у `createImportSessionsServices({ …,
history? })`; `ParseModules.history` — `HistoryParser` модуля file-parsers. `importSessionsResealPart` запечатує
  заново й `history_parses.parse_sealed`, `answers_sealed`.
- Мітки файлу історії (BUD-21@PoC п. 7, 8, 25, частина b): `HistoryServices.labels` — `HistoryLabelsService`
  (`createHistoryLabels` модуля categories, підключено в main.ts). `GET …/{batchId}` додає `recognition.mapping` —
  кожна мітка з тим, що з нею станеться (`category` / `create` / `transfer` / `skip`), питаннями й групами; підсумок
  рахує мітки-перекази і пропущені «Коригування» (`service-category`). `POST …/confirm` приймає `labels` (вибір
  користувача для мітки) і до запечатування відповідей викликає `labels.confirm` — категорії створює модуль categories
  своєю транзакцією; `HistoryAnswers.labels` — категорія кожної мітки для виведення (`rowCategories`). Без `labels`
  `mapping` — null і категорії не створюються.
- Виведення правил (BUD-21@PoC п. 9–11, 16, 17, 24, частини c і d): `createHistoryDerivationRows({ db, keys, accounts })` →
  `HistoryRowsSource` модуля categorization (`src/main.ts`, `src/wiring.ts`): `rows(householdId, batchId)` — непропущені
  рядки підтвердженої партії: переказ (`transfer` true, `categoryId` null — п. 16) або з категорією простору їхньої мітки, рахунком простору значення
  колонки «рахунок», валютою (файлу, інакше рахунку з однією валютою), тегами (`splitTags`: «,» і «;», до 60 символів) і
  описом для показу (`maskNumbers`); null — немає партії чи не підтверджено; `existing` — які партії ще зберігаються
  (також `createHistoryBatchDirectory(db)` для щоденного прибирання виведень). `HistoryServices.derivation` —
  `createHistoryDerivations` модуля categorization: `POST …/confirm` після свого коміту запускає виведення і повертає
  `derivation` (`id`, `status`, `background`, `count`, `processed`; null — не запущено, WARN
  `import_sessions.history_derivation_deferred`). Підсумок кроку перевірки має `tagsSkipped` (п. 17).
- Файл історії в майстрі виписок (BUD-21@PoC п. 2, AC2; IMP-08@PoC п. 17; рядок 243): `GET …/parse` має для кожного
  розібраного файлу `historyFile { looksLikeHistory, columns: [{ column, role }], asStatement }` — колонки розбору
  користувача без значень (з `StatementChecks.userColumns`, перевірених ще раз у `maskedChecks`). «Розібрати» приймає
  `files[].asStatement` («імпортувати як виписку»: колонки розбору не читаються; без поля — відповідь попереднього
  розбору файлу; `FileParse.asStatement`). `POST /v1/import/batches/{batchId}/files/{fileId}/history-file`
  («вивести правила»; прапорець і ключ `categorization.history-rules`; `moveToHistoryFile`): сервер читає збережений
  оригінал (`Originals.read`), зберігає його як «файл історії» з тими самими перевірками, під замком партії виписок
  файл виходить із неї з розбором, перевірками й рішеннями (`ParseTx.removeFile`), оригінал «виписка» видаляється;
  той самий SHA-256 — наявна партія (`existing`); стан партії — з решти файлів (`stateAfterFileLeft`; без прийнятих
  файлів — «скасовано»); «в обробці» — 409; інший простір, учасник з областю, партія файлу історії — 404. Відповідь —
  партія файлу історії, `parseId`, `existing` і партія виписок.
- `BATCH_LIMITS` (50 файлів — рядків партії, прийнятих і відхилених; 150 МіБ), `BATCH_STATES`, `canMove`,
  `UNAPPLIED_RETENTION_DAYS`; тип `BatchState`.

## Залежності

Шар: subject. Модулі: accounts (рахунок файлу: стан, валюти, тип), audit (записи про партії — стани, лічильники, формати й коди
причин, без назв і вмісту), file-parsers (типи перевірок, `historyGap`, `readingFits`, ізольований розбір), duplicate-matching (план
рядків партії, `PlanTooLargeError`), file-storage (збереження, читання, видалення, посилання й відкриття оригіналів), household (ключ простору: запечатані рядки, відкривач поля
прив'язки), import-recipes (рецепт для розбору, рецепт за відбитком формату), transactions
(`ImportedTransactions` — запис рядків партії, `ImportWriteRefused`; `ImportCandidates` — перегляд дублів) (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `import_sessions`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

- `batches` — партія: назва (необов'язкова, ≤ 120), стан (8 станів IMP-19 п. 5), хто створив, версія, час створення й
  останньої дії; `deleting_at` — позначка видалення (крок 1 з 3: позначка, оригінали, рядки): позначена партія «не знайдена».
- `file_parses` (0007, 0013, 0014) — розбір файлу; з 0014 `used_recipe_version` і `profile_set_version` (IMP-01 п. 9, AC6): версія
  рецепта на момент розбору й версія набору банківських читань рушія; `GET …/{batchId}/parse` віддає їх у `files[]`
  (`recipe.version`, `profileSetVersion`) разом з `engineVersion`.
- `batch_files` — файл партії за порядком: прийнятий — id оригіналу у file-storage, формат і розмір; відхилений — лише код
  причини. Назва файлу очищена так само, як у file-storage. Байтів у базі немає.
- `file_checks` — перевірки прийнятого файлу (jsonb), рахунок (id з accounts, без зовнішнього ключа), його валюта,
  запропонований рахунок, розрив історії й попередня виписка; ключ `(household_id, batch_id, batch_file_id)` → `batch_files`
  тримає рядок при файлі своєї партії (так само `decisions` з файлом); `decisions` — рішення за слотами (`row:…`, `reading:…`,
  `date-order:…`, `group:…`, `flag:…`, `account:…`, `balance:…`; `batch` — уся партія). Обидві йдуть разом з партією.
- `batch_files.content_sha256` — SHA-256 байтів прийнятого файлу (від file-storage; IMP-04 п. 3), частковий індекс за
  простором і відбитком; `batch_applications` — збережений результат застосування партії (п. 7; лічильники, без тексту
  рядків), один на партію, іде разом з партією (`0006_applications.sql`); `in_progress` і `from_state` — крок
  застосування почався, і стан, у який повертає відмова (`0008_apply.sql`); `attempt_id` — спроба застосування, частковий
  індекс застосувань «в процесі» за часом початку для відновлення (`0009_apply_attempts.sql`); `rolled_back_by`,
  `rolled_back_at`, `rollback` — відкат партії (режим, лічильники, id залишених транзакцій; `0010_rollbacks.sql`).
- `file_parses` — розбір прийнятого файлу (`0007_file_parses.sql`): id розбору (новий на кожен запит), обраний і застосований
  рецепт, збіг формату, рахунок, стан (`pending` / `parsed` / `failed`), код відмови, версія рушія, кількість рядків і
  `rows_sealed` — розібрані рядки, запечатані ключем простору (у відкритому вигляді в базі їх немає); іде разом з партією.
  `as_statement` — «імпортувати як виписку» (BUD-21 п. 2; `0012_statement_user_columns.sql`).
- `batches.kind` — `statement` (типово) або `history` (BUD-21; `0011_history_files.sql`); `history_parses` — читання
  файлу історії: id розбору, стан, код відмови, версія рушія, виправлення користувача (`options`: номери колонок, ролі,
  формати — без значень файлу), `parse_sealed` (колонки, рядки, значення колонки переказу; призначення `history:…`),
  `missing`, `answers_sealed` (відповіді підтвердження; `history-answers:…`), хто й коли підтвердив; іде разом з партією.
- `jobs`, `outbox_events` — черга модуля (ARC-04, міграція платформи дослівно); `idempotency_keys` — ключі ідемпотентності
  маршруту створення (ARC-07).

## Тести

`domain/imp07-row-identity.test.ts`, `application/imp07-reparse.test.ts`, `test/imp07-reparse.it.test.ts` (повторний
розбір, IMP-07@PoC FR 8–12).

`domain/imp01-batch-states.test.ts` (кожен перехід станів, дозволений і заборонений), `test/imp01-import-batches.it.test.ts`
(маршрути на PostgreSQL), `test/imp01-import-batch-lifecycle.it.test.ts` (скасування, видалення, щоденне прибирання),
`src/platform/http/upload.test.ts` (читання multipart), `application/imp05-readiness.test.ts` (рішення й готовність), `application/sec636-readiness.test.ts`,
`test/sec636-decisions.it.test.ts` (рецензія безпеки #636),
`test/imp05-batch-decisions.it.test.ts` (перевірки, розрив історії, рішення й готовність на PostgreSQL),
`test/imp04-dedup-plan.it.test.ts` (той самий файл, збережений результат застосування, два запити одночасно),
`application/imp01-parse-step.test.ts`, `test/imp01-parse-step.it.test.ts` (крок розбору на PostgreSQL з воркером черги), `test/sec639-parse-step.it.test.ts`,
`adapters/http/sec639-mask.test.ts`, `application/imp08-review-rows.test.ts`, `test/imp08-review-api.it.test.ts` (рядки перевірки, огляд файлу, перегляд дублів), `test/imp08-original-api.it.test.ts` (оригінал для панелі: сторінки, номери рядків, маска, інший простір, учасник з областю), `application/imp01-apply.test.ts`, `test/imp01-apply.it.test.ts` (крок застосування:
запис, повтор, два запити одночасно, дві партії на один рахунок, збій між кроками, інший простір, учасник з областю),
`application/imp08-result.test.ts`, `test/imp08-result-api.it.test.ts` (крок «Результат»: лічильники партії, інша партія,
повторне відкриття, інший простір, учасник з областю, план запиту на індексі),
`application/imp16-rollback-window.test.ts`, `test/imp04-rollback.it.test.ts` (відкат: сторно, залишки, змінені, злиті,
7 днів, повтор, інший простір, гонка з новим застосуванням),
`test/bud21-history-files.it.test.ts` (файл історії: завантаження, той самий файл, макроси, ролі, пропуски, виправлення,
підтвердження, жодних транзакцій, прибирання й видалення, аудит, `dead` і відновлення, інший простір, прапорець),
`domain/bud21-label-rows.test.ts`, `test/bud21-label-matching.it.test.ts` (мітки: зіставлення, створення, перекази,
службові мітки, запам'ятоване зіставлення),
`domain/bud21-file-leaves.test.ts`, `test/bud21-wizard-history.it.test.ts` (файл історії в майстрі виписок: ознака,
перенесення без повторного завантаження, той самий файл, два запити одночасно, «імпортувати як виписку», інший простір,
прапорець, аудит).
