# Модуль duplicate-matching

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-19 (IMP-04@main-flows FR 3: `compareTableRows` — порівняння файлу-таблиці з її минулим імпортом; `planImport` не пише рядки таблиці «без змін» і «змінені»; `fingerprintForAccount` — той самий відбиток рядка таблиці, перенесений на інший рахунок); 2026-11-21 (#696, IMP-04 п. 1: `IncomingRow.legacyDescription` — рядок без збігу за ключем перевіряється ще раз ключем з описом першої колонки опису, як до об'єднання колонок); 2026-11-20 (IMP-04 c, #654 п. 6: збіг ключа з ручною — `duplicate` з `merge`; `KnownTransaction.merged`; #654, #655: залишок у ключі дубля — спершу значення, потім для кредитної картки модуль, `creditCard`; крок застосування import-sessions викликає `planImport`; IMP-04 FR 6: допуск min(0,25; 10 % суми), рішення власника 2026-11-20, п. 8; раніше IMP-04 a: план партії імпорту, рядок 43; раніше FIN-03 b: «Можливий дубль», рядок 16c)

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Пошук дублів і злиття ручних та імпортованих транзакцій.

Домен каталогу ARC-01: Гроші. Реліз, з якого модуль у каталозі: PoC.

Модуль нічого не зберігає: «Можливий дубль» знаходиться під час кожного читання з транзакцій простору, якими вони є зараз
(кандидати дає публічний `DuplicateCandidates` модуля transactions). Злиття, «Роз'єднати», «Не дубль» і їхні журнал та
аудит — у модулі transactions (`/v1/transactions/{id}/merge`, `/not-duplicate`), як позначка переказу.

## Вимоги

FIN-03@poc b) (хвиля 2, рядок 16c — серверна частина): п. 12 і бізнес-правило «Можливий дубль» (той самий рахунок, та
сама сума й валюта, дата ± 3 дні; нічого не зливається, не видаляється і не приховується автоматично), п. 18 (приховати
можна лише «Можливий дубль» — перевірка для модуля transactions), п. 10 і AC6 (правило автоматичного злиття банківської
транзакції з ручною: лише єдиний кандидат, ручний і ще не зіставлений; інакше «Можливий дубль») — чисте правило
`decideIncoming`, яке викличе імпорт (IMP-04, рядок 43); IMP-04@poc п. 5 (те саме правило для імпорту). UI «До розбору» —
рядки UI транзакцій.

IMP-04@poc a) (хвиля 2, рядок 43): п. 1–6 — план партії імпорту для кроку застосування (його ще немає; він — наступний
зріз): для кожного рядка файлу один результат — `import`, `repeat` («повтор у файлі» з номером повторення), `duplicate`
(з якою транзакцією збіг), `already-imported` («дубль — уже імпортовано», той самий файл), `merge` (з ручною),
`possible-duplicate` («Можливий дубль» у «До розбору»; також пара імпортованих з різних партій) і `replace` («замінено»:
проведена замість «в обробці» попереднього імпорту того самого знаку, у день «в обробці» або до 10 днів після, допуск min(0,25; 10 % суми проведеної) у валюті рахунку, точні десяткові). Модуль і далі нічого не зберігає.

## Публічний інтерфейс

`index.ts`:

- IMP-04@main-flows AC12 (G5, частина 3): `planImport` додає до результатів `import`/`repeat`/`possible-duplicate` поле `doubtful` (`withDoubts` у `domain/doubtful.ts`: `pairSides` над рядками виписки і наявними транзакціями лише з таблиці чи ручними; поради, без помилки на завеликому вікні); `GET /v1/duplicate-proposals?batchId=` відповідає 404 на чужу чи невідому партію (`batches.known`, `createImportBatchDirectory`) і віддає `reason`/`amountDifference`.
- `duplicateMatchingModule` — опис модуля з маршрутом `GET /v1/duplicate-proposals` (`listDuplicateProposals`, дозвіл
  `household.data.read`, прапорець випуску і ключ функції `transactions.duplicates`; учасник з областю — 404): `items`
  (новіші спочатку; `first` — раніша, `second` — `transactionId`, `accountId`, `amount` зі знаком, `date`), `count`, `more`
  (пошук переглянув свої `CANDIDATES_MAX` = 500 пар). Query `batchId` (uuid) лишає пари, де одна з двох — рядок цієї
  партії імпорту: та сама сумнівна пара видна і в «Можливий дубль», і в «До розбору» (рішення в одному місці закриває
  друге, бо обидва списки читають ті самі живі дані; G5).
- FIN-03@main-flows FR 5: кожен бік пари в `GET /v1/duplicate-proposals` несе необов'язковий `origin`: `{kind:"manual"}`
  або `{kind:"file", fileName, row}`; немає — невідомо (рядок без файлу, файл видалено чи його партія видаляється).
  Пара, де обидва боки — `file`, несе `sameFile` (один файл партії чи два; назви можуть збігатися; id не віддаються).
  Назви дає `batches.fileNames` (`createImportBatchDirectory` модуля import-sessions); без нього назв немає.
- IMP-18@import FR 4: `planBatch` спершу звіряє ідентифікатор операції банку (`operationKey` — SHA-256 обрізаного тексту,
  експортується з `index.ts`): той самий ідентифікатор і та сама сума у валюті — дубль; інша сума — рядок пишеться з
  сумнівною парою `amount`; різні ідентифікатори — різні операції навіть з однаковим ключем; бік без ідентифікатора —
  за ключем.
- G5 частина 2: `planBatch` бере транзакцію лише з таблиці (імпортовану з відбитком, не приховану, не злиту, не переказ) партнером рядка виписки у вікні ± 3 дні — єдиний кандидат дає `merge`, кілька — «Можливий дубль». Запис — у модулі transactions (`mergeInto`, `POST /v1/import/sheet-decisions`).
- G5, лише читання, дозвіл `household.data.write`, ключ `data.import`, область → 404, глядач → 403: `POST /v1/import/bank-merge-plan`
  (`planImportBankMerge`: `auto` — однозначні пари виписка↔таблиця/ручна; `doubtful` — з причиною `date`/`amount`/`ambiguous`/
  `refund`/`transfer`, типово «Лишити обидві»; `unpaired`) і `POST /v1/import/sheet-comparison` (`planImportSheetComparison`:
  нові / змінені / без змін / відсутні рядки таблиці, лічильники, типові «Взяти»; кожен рядок несе новий відбиток `fingerprint` для рішення «Взяти», G19 частина 2). Службові: `planBankMerge`, `planSheetReimport`,
  `SheetPlanDeps` (`importCandidates` — сторінкове читання transactions), `fingerprintRows`/`sheetFingerprint`/`parseFingerprint`/`fingerprintForAccount`
  (відбиток рядка таблиці `s1:…`, IMP-18), `pairSides`, `compareSheet`, `defaultTake`; `KnownTransaction.sheet` / `isSheetOnly` —
  рядок лише з таблиці не є ключовим дублем виписки (її пара — через план злиття).
- `createDuplicateMatchingServices({ candidates })` → `DuplicateMatchingServices` (`src/api.ts` → `ctx.services`; `main.ts`):
  `createDuplicateCandidates` модуля transactions.
- `createDuplicateCheck()` → `DuplicateCheck` модуля transactions (`windowDays` і `isPossibleDuplicate(pairs)`): правило,
  за яким модуль transactions у транзакції зміни вирішує, чи транзакція зараз «Можливий дубль» (FIN-03 п. 18).
- `planImport({ candidates }, householdId, { batchId, accountId, rows, sameFileAppliedIn, creditCard? })` → `RowOutcome[]`
  (`creditCard` — рахунок виду «кредитна картка»: залишок після операції збігається й за модулем, обидві основи IMP-05 п. 6;
  інакше лише за значенням)
  (IMP-04 п. 1–6): читає транзакції рахунку у вікні дат рядків ± 10 днів через публічний `ImportCandidates` модуля
  transactions сторінками по `PLAN_PAGE` (1 000) за індексом рахунку й дати; понад `PLAN_EXISTING_MAX` (50 000) —
  `PlanTooLargeError`; з `sameFileAppliedIn` (import-sessions `sameFileApplied`) нічого не читає. Виняток — рядки зі згодою «імпортувати все одно» (IMP-05@main-flows п. 12): їх планує з рештою звичайних як файл іншого вмісту, і рядок тримає транзакцію, записану з нього самого (`sameFileIds` — файли тієї партії з тим самим вмістом). Нічого не пише.
  Викликає крок застосування import-sessions у транзакції запису transactions (кандидати бачать уже записані рядки партії).
  Рядки з `sheetFingerprint` (файл-таблиця, IMP-04@main-flows FR 3) спершу порівнює `compareSheet` з відомими рядками таблиці
  рахунку (`isKnownSheetRow`: імпортовані з відбитком, не приховані, не злиті): «без змін» і «змінені» стають `duplicate` з
  транзакцією, яку тримають (нічого не пишуть; «Взяти» значення таблиці — рішення `sheet-decisions`), «нові» йдуть звичайним
  планом.
- `compareTableRows(deps, householdId, { accountId, rows[{row, date, sheetFingerprint}] })` → `SheetComparison & { known }`
  (`application/sheet-plans.ts`): те саме порівняння для показу в «Перевірці» (import-sessions `GET …/comparison`); `known` —
  скільки відомих рядків таблиці на рахунку (0 — таблицю ще не імпортували). Тести:
  `application/imp04-reimport-compare.test.ts`.
- `planBatch(input)` — те саме правило, чисте (`domain/import-plan.ts`; порядок кроків — у його коментарі),
  `duplicateKey`, `duplicateKeys` (ще й тексти колишньої маски), `normalizeDescription` (NFKC, нижній регістр, один пробіл, обрізано), `planWindow`, `outcomeCounts`,
  `ROW_OUTCOMES`, `REPLACE_WINDOW_DAYS` (10), `REPLACE_TOLERANCE` («0.25», межа допуску), `REPLACE_TOLERANCE_SHARE` («0.1»), `replaceTolerance(posted)`; типи `IncomingRow`, `KnownTransaction`,
  `PlanInput`, `RowOutcome`, `RowOutcomeKind`. `duplicate` з `merge: true` — збіг ключа з ручною, ще ні з чим не
  зіставленою (показана, проведена, не переказ): крок застосування записує рядок і зливає ручну в нього (#637 п. 6,
  #658); `KnownTransaction.merged` — злита в іншу (імпортована: замінена очікувана): збіг ключа свого рядка, але
  ніколи не кандидат злиття чи заміни.
- `isPossibleDuplicate(a, b)`, `decideIncoming(incoming, existing)` → `merge` / `possible-duplicate` / `new`,
  `MATCH_WINDOW_DAYS` (3); типи `DuplicateSide`, `ExistingTransaction`, `IncomingDecision` (`domain/matching.ts`).

## Залежності

Шар: subject. Модулі: transactions (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `duplicate_matching`; міграції — `adapters/db/migrations/NNNN_slug.sql`. Таблиць поки немає: пари «Не дубль» —
у `transactions.duplicate_dismissals` (їх читають пошук і список у SQL модуля transactions).
- FIN-03@main-flows FR 5 (G19, частина 2): обидві сторони пари в `GET /v1/duplicate-proposals` несуть `counterparty` і `description` (з `transactions`, у межах простору; пусті — `null`).
- IMP-01@engine FR 3: `completes(posted, pending)` — вікно й допуск FR 6 окремою функцією; повернення пропущених рядків не записує «в обробці», чий проведений уже є.
