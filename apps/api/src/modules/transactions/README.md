# Модуль transactions

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-31

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Облік транзакцій: запис, розбиття, атрибути, нотатки, приховування.

Домен каталогу ARC-01: Гроші. Реліз, з якого модуль у каталозі: PoC.

Грошей модуль не зберігає окремо від журналу: кожна транзакція — одна подія `transaction` журналу (джерело
`transactions` / ідентифікатор транзакції) на рахунку журналу субрахунку її валюти; залишок рахунку — сума проводок
(FIN-03 п. 2, 3; FIN-04). Тут — те, чого в журналі бути не може (ARC-11: без вільного тексту): контрагент і опис, а
також сума, дата й рахунок для списку.

## Вимоги

BUD-01@poc (імпорт, AC1, AC9–AC11): застосування виписки пише `bank_category` (категорія банку як у файлі, замасковані номери, 1 рядок до 100 символів) і `mcc` (4 цифри) у `transactions` (`0019_bank_category.sql`, лише розширення); `ruleInputsOf` віддає їх модулю categorization (`bankCategory`, `mcc`).

FIN-03@poc a) (хвиля 2, рядок 15 — серверна частина): п. 1 (створення; форма — UI), 2 (сума зі знаком у валюті рахунку,
залишок одразу), 3 (одна подія журналу; дохід і витрата; покупка на кредитній картці збільшує борг), 13 і 22 (список на
рушії DAT-01: пошук, сортування, фільтри «Рахунки», «Період», «Тип», «Сума», «Мерчант» — як контрагент; сторінки 25 / 50 /
100; підсумки надходжень, списань і різниці у валюті профілю за курсом дати кожної транзакції), 16 (видалення ручної —
сторно), 20 (аудит кожної зміни), 24 (стан «Проведена»), 29 (дата не пізніше сьогодні), 32 (рахунок обов'язковий); AC1,
AC7, AC10–AC14, AC21 (серверна частина), граничний випадок 2.

FIN-03@poc b) (хвиля 2, рядок 16a — серверна частина): п. 4 і 24 («Очікує» без запису журналу до проведення; заміна
банківською проведеною — з імпортом), 16 і 17 (приховування й показ знову; проводка лишається), 22 (фільтри «Стан»:
`status`, `split`, `hidden`), 23 (частини розділення по порядку — перша для колонки «Категорія»), 28 («Статус»);
BUD-01@poc п. 6 і AC3, BUD-13@poc п. 6, 8, AC2 (серверна частина), AC3 (серверна частина), AC5, AC7, AC8 (частки),
граничний випадок 2 — розділення за категоріями і на кілька місяців. Далі: категорія (BUD-01 b, рядок 20), дублі
(`duplicate-matching`, рядок 16c), приховування імпортованої замість видалення і видалених банком (AC9, п. 17 — з
імпортом), коригування, масові дії (рядок 17), UI (рядки 115–117).

FIN-03@poc b) (хвиля 2, рядок 16b — серверна частина): п. 7 (позначка «Переказ»: ні дохід, ні витрата; видно на обох
рахунках), 8 (комісія в одній валюті — власна подія списання; дві валюти — `fx-transfer` через «Валютна різниця» за
курсом дати), 9 (зняти позначку), 18 (сторону переказу не приховати й не розділити), 22 (фільтр «Стан: переказ»), 23
(позначка в рядку), 27 («Позначити як переказ»), граничний випадок 1; AC3. Пропозиції (п. 5, 6) — модуль
`transfer-matching`. Категорія «Комісії банку» комісії — з категоризацією (рядок 20); кредитний платіж (п. 14, AC20) — далі.

FIN-03@poc b) (хвиля 2, рядок 16c — серверна частина): п. 11 (злиття: та, що лишається, зберігає свої поля; дубль
прихований і без власної події журналу; «Об'єднано», «Роз'єднати»), 12 («Об'єднати» і «Не дубль» — пара більше не
позначається), 18 (приховати можна лише «Можливий дубль»; переказ — ні), 27 («Об'єднати з іншою»), граничний випадок 4.
Пошук «Можливий дубль» і правило автоматичного злиття (п. 10, AC6) — модуль `duplicate-matching`. Злиття з банківською
транзакцією (поля банку за п. 11, AC5) — з імпортом (IMP-04, рядок 43); фільтр «Стан: можливий дубль» і бейдж — далі.

BUD-13@poc a) (хвиля 2, рядок 21 — серверна частина): п. 1 («Нотатка» до 2 000 символів, «Теги»), 2 (теги простору без
урахування регістру, до 60 символів і 20 на транзакцію; перейменування на наявний — об'єднання; видалення з кількістю;
фільтр «Теги»; масова дія «Додати теги»), 3 і 4 (прапорців і вкладень немає), 5 (атрибути в деталі й рядку; фільтри тегу,
мерчанта — `counterparty`, і розділення), 9 («Вибрано N · Сума ±X €»), аудит змін атрибутів; AC1, AC4 і AC9 (серверна
частина), AC6, AC7, граничні випадки 1, 5, 6. Далі: калькулятор і стислий розклад (п. 7, граничний випадок 3), «Схожі
транзакції» (п. 10) — UI, рядок 117; повторний імпорт (граничний випадок 4) — з імпортом.

BUD-12@poc a) (хвиля 2, рядок 24 — серверна частина): п. 2 (черга «До розбору» — список із `review.eq:queued` від
найстаріших, лічильник), 4 і 7 («Підтвердити» з перевіркою версії; автор і час — у журналі аудиту), 5 («Пропустити» —
без змін на сервері), 6 («Відмінити» підтвердження), 8 (ручні транзакції в чергу не потрапляють), 10 (одна черга
простору), 12 і 14 (масова дія «Підтвердити категорії», групою — за ідентифікаторами); AC1, AC3, AC10 (серверна частина),
AC2, AC5–AC7, AC9, граничний випадок 2. Далі: постановка в чергу імпортом, зокрема «Можливий дубль» і повернення з
«потребує перегляду» (п. 9 — з імпортом; п. 8, AC4 і граничні випадки 1, 3 — зроблено: імпортована проведена транзакція, що замінила «Очікує», у черзі, а розділення «Очікує» переходить на неї з позначкою `needsReview`, якщо банк змінив суму), режим «Мерчанти» — групи черги за мерчантом у модулі `merchants`
(`TransactionTexts`), UI (рядок 121).

BUD-11@poc (хвиля 2, рядок 144): п. 3, AC4, граничний випадок 1 — перевірка «Схожа витрата вже є» (`GET
/v1/transactions/similar`); решту пунктів зрізу виконують наявні маршрути (форма «Нова транзакція», імпорт і злиття
IMP-04, «Оновити залишок» модуля accounts), тести — у «Перевіряється» BUD-11.

NFR-05@import п. 7, частина імпортованих записів (хвиля 6, рядок 6; рішення власника 2026-12-04): імпортований запис має
зовнішній ідентифікатор (`external_id`), джерело (`source`, партія, файл, рядок) і дату імпорту (`created_at`); зміна людиною
(«Змінити», атрибути, «Одноразова витрата», розділення) додає змінені поля до `manual_fields` (`application/manual-fields.ts`).
Повторне застосування партії не створює дубля (унікальний ключ рядка) і нічого не змінює; проведена банком транзакція, що
замінює «Очікує», бере з неї змінені людиною контрагента, опис, нотатку, теги, «Одноразову витрату» (розділення — як і
раніше); сума, дата й рахунок — банку. Через API поля поки не показуються.

## Публічний інтерфейс

`index.ts`:

- `transactionsModule` — опис модуля з маршрутами (прапорець випуску і ключ функції `transactions.manual`, потребує
  `accounts.manual`; простір — лише сесії; транзакція чи рахунок іншого простору — як неіснуючі):
  - `POST /v1/transactions` (`createTransaction`, дозвіл `household.data.write`, `Idempotency-Key`) — `accountId`,
    `amount` (`amount` — десяткове зі знаком, не 0, не більше знаків, ніж у валюти; `currency` — валюта рахунку або
    субрахунку мультивалютного), `date` (не пізніше наступного дня після сьогодні — запас в один день, FR 29; київська дата; 1900-01-01 і пізніше), `counterparty` (1–200,
    один рядок), `description` (до 1 000). Невідомий рахунок чи рахунок іншого простору — 400 `accountId: not_found`;
    інша валюта — 400 `amount.currency: currency_mismatch` («Валюта не відповідає рахунку»); дата пізніша за наступний день — 400
    `date: date_in_future`; закритий рахунок — 409 `ACCOUNT_CLOSED`; `status` — `posted` (за замовчуванням) або `pending`
    (лише з прапорцем `transactions.states`, інакше 400 `status: invalid`). → 201 транзакція.
  - `GET /v1/transactions/{transactionId}` (`getTransaction`, `household.data.read`) — `id`, `accountId`, `amount`,
    `type` (`income` / `expense`), `date`, `counterparty`, `description`, `status` (`posted` / `pending`), `source`
    (`manual`), `hidden`, `split` (`mode` — `categories` / `months`, `needsReview`, `parts` по порядку: `categoryId`,
    `month` — YYYY-MM частки місяця або null, `amount`) або null, `recordedAt` («Дата і час»: час запису). IMP-02@poc
    п. 4 (S-047): `bankDescription` (опис банку як надруковано, замаскований; правка «Опис» його не змінює),
    `balanceAfter`, `importedFrom` (`batchId`, `fileId`, `row`), `originalAmount` (початкова сума й валюта зі знаком
    суми), `exchangeRate` (курс банку), `valueDate` (дата валютування), `bankReference`, `bankFee` (комісія банку всередині суми, додатна; IMP-02 п. 5, #698) — null у введеної вручну й там,
    де виписка їх не має; так само в елементах `GET /v1/transactions`. Лише в просторі транзакції (інший — 404).
  - `GET /v1/transactions/{transactionId}/provenance` (`getTransactionProvenance`, `household.data.read`, не для учасника з
    областю) — NFR-05@main-flows п. 1, AC1: `origin` (`manual`/`imported`), `sources` (`statement` з `externalId` банку,
    `table` з `fingerprint` рядка таблиці — обидва, коли запис злито), `externalId`, `sheetFingerprint`, `importedAt` і
    `manualFields`. Колонка `sheet_fingerprint` (міграція 0024) пишеться під час імпорту (`ImportedRowInput.sheetFingerprint`);
    розрахунок відбитка — IMP-18 п. 1 (не тут). Чужий простір — 404.
  - `PATCH /v1/transactions/{transactionId}` (`updateTransaction`, `household.data.write`) — ті самі поля, кожне
    необов'язкове; `null` чи порожній текст знімає контрагента чи опис. Зміна рахунку, суми чи дати — `correct` журналу
    (сторно і новий запис); лише тексти — без запису журналу; без змін — нічого. `status`: `pending` сторнує запис,
    `posted` проводить знову. Зміна суми розділеної — розділення лишається з `needsReview` (BUD-01 п. 6). Рахунок
    транзакції чи новий закритий — 409 `ACCOUNT_CLOSED`. Знак імпортованої (`source = imported`) — банку: «Витрата» ↔
    «Дохід» лише для введеної вручну, інакше 400 `amount: sign` (FIN-03 п. 37); контрагент (мерчант) і опис імпортованої
    змінюються лише в неї, `bankDescription` — ні.
  - `DELETE /v1/transactions/{transactionId}` (`deleteTransaction`, `household.data.write`) — сторно запису, що діє, і
    видалення рядка; повтор — 404. Імпортовану (`source = imported`) не видаляють, а приховують: запис журналу лишається
    (FIN-03 п. 16, 18, AC9; IMP-04 п. 9); приховану вдруге — без змін; поки імпортована — сторона «Можливого дубля» з
    ручною, 409 `TRANSACTION_NOT_HIDEABLE` (п. 18; «Видалити» ручної лишається видаленням). → 200
    `{ deleted, restorableUntil }`: для ручної — до коли «Відмінити» (зараз + 60 с, `RESTORE_WINDOW_MS`; копія рядка в
    `deleted_transactions`), для прихованої імпортованої — `null` (її повертає `show`) (DS-03@poc AC10).
  - `POST /v1/transactions/{transactionId}/restore` (`restoreTransaction`, `household.data.write`, прапорець
    `transactions.manual`) — «Відмінити» у тості після «Видалити» (DS-03@poc AC10): до `restorableUntil` рядок
    повертається таким, яким був (частини розділення, нотатка, теги, пари «Не дубль» / «Не пара», чия друга транзакція
    є), з наступною версією; запис журналу проводиться знову (передача `create`, в аудиті — поле `restored`). → 200
    транзакція. Після вікна, вдруге, чужого простору або невидаленої — 404 (однакова відповідь); рахунок закрито тим
    часом — 409 `ACCOUNT_CLOSED`; обмежений учасник — 403. Два одночасні — одна 200, друга 404 (блокування копії).
  - `GET /v1/transactions` (`listTransactions`, `household.data.read`) — рушій DAT-01 (`transactionsList`,
    `adapters/db/store.ts`): `filter` (`accountId.eq|in`, `date.gte|lte`, `type.eq:in|out`, `amount.gte|lte` — сума без
    знака, `counterparty.eq|has`, `search.has` — контрагент і опис, `status.eq|in`, `split.eq`, `hidden.eq`, `tag.eq|in` (BUD-13; масив `tag_ids`, `array` рушія), `category.eq|in` (FIN-03 п. 22 «Категорії», «Показати транзакції»
    BUD-01 AC 20: точно названі категорії; нерозділена — за власною категорією через порт `CategoryTransactions`
    модуля categorization (`createTransactionsServices({ categoryTransactions })`, `src/main.ts`; без нього — 500),
    розділена — за частинами; категорія іншого простору — порожня сторінка; понад 20 000 транзакцій на всі фільтри категорії запиту разом (з кожного
    джерела; повторений фільтр читається раз) — 422
    `LIMIT_REACHED`; «Вибрати всі за фільтром» масових дій його ще не приймає); без фільтра
    `hidden` — лише показані), `sort` (`date`, `amount`, `counterparty`; за
    замовчуванням `-date`; у межах дати — час запису, `-date,-recordedAt`), `page`, `pageSize` (25, 50, 100). → `items`, `page`, `pageSize`, `count`, `from`, `to`,
    `summary` (рядок підсумків: `currency` профілю, `income`, `expense`, `difference`: сума без округлення, `converted`, `approximate`,
    `nearestRateCount`, `rateSources` (джерела курсів для підказки «конвертовано»: `ECB`, `NBU`, `EU`; DAT-01@accounts FR 13),
    `partial`, `noRateCount` — `createListTotals` платформи з «сьогодні» простору `today(space)`, від якого рахується давність
    курсу понад 3 календарні дні (DAT-01@accounts FR 14); групи сум рушія за знаком — `bySign`;
    FR 13: поза підсумками — сторони підтвердженого переказу, «Це переказ» і категорія «Переказ», за правилом
    `flowOf` ядра, як у бюджеті: `adapters/http/list-flow.ts`, дерево категорій `categories` і порт
    `categoryTransactions`; повернення — надходження в категорії витрат, порт `categoryOf`, — зменшує `expense`, а не
    додається до `income`, тож з самими поверненнями `expense` додатне). Округлення — лише на екрані:
    до мінорних одиниць валюти, половина до парного (`Money.toDisplayDecimal`).
  - FIN-03@poc FR 43 «пошук прощає одруки»: відповідь списку має `correctedSearch` (null або виправлений запит) — лише
    коли `search.has` разом з іншими фільтрами не знайшов нічого; слова беруться з назв, контрагентів і описів видимих
    транзакцій простору (`hidden` — як у списку), щонайбільше 20 000 різних назв, 20 000 різних описів і 50 000 слів;
    правила — `domain/search-correction.ts`. Запит і слова в журнали не пишуться. Сам `search.has` не змінюється.
  - FIN-03@poc п. 13: кожен елемент списку має `categoryId` — власну категорію транзакції (порт `categoryOf` модуля
    categorization, один запит на сторінку); null — «Без категорії». Категорії частин розділеної — у `split`.
  - FIN-03@accounts п. 13 (Е-2, частина 2): кожен елемент списку (`listedTransactionSchema`) додатково має `merchantName`
    (назва мерчанта за збереженим `merchant_key`, BUD-12 п. 14; об'єднаний — під мерчантом, до якого приєднано; немає
    посилання — null; порт `merchantNames` = merchants `createMerchantNames`), `pairAccount` (`{ id, name }` другого
    рахунку переказу; порт `accountNames` = accounts `createAccountNames`, читає лише в просторі; недоступний — null) і
    `baseAmount` (сума у валюті профілю за курсом дати і правилом підсумків — `ListTotals.each`; точний десятковий, без
    округлення; немає курсу — `amount: null`, `unavailable: "no-rate"`, ніколи 0). Усе — по одному читанню на сторінку.
  - `POST /v1/transactions/{transactionId}/split` (`splitTransaction`, ключ і прапорець `transactions.attributes`,
    потребує `transactions.manual`) — `{ mode: "categories", parts: [{ categoryId, amount }] }` (2–20 частин зі знаком і
    точністю суми, сума точно дорівнює сумі транзакції — інакше 400 `parts: sum_mismatch`; `parts: []` скасовує) або
    `{ mode: "months", startMonth, months (2–60), categoryId }` (рівні частки до копійки до нуля, залишок — в останній).
    Категорія — з дерева простору через `CategoryDirectory` модуля categories (до транзакції модуля): іншого простору,
    невідома, об'єднана чи службова — 400 `…categoryId: not_found`; іншого типу, ніж сума, — `kind_mismatch`. Журнал не
    змінюється. → 200 транзакція.
  - `DELETE /v1/transactions/{transactionId}/split` (`unsplitTransaction`) — «Об'єднати назад».
  - `PATCH /v1/transactions/{transactionId}/attributes` (`setTransactionAttributes`, ключ і прапорець
    `transactions.attributes`) — `note` (до 2 000; null чи порожній знімає) і `tags` (імена, замінюють теги транзакції:
    кожне 1–60 символів, обрізане, один рядок; той самий без урахування регістру — раз; понад 20 — 400 `tags: too_many`;
    тег, якого в просторі немає, створюється). Злитий дубль — 409 `TRANSACTION_MERGED`, закритий рахунок — 409
    `ACCOUNT_CLOSED`. Запис аудиту — `update` з полями `note` (замасковано) і `tags` (ідентифікатори); журнал не змінюється.
    Кожна транзакція має `note` і `tags` (`id`, `name` по порядку) — і в списку.
  - `PUT /v1/transactions/{transactionId}/one-off` (`setTransactionOneOff`, ключ і прапорець `transactions.one-off`,
    потребує `transactions.manual`; BUD-06@poc п. 8, AC4) — `{ oneOff }`: «Одноразова витрата» в деталях транзакції.
    Лише витрата (від'ємна сума; дохід — 400 `oneOff: not_expense`), не сторона переказу (409 `TRANSACTION_IN_TRANSFER`);
    зняти можна завжди; злитий дубль — 409 `TRANSACTION_MERGED`, закритий рахунок — 409 `ACCOUNT_CLOSED`; те саме значення
    — нічого. Запис аудиту — `update` з полем `oneOff` (`true` / null); журнал не змінюється. Кожна транзакція має
    `oneOff` — і в списку (false, поки `transactions.one-off` вимкнено, #685). Зміна, після якої сума не від'ємна, або позначення стороною переказу знімає позначку із записом аудиту (`keepsOneOff`, #685). Позначена лишається у факті свого періоду, а середні (`BudgetTransactions`,
    `GoalTransactions`) її не рахують; злиття ручної в імпортовану переносить позначку.
  - `GET /v1/transaction-tags` (`listTransactionTags`) — теги простору за назвою з `count` (транзакцій із тегом, приховані
    теж: «Тег буде знято з N транзакцій»). `PATCH /v1/transaction-tags/{tagId}` (`renameTransactionTag`) — `{ name }`;
    назва іншого тегу простору (без урахування регістру) — об'єднання: той лишається, кожна транзакція має його раз, цей
    зникає; → 200 тег, що лишився. `DELETE /v1/transaction-tags/{tagId}` (`deleteTransactionTag`) — знімає тег з усіх
    транзакцій → `{ deleted, removed }`. Запис аудиту — сутність `transactions.tag` (назва замаскована; `mergedInto`,
    `transactions` — кількість) через задачу `transactions.tag-audit`; кожна транзакція з тегом отримує нову версію.
  - `POST /v1/transactions/selection-summary` (`summarizeTransactionSelection`, ключ `transactions.manual`) — `{ ids }`
    (1–500): `count`, `sum` у валюті профілю за курсом дати кожної транзакції (`ListTotals`), `convertedCount`,
    `approximate`, `nearestRateCount`, `noRateCount`; транзакції поза простором не рахуються і не згадуються.
  - `POST /v1/transactions/{transactionId}/hide` і `/show` (`hideTransaction`, `showTransaction`; ключ і прапорець
    `transactions.states`) — приховати і показати знову; ручна транзакція, прихована як дубль, знімається з балансу (її
    проводка сторнується, як у злитого дубля), а показана знову — проводиться (FIN-03 п. 17; рішення власника
    2026-11-15, #285 п. 1); проводка імпортованої лишається. Якщо вимкнути `transactions.states`, приховані рядки зникають
    зі списку, а `show` відповідає 404 (#264 п. 9).
  - `POST /v1/transactions/{transactionId}/transfer` (`markTransfer`; прапорець і ключ `transactions.transfers`, потребує
    `transactions.manual`) — `{ counterpartId }`: «Позначити як переказ» і «Підтвердити» пропозиції. Обидві — простору,
    «Проведена», не приховані, не розділені, не в іншому переказі, на двох активних рахунках, одна списання, друга
    зарахування; в одній валюті зарахування не більше за списання (інакше 400 `counterpartId: amount_mismatch`; інші коди
    — `not_found`, `same_account`, `same_direction`, `pending`, `hidden`, `split`, `in_transfer`; IMP-03@import п. 24,
    AC23, AC24: сторони більше ніж 30 календарних днів одна від одної — `counterpartId: too_far_apart`
    (`PAIR_MAX_DAYS`, `domain/transfers.ts`), сторона «Це переказ» — `one_sided_transfer` на її полі; обидві умови
    перевіряються ще раз під блокуванням обох рядків); у двох валютах —
    офіційний курс дати переказу (немає — 400 `rate_unavailable`). Закритий рахунок — 409 `ACCOUNT_CLOSED`; сторона
    змінилася між читанням курсу і зміною — 409 `VERSION_CONFLICT`. → 200 транзакція з `transfer` (`id`, `side` —
    `outflow` / `inflow`, `counterpartId`, `date` — дата ранішої сторони, `fee` — комісія ≤ 0 або null,
    `currencyDifference` — у двох валютах зараховане мінус списання за збереженим офіційним курсом дати, у валюті
    зарахування (від'ємна — втрата, додатна — виграш «Комісії банку»; FIN-03@poc п. 8, рішення власника 2026-11-26, № 11)
    або null, `rate` або null).
  - `POST /v1/transactions/transfers` (`createTransfer`; прапорець і ключ `transactions.transfers`, дозвіл
    `household.data.write`, `Idempotency-Key`) — FIN-03 п. 1, 28 «Переказ між рахунками» однією дією (#437):
    `fromAccountId`, `toAccountId`, `amount` (додатна, у валюті рахунку списання), `received` (необов'язкова, додатна, у
    валюті рахунку зарахування; в одній валюті не більша за `amount` — інакше 400 `received: amount_mismatch`, різниця —
    комісія; без неї — сама сума, у двох валютах — сума за офіційним курсом дати, округлена до парного до копійок
    валюти), `date`, `counterparty`, `description` (на обох сторонах). Обидві сторони «Проведена», пара і дві задачі
    передачі — в одній транзакції модуля, або нічого; журнал — одна подія `transfer` / `fx-transfer` (у двох валютах —
    курс дати, немає — 400 `date: rate_unavailable`). Рахунок іншого простору чи невідомий — 404; той самий —
    400 `toAccountId: same_account`; закритий — 409 `ACCOUNT_CLOSED`; решта полів — як у `createTransaction` (`amount` —
    `sign`, `zero`, `invalid`, `amount.currency` / `received.currency` — `currency_mismatch`, `date`). Запис аудиту —
    `create` кожної сторони з `transfer.side` і `transfer.with`. → 201 `{ outflow, inflow }`.
  - `GET /v1/transactions/transfer-rate?from&to&date[&sent&received]` (`transferQuote`; прапорець `transactions.transfers`,
    дозвіл `household.data.read`, не для обмеженого учасника) — FIN-03@poc п. 36, серверна частина: збережений курс НБУ
    дати через порт `rates` модуля `fx-rates` (1 `from` = `rate` `to`; крос-курс через гривню; найближчий ранній курс —
    `approximate: true`, вихідні — ні; немає курсу — `status: "unavailable"` («Курс недоступний»); та сама валюта —
    `same_currency`) і, з `sent` та `received`, `deviation` `{ percent, exceeds, thresholdPercent }` (поріг 5 % — на
    сервері, рівно 5 % — без попередження). Дата — як FR 29 (не пізніше завтра, інакше 400 `date: date_in_future`).
    Лише читання, без запису і аудиту.
  - `GET /v1/transactions/similar?date&amount&currency&categoryId` (`checkSimilarTransaction`; прапорець
    `transactions.duplicates`, дозвіл `household.data.read`, не для обмеженого учасника — 404) — BUD-11@poc п. 3:
    `{ similar }` — чи є в просторі показана транзакція тієї самої дати, з тією самою сумою зі знаком і валютою і тією
    самою категорією (порт `categoryOf` модуля categorization). Злитий дубль, прихована, сторона переказу, розділена і
    відкочена — не «схожа»; порівнюється не більше 50 транзакцій дня з цією сумою. Форма питає перед збереженням і
    зберігає в будь-якому разі. Помилки — 400 з полем (`date`, `amount`, `currency`), без значення. Лише читання, без
    запису і аудиту.
  - `DELETE /v1/transactions/{transactionId}/transfer` (`unmarkTransfer`) — п. 9: обидві знову дохід і витрата; без
    позначки — нічого.
  - `POST /v1/transactions/{transactionId}/not-transfer` (`dismissTransfer`; той самий прапорець, дозвіл і перевірки
    сторін, що й «Підтвердити») — `{ counterpartId }`: «Не пара» пропозиції (IMP-03 п. 12) — пара більше ніколи не
    кандидат (`TransferCandidates`), навіть після «Роз'єднати»; більше нічого не змінюється. Коди 400 — як у
    `markTransfer` (без `rate_unavailable`); закритий рахунок транзакції — 409 `ACCOUNT_CLOSED`. Повтор — нічого. Запис
    аудиту транзакції, на якій дія, — `notTransferOf` (п. 19).
  - `PUT /v1/transactions/{transactionId}/one-sided-transfer` (`setOneSidedTransfer`; IMP-03 п. 14, 22, рядок 242; той
    самий прапорець і дозвіл) — `{ isTransfer }`: `true` — «Це переказ» (односторонній переказ не входить у бюджет,
    «Подушку безпеки» і пропозиції пар), `false` — «Це не переказ» (позначка знімається і більше не ставиться). Позначена
    системою чи ні (п. 24: без кандидатів). Проведена, показана, не розділена, не злита, не в переказі, не нуль — інакше
    400 (`in: path`, коди `pending`, `hidden`, `split`, `merged`, `in_transfer`, `zero`); закритий рахунок — 409. Журнал не
    змінюється; аудит — `oneSidedTransfer` (до й після) і `oneSidedTransfer.evidence`. Поле `oneSidedTransfer` транзакції
    (`flagged` / `marked` і докази; null — немає або «Це не переказ») — у деталі і в списку. Пара («Підтвердити»,
    «Поєднати в пару») знімає `flagged` і `marked` з обох сторін (AC11).
  - `POST /v1/transactions/{transactionId}/transfer` приймає `feeCategoryId` (IMP-03 п. 21): категорія комісії чи
    валютної різниці пари замість «Комісії банку» — категорія простору, не об'єднана, не службова (інакше 400
    `feeCategoryId: not_found`); перевірка категорії і запис пари — одна одиниця: запис іде під `CategoryDirectory.holding`,
    тож видалення категорії чекає і потім бачить її використаною. `PUT /v1/transactions/{transactionId}/transfer/fee-category` (`setTransferFeeCategory`) —
    `{ categoryId }` (null — знову «Комісії банку») для підтвердженої пари; не сторона пари — 400 `transactionId:
not_transfer`; закритий рахунок — 409; аудит списання — `transfer.feeCategory`; журнал не змінюється. Поле
    `transfer.feeCategoryId`.
  - Сторона переказу: `hide`, `split`, `DELETE` і зміна рахунку, суми, дати чи статусу — 409 `TRANSACTION_IN_TRANSFER`
    (тексти змінюються). Список: фільтр `transfer.eq`, поле `transfer` кожного рядка.
  - `POST /v1/transactions/{transactionId}/merge` (`mergeDuplicate`; прапорець і ключ `transactions.duplicates`, потребує
    `transactions.manual`) — `{ duplicateId }`: «Об'єднати» «Можливого дубля» і «Об'єднати з іншою». Обидві — простору,
    на одному рахунку з тією самою сумою й валютою (дата — будь-яка: вибір користувача), не приховані, не сторони
    переказу, не злиті; у дубля немає злитих у нього (без ланцюжків). Коди 400: `duplicateId` — `not_found`, `invalid`,
    `account_mismatch`, `amount_mismatch`, `hidden`, `in_transfer`, `merged`, `has_duplicates`; `transactionId` —
    `hidden`, `in_transfer`, `merged`. Закритий рахунок — 409 `ACCOUNT_CLOSED`. Дубль стає `hidden` з `mergedInto`,
    його власна подія журналу сторнується; та, що лишається, не змінюється. З ручної та імпортованої лишається
    імпортована, хоч би на якій із двох викликали (п. 11, 17): банківська проводка лишається, ручна злита в неї, а подія
    `transactions.import-merged` в outbox дає їй категорію ручної (модуль categorization); розділену ручну так не
    зливають — 400 `split` на полі ручної. Поки імпортована «Очікує», ручну з нею не зливають (п. 38, рішення власника
    2026-11-28) — 409 `TRANSACTION_PENDING`, нічого не записано. З двох банківських, «Очікує» і «Проведеної», лишається
    «Проведена», хоч би на якій із двох викликали (п. 24). Виклик на «Очікує», що має введене людиною (поля
    `manualFields`, крім статусу, нотатка, теги, «Одноразова витрата», розділення, підтвердження «До розбору», «Це
    переказ» чи «Це не переказ», злиті в неї, а також категорія вручну чи з файлу і зараховане списання — порт
    `enteredElsewhere`, `src/wiring.ts`; списання читається до транзакції злиття, категорія — під блокуванням рядка), — 400 `pending` на `transactionId`, нічого не записано. → 200 та, що
    лишається.
  - `DELETE /v1/transactions/{transactionId}/merge` (`unmergeDuplicate`) — «Роз'єднати»: на дублі — він повертається;
    на тій, що лишається, — усі злиті в неї; кожен знову показаний зі своїми полями й подією журналу. Без злиття — нічого.
    Ручна, повернута з банківської, — подія `transactions.import-unmerged` в outbox: categorization знімає з банківської
    перенесену категорію (п. 11, крайній випадок 4; рішення власника 2026-11-28).
  - IMP-01@engine FR 3: з портом `pendingOutsideBalance` (увімкнено; у складанні вимкнено) банківський рядок «в обробці», від якого від'єднано ручну операцію, стає «Очікує» і виходить із залишку. «Невдала» знімає і рядок з однією злитою ручною операцією: ручна повертається як власна, а відкат партії зливає їх знову.
  - `POST /v1/transactions/{transactionId}/not-duplicate` (`dismissDuplicate`) — `{ counterpartId }`: «Не дубль» (той
    самий рахунок, сума й валюта, обидві не злиті; інакше 400 `counterpartId` — `not_found`, `invalid`,
    `account_mismatch`, `amount_mismatch`, `merged`); пара більше не «Можливий дубль». Повтор — нічого. Прихована
    сторона пари приймається і показується знову (п. 35).
  - Злитий дубль: `PATCH`, `DELETE`, `show`, `hide`, `split` — 409 `TRANSACTION_MERGED`; та, у яку злито, — `DELETE`
    409 `TRANSACTION_MERGED` (спершу «Роз'єднати»), `PATCH` суми (валюти) або рахунку — 409
    `TRANSACTION_HAS_DUPLICATES` (FIN-03 п. 34; клієнт пропонує «Роз'єднати»), решта (дата, тексти, статус) змінюється. Кожна транзакція має `mergedInto` (у яку злито
    або null) і `mergedDuplicates` (злиті в неї — «Об'єднано»).
  - FIN-03@accounts п. 44, крайній випадок 3 (`0029_bank_conflict.sql`): проведений рядок банку замінює «в обробці», у яку
    вже злито записи (`replaces`): вони переходять у проведений (передача `merge`, подія `transactions.import-merged` з
    `supersededId`), а попередня версія банку ховається з `superseded_by_bank` — вона не в `mergedDuplicates`, і
    «Роз'єднати» її не повертає (операція рахувалася б двічі); відкат партії проведеного рядка повертає її разом зі
    злитими в неї. Сума й дата — банку. Якщо людина змінювала суму чи дату (`manual_fields`), а банк дав інші, рядок іде в
    «До розбору» з `bankConflict: { amount, date }` (її значення); «Підтвердити» конфлікт закриває.
  - IMP-18@import FR 4 (`0030_operation_key.sql`): `operation_key` — SHA-256 ідентифікатора операції банку, лише в
    імпортованих транзакцій; `ImportedWrites.save` приймає саме такий відбиток, скасування видалення його повертає,
    `ImportCandidates` віддає його правилу дублів. Жоден зчитувач форматів його ще не заповнює.
  - `POST …/hide` (п. 18): ручна — лише «Можливий дубль» зараз за правилом `duplicate-matching` (`DuplicateCheck`: вікно і
    рішення; пошук — у транзакції зміни під блокуванням дублів простору, тож з двох ручних копій приховується лише одна),
    інакше 409 `TRANSACTION_NOT_HIDEABLE`; імпортована — технічний запис (FIN-03@accounts п. 18), приховується, проводка
    лишається. Сторону
    «Можливого дубля» ручної та імпортованої не приховують жодну — теж 409 `TRANSACTION_NOT_HIDEABLE` (п. 17, 18).
  - Прихована копія без пари (FIN-03 п. 35): `PATCH` суми, рахунку або дати, `DELETE` і «Не дубль» показують знову
    ручну приховану копію, у якої не лишилося пари «Можливий дубль» (і сам змінений рядок, якщо він прихована копія), у
    тій самій транзакції бази, з передачею `show` (проводка повертається). Порядок блокувань: консультативне
    `transactions.duplicates:<простір>` першим (його беруть і `hide`), потім рядки в порядку id.
    Учасник з областю: «Транзакції» закриті політикою видимості за замовчуванням — читання 404, зміни 403 (дозвіл
    `household.data.write`).
  - «До розбору» (BUD-12 a; прапорець випуску і ключ `transactions.review`, потребує `transactions.manual`): черга —
    `GET /v1/transactions?filter=review.eq:queued&sort=date`; кожна транзакція має `review` (`queued` — у черзі,
    `confirmed` — категорію підтверджено, null — ніколи не була в черзі: ручна) і `version`.
    `GET /v1/transaction-review` (`getTransactionReviewCount`) → `{ count, unreviewed }` — лічильник (показані транзакції черги) і сума нерозібраного (BUD-12 п. 15): кожна транзакція за модулем (витрати й надходження додаються без знака), у валюті простору за курсом на дату операції, точно; `unreviewed` має форму підсумку списку (`total`, `partial`, `noRateCount`, …) і `currency`; запис без курсу в суму не входить.
    `POST /v1/transactions/{transactionId}/review/confirm` (`confirmTransactionReview`) і `…/review/reopen`
    (`reopenTransactionReview`, «Відмінити»), тіло `{ version }`: інша версія — 409 `VERSION_CONFLICT` з
    `currentVersion`; ручна (ніколи не в черзі) — 409 `TRANSACTION_NOT_IN_REVIEW`; злитий дубль — 409
    `TRANSACTION_MERGED`; уже підтверджена (у черзі) — нічого. Закритий рахунок не заважає (як і зміні категорії).
    Запис аудиту — `update` з полем `review`; журнал не змінюється. Зміна категорії чи транзакції після підтвердження
    в чергу не повертає.
  - `GET /v1/transactions/{transactionId}/history` (`getTransactionHistory`, `household.data.read`; прапорець і ключ
    `transactions.history`, потребує `transactions.manual`) — «Історія змін» деталі S-047 (FIN-03 п. 27, #439): записи
    журналу аудиту простору (п. 20) сутностей `transactions.transaction` і `categorization.transaction-category` цієї
    транзакції, від найстарішого (`domain/history.ts`), не відтворені з рядка; не більше 500 найновіших (`HISTORY_MAX`), журнал
    читається з `LIMIT`; `truncated: true` — давніші пропущено. → `items`: `id`, `occurredAt` (UTC),
    `actor` — відносно читача (`you`, `member`, `staff`, `system`; ідентифікатора акаунта немає), `channel`, `action`
    (`create` / `update` / `delete`), `changes` (`field`, `before`, `after`, `masked`; замасковані — контрагент, опис,
    нотатка — лише `•••` або null, хай що збережено і як позначено в журналі: маскування за назвою поля; зміни інших записів групового запису відкинуто). Транзакція іншого
    простору, невідома чи видалена — 404, журнал не читається; учасник з областю — 404.
- «Дата» у майбутньому (FR 29, AC29) — за «сьогодні» простору: порт `spaceToday` — `createSpaceTodays` модуля household
  (`today(space)`, ARC-03 FR 7); без нього (тести модуля) — `defaultZoneTodays` household, пояс простору за
  замовчуванням (UTC), не київський.
- `createTransactionsServices({ accounts, ledger, totals, audit, clock, newId, categories?, flags?, rates?, duplicates?, spaceToday? })` →
  `TransactionsServices` — порти маршрутів (`src/api.ts` → `ctx.services`; `main.ts`): `AccountDirectory` модуля
  accounts, `createLedger`, `createListTotals` (платформа) з `officialDatedRates` модуля fx-rates, журнал аудиту (з
  `entriesFor` — і джерело «Історії змін», без нього вона — 500),
  годинник; `CategoryDirectory` модуля categories (без нього «Розділити» — 500), середовище прапорців (без нього
  «Очікує» вимкнено), курси fx-rates (без них перекази — 500) і `DuplicateCheck` модуля duplicate-matching (без нього
  «Приховати транзакцію» — 500). BUD-01 п. 7 (#722 D): `cardPayments?` — `CardPaymentTransfers` модуля transfer-matching
  (за формою, без імпорту модуля): після «Нова транзакція» платіж на кредитну картку з власного рахунку простору стає
  переказом одразу, відповідь — уже з `transfer`; помилка там лишає пару пропозицією (WARN
  `transactions.card_payment_deferred`, лише клас).
- `createTransactionTagBulkActions({ db, accounts, newId })` → `{ targets, actions }` для `createBulkActionsServices`
  (`src/wiring.ts`; DAT-03 п. 2, BUD-13 п. 2): ціль `transaction-tags` (вибір за фільтром списку; поле `tags` — JSON імен
  по порядку; версія — версія транзакції; запис — правилами однієї зміни, без власного аудиту) і дія
  `transactions.add-tags` (`{ tags }`: теги додаються після наявних, той самий раз; усі вже є — «без змін»; понад 20 —
  «невалідний» `tags.too_many`; злитий дубль — `transaction.merged`; закритий рахунок — `account.closed`). Імена в
  груповому аудиті замасковані. «Відмінити» повертає теги за назвами.
- `createReviewConfirmations(db)` → `ReviewConfirmations` (BUD-12 п. 14, п. 6; для «Запам'ятати» модуля categorization):
  `confirmGroup(householdId, merchantKeys, between)` — в одній транзакції блокує рядки черги (`review = 'queued'`, показані,
  не злиті) цих мерчантів за ідентифікатором, ставить `confirmed` і `version + 1`, викликає `between(підтверджені)` до
  коміту (виняток відкочує підтвердження) і повертає `{ id, version }`; `reopen(householdId, items, between)` — повертає в
  чергу (`queued`, `version + 1`) лише ті, що досі `confirmed` на версії, яку лишило підтвердження; решта — `notRestored`.
- `createTransactionOneSidedBulkActions(db, { accounts, ledger, audit, enabled })` → `{ targets, actions }` для
  `createBulkActionsServices` (IMP-03 п. 33): сутність `one-sided-transfers`, дії `transactions.mark-transfer`
  («Це переказ») і `transactions.not-a-transfer` («Це не переказ»), лише за id. Правила — ті самі, що в
  `decideOneSided`; власних записів журналу дія не пише (один груповий запис, DAT-03 п. 11 — `grouped` у передачі).
- `createTransactionPairing(db, { accounts, ledger, audit, newId, rates, inRefundPair })` → `TransactionPairing` (масові дії
  «Пропозицій», IMP-03 п. 32, 33): `facts`, `transferPairs` (підтверджені й «Не пара»), `transferPair` (те саме про одну пару), `join` (кидає, якщо пару тим часом
  відхилили), `unjoin`, `dismiss`, `undismiss`, `block` (щоб система сама не з'єднувала після «Відмінити»). Власних
  записів журналу передача не пише (`grouped`, DAT-03 п. 11).
- `createTransactionReviewBulkActions({ db, flags? })` → `{ targets, actions }` для `createBulkActionsServices`
  (`src/wiring.ts`; BUD-12 п. 12, 14): ціль `transaction-review` (вибір за фільтром списку від найстаріших; поле
  `review`; версія — версія транзакції; запис — правилами однієї зміни, без власного аудиту) і дія
  `transactions.confirm-category` (без параметрів; за прапорцем `transactions.review`): у черзі — підтверджено;
  підтверджена чи ручна — «без змін»; злитий дубль — `transaction.merged`. Груповий запис аудиту; «Відмінити» повертає в
  чергу.
- `createTransactionsErasure(db)` → `TransactionsErasure.eraseHousehold(householdId)` → `{ transactions, idempotencyKeys,
jobs }` (і `import_writes`, `import_voids`, `import_rollbacks`, `deleted_transactions`) — видалення простору (NFR-12@poc п. 3) разом із рядками черги; викликає лише `data-erasure` (крок
  `transactions.records`) перед рахунками і журналом.
- `createTransactionsWorkerQueue(db, { accounts, ledger, audit })` → черга воркера (`src/wiring.ts`, `workerQueues`):
  задачі `transactions.hand-off` (`HAND_OFF_JOB`) зі схеми модуля, з тими самими портами, що в маршрутів, і
  `transactions.erase-deleted` (`ERASE_DELETED_JOB`, `run_after` = `restorable_until`): стирає копію видаленої транзакції
  цієї версії; повтор нічого не стирає (DS-03@poc AC10).
  `transactions.hand-off` обробляється пачками по 25 (NFR-04, `applyHandOffs`): перші події простих рядків (проведена,
  не переказ) пишуться одним `ledger.postMany`, інші (перекази, виправлення, сторно) — по одній, потім записи аудиту;
  числа й ключі ті самі, що й по одній. Пачка лише коли всі її рядки вільні (`FOR UPDATE SKIP LOCKED`), тому не чекає на
  запит користувача чи стирання; інакше задачі виконуються по одній.
- `createTransactionsHandOffRecovery(db, households, now)` → `{ run() }` — щоденна задача планувальника
  `transactions.hand-off-recovery` (до очищення черги): стирає копії видалених транзакцій, чиє вікно минуло; невдалі
  (`dead`) задачі передачі, аудиту тегів (`transactions.tag-audit`) і стирання копій повертаються в чергу; подія логу
  `transactions.hand_off_requeued` (WARN), якщо хоч одна повернулася.
- `createTransactionPendingPostings(db, { accounts, ledger, audit })` → `PendingPostings` модуля accounts (FIN-01@poc
  граничний випадок 4): перед закриттям рахунку незавершені (`queued`, `running`, `dead`) задачі `transactions.hand-off`,
  що ще можуть змінити його гроші (транзакція на рахунку зараз; на ньому до зміни — видалення чи переміщення, поле
  аудиту `accountId`; сторона переказу, друга сторона якого на рахунку), виконуються одразу тим самим кроком, що й у
  воркера (ідемпотентно, рядок під блокуванням), до 100 за раз; `false`, якщо хоч одна не вдалася чи їх більше (подія логу
  `transactions.hand_off_deferred`, WARN) — закриття відмовляє. Лише рядки простору (`inHousehold`).
- `createTransactionCategoryUsage(db)` → `CategoryUsage` модуля categories (BUD-01@poc п. 12): які з даних категорій
  мають частини розділених транзакцій простору (будь-яких, прихованих теж). Лише читання; з'єднує `src/main.ts`. Його
  `transactions(householdId, categoryId)` (BUD-02@poc п. 23) — скільки розділених транзакцій простору (не відкочених)
  мають частину з категорією; одна транзакція — один раз.
- `createTransactionLookup(db)` → `TransactionLookup` для `categorization` (BUD-01 b; DAT-03 п. 1, 2; #272 п. 1), лише
  читання: `facts(householdId, ids)` — чи є транзакція (приховані теж), чи вона сторона переказу, розділена, злитий
  дубль; `holding(householdId, ids, run)` (рішення 9 #674) — `run` із тими самими фактами, поки рядки тримаються
  FOR SHARE у транзакції модуля (до кінця `run`): зміна категорії не перетинається з відкатом партії (відкат чекає на
  `run`, або `run` після відкату бачить рядки відсутніми); `select(householdId, filter, excluded, limit)` — «Вибрати всі M за фільтром» на рушії списку «Транзакції»
  (`transactionsList.ids`; без фільтра `hidden` — лише показані; невідомий фільтр — `invalid`).
- `fromGoal` (BUD-06@poc п. 9): у кожній транзакції списку й картки — витрату списано з цілі («Витратити з цілі», BUD-05@poc п. 8); `createTransactionsServices({ goalSpends })` — `GoalSpends` модуля `goals` за формою (без імпорту); без нього — завжди false. Веб показує позначку «з цілі» біля контрагента (`TransactionRow`, `fromGoal`).
- `createGoalTransactions(db, { oneOffEnabled? })` → `GoalTransactions` для `goals` (BUD-05@poc п. 8, 10; #553, #559), лише читання:
  `countedInWindow(householdId, from, to)` — транзакції простору, які рахує період бюджету, за вікно дат (як
  `budgetRows`, без фільтра рахунків): показані, «Очікує» теж, без злитих дублів і сторін переказу; сума зі знаком, у
  розділених — частини (категорія, сума, місяць); `oneOff` — «Одноразова витрата» (BUD-06@poc п. 8; false, поки
  `transactions.one-off` вимкнено, `createGoalTransactions(db, { oneOffEnabled })`);
  `countedLastDate(householdId, until)` — дата останньої такої транзакції до `until` включно (за власною датою; null —
  немає); `spendCandidates(householdId,
{ accountId, currency, excluded, search, after, limit })` — вихідні «Проведена» показані транзакції у валюті, не
  сторони переказу й не злиті, на рахунку (null — будь-якому), крім `excluded`, з пошуком (`%`, `_` — буквально);
  найновіші спершу (дата, час запису, id) після `after`, не більше `limit`, і `count` — усього без `after`.
- `createTransactionTexts(db)` → `TransactionTexts` для `merchants` (BUD-14 a), лише читання: `counterparties(householdId,
ids)` — контрагент кожної наявної транзакції (приховані теж; null — немає); `counterpartyCounts(householdId)` — кожен
  різний контрагент показаних транзакцій простору і їхня кількість. BUD-12 FR 14–16 (режим «Мерчанти» черги, модуль
  `merchants`): `reviewQueueSlices(householdId, limit)` — черга (показані з `review = 'queued'`, як у лічильника),
  порахована й підсумована в SQL за збереженим мерчантом (`merchant_key`) і валютою (сума — точний NUMERIC текстом), від
  найстаріших, не більше `limit`, `more`; `reviewQueueMembers(householdId, { merchantKeys, none, after, limit })` —
  транзакції черги цих мерчантів (`none` — і без мерчанта): `id`, `merchantKey`, за ідентифікатором після `after`,
  `more`; `reviewQueueTexts(householdId, { merchantKeys, none })` — різні оригінальні описи цих транзакцій з
  кількістю і джерелом мерчанта. Мерчант визначається під час імпорту з контрагента, інакше з опису банку
  (`normalizeDescription` модуля merchants) і зберігається на транзакції (`merchant_key`, `merchant_source`,
  `0023_merchant.sql`); рядок без нього (до міграції, введений вручну, зі зміненим контрагентом) дозаповнюється під час
  першого читання черги простору (`backfillMerchants`, ідемпотентно).
- `createTransactionRuleInputs(db)` → `TransactionRuleInputs` для правил категорій `categorization` (BUD-14 b1), лише
  читання: `around(householdId, rows, days, limit)` — для кожного з рядків (одним запитом на всі) імпортовані витрати того самого рахунку поруч із його датою (без прихованих, переказів і злитих; BUD-14@main-flows FR 11); `inputs(householdId, ids)` — рахунок, сума зі знаком і валюта, дата, контрагент, текст виписки `bankDescription` (імпортованої; «Опис» правила читає його разом із контрагентом, BUD-21 п. 9) `tableTransfer` і `tags` (назви тегів за порядком; BUD-21@main-flows п. 5) і `eligible` (показана, не
  сторона переказу, не розділена, не злита) кожної наявної транзакції; `tableTransfers(householdId, after, limit)` — ідентифікатори рядків, позначених переказом таблиці (показані, не розділені, не злиті), сторінками за ідентифікатором; `candidates(householdId, limit)` — такі
  транзакції від новішої (дата, потім ідентифікатор), не більше `limit`, і `more`. `transactionCreated` — подія.
- `createTransactionRuleTags({ db, accounts, newId, flags? })` → `TransactionRuleTags` для правил категорій
  `categorization` (BUD-14 b2, п. 5, 7, 9; за прапорцем `transactions.attributes`, без нього — `refused`): `check(names)`;
  `addTags(householdId, id, names, actorAccountId | null)` — теги правила після власних, той самий раз, тег створюється за
  потреби; правилами однієї зміни атрибутів (злитий дубль, закритий рахунок, понад 20 — `refused`) з передачею (запис
  аудиту `update` з `tags`; `actorAccountId` null — система: нова транзакція) → `changed` (назви до й після) /
  `unchanged` / `refused`; `restoreTags(householdId, id, expected, next, actorAccountId)` — «Відмінити» запуску: `next`,
  лише якщо теги досі `expected` (за ключем і порядком), або, з `again` (намір відміни ще бачив `expected`), вже `next` (повтор після відкату, #504) →
  `restored` / `changed`; `tagsOf(householdId, ids)` — назви тегів записів за порядком (лише читання, намір запуску, #504);
  `tagKey(name)` — ключ порівняння назв тегів. Кожен виклик — окрема транзакція модуля.
  `TransactionHandOff.actorAccountId` може бути null (система; запис аудиту — `system`).
- `createBudgetTransactions(db, { oneOffEnabled?, feeCategory? })` → `BudgetTransactions` для `budget` і `cashflow`, лише читання:
  `inPeriod` (транзакції рахунків за датами з частинами і `oneOff` — «Одноразова витрата», BUD-06@poc п. 8; false, поки
  `transactions.one-off` вимкнено для простору; без `oneOffEnabled` — позначки діють; FIN-03@poc п. 8, AC31 — з
  `feeCategory` («Комісії банку» простору, main.ts) ще по рядку на кожен позначений переказ дат із комісією (рахунок
  списання) чи валютною різницею (рахунок зарахування) на цих рахунках: `id` переказу, одна частина в «Комісії банку»,
  дата переказу; самі сторони переказу не входять) і `firstDate(householdId, accountIds)` — дата першої транзакції, яку рахує бюджет
  (BUD-06@poc п. 4, 5: початок історії), null — немає; `lastDate(householdId, accountIds, until)` — дата останньої
  такої транзакції до `until` включно (BUD-02 п. 2: звідки майстер бюджету шукає назад), null — немає.
- `createCashflowMovements(db)` → `CashflowMovements` для `cashflow` (BUD-08@poc п. 5–7), лише читання: `transfers(householdId,
from, to)` — позначені перекази між власними рахунками, чия показана вихідна сторона датована в ці дати (обидві
  сторони: рахунок, сума зі знаком, дата); `operations(householdId, accountIds, from, to)` (з `fromAccountId` — рахунок-відправник, коли це вхідна сторона переказу; #656) — показані транзакції рахунків
  (кредитів) за датами, сторони переказу теж, без злитих дублів, з джерелом (`manual`, `imported`), найстаріші спершу.
- `createAccountPayments(db)` → `AccountPayments` для `budget` (#567, BUD-03 п. 5), лише читання: `paidIn(householdId,
accountIds, from, to)` — рахунки (кредити), на які в ці дати надійшла показана транзакція з додатною сумою (сторона
  переказу теж; без злитих дублів); `totalsIn(householdId, accountIds, from, to)` — точні суми цих самих надходжень
  за рахунком і валютою.
- `createAccountInflows(db)` → `AccountInflows` для `recurring` (BUD-07 п. 16), лише читання: `inflows(householdId,
accountIds, from, to)` — ті самі надходження (`accountId`, `transactionId`, `date`), від найстаршого; не більше 5 000
  найновіших (індекс `transactions_by_account`).
- `createTransactionHistory(db)` → `TransactionHistory` для `recurring` (BUD-07 a1), лише читання: `charges(householdId,
{ from, to, limit })` — показані транзакції простору з контрагентом за період (обидві дати включно), не сторони переказу
  і не злиті, будь-якого стану, від новішої, не більше `limit`; сума зі знаком у валюті транзакції. Для серій «з історії»:
  `breaks(householdId, { to, gapDays, limit })` — перерви в операціях кожного рахунку (усі незлиті, також приховані й
  сторони переказів), `chargesInWindows(householdId, { windows, limit })` — те саме, що `charges`, у періодах окремих
  рахунків, `hasTransactions(householdId, { from, to })` — чи є показані транзакції, не сторони переказу.
- `createTransferCandidates(db)` → `TransferCandidates.candidatePairs(householdId, { windowDays, sameCurrencyMinShare,
limit, ids? })` (`ids` — лише пари з однією з цих транзакцій на боці, NFR-04) — пари-кандидати для `transfer-matching`: два рахунки або (IMP-03 п. 2, обмін валют) два гаманці одного
  рахунку у двох валютах (лише читання; правило вирішує той модуль). «Позначити як переказ» / «Підтвердити»
  (`POST /v1/transactions/{id}/transfer`) так само приймає обмін між гаманцями одного рахунку; один гаманець —
  `same_account`. Пари «Не пара» (IMP-03 п. 12) серед кандидатів не бувають.
  `TransferCandidates.counterpartsOf(householdId, transactionId, { windowDays, amountShare, limit })` (IMP-03 п. 24,
  «Позначити як переказ») — обрана транзакція простору (`chosen`: сторона, стан, прихована, розділена, у переказі; null —
  немає) і вільні транзакції протилежного напрямку на іншому рахунку (або в іншій валюті того самого) в межах
  `windowDays` до або після, у тій самій валюті зарахування не більше за списання і менше за нього щонайбільше на `amountShare` суми списання, хоч яку сторону обрано (рішення власника 2026-11-28: від зарахування 2 000,00 EUR — списання 2 000,00–2 105,26 EUR), в іншій — будь-яка сума; з
  `counterparty` і `description`; за днями між ними, потім різницею сум; до `limit`. Пари «Не пара» тут лишаються
  (лише читання).
- `TransferCandidates.manualSides(householdId, { direction, from?, to?, accountIds?, amountFrom?, amountTo?,
amountCurrency?, search?, exclude, limit })` (IMP-03@import п. 24, AC24; `adapters/db/pair-reads.ts`, лише читання) —
  вільні транзакції одного напрямку, не «Це переказ», з текстами, без `exclude`; новіші спочатку, до `limit`.
- `TransferCandidates.singles(householdId, limit, after?, markers?)` (`markers` (`SinglesMarkers`, уривки слів у нижньому регістрі) — лише рядки з позначкою таблиці, надходження з уривком `cardPayment` або з уривками і `transfer`, і `ownAccount`; шукає в `counterparty`, описі та описі банку без урахування регістру через ICU, NFR-04; `after` — `{ date, id }` останнього рядка попередньої сторінки, keyset), `.oneSided(householdId, limit)`, `.confirmed(householdId, limit)`
  (IMP-03 п. 14, 15, 18; `adapters/db/pair-reads.ts`, лише читання) — вільні транзакції без стану одностороннього
  переказу з текстами (опис банку теж) для перевірки transfer-matching; позначені й «Це переказ» односторонні, що ще
  вільні; підтверджені пари з комісією чи різницею і `feeCategoryId`. Новіші спочатку, до `limit`, з `count`.
- `TransferCandidates.pairingTexts(householdId, ids)` (IMP-03 п. 15, BUD-01 п. 7, #731; лише читання) — тексти транзакцій
  `ids` простору (контрагент; опис з описом банку) для перевірки transfer-matching, чи зарахування картки читається як
  погашення. Id поза простором немає у відповіді.
- `createOneSidedFlagging(db, { accounts, ledger, audit })` → `OneSidedFlagging.flag(householdId, actorAccountId, items)`
  (IMP-03 п. 14, 15) — позначка системи «односторонній переказ» з доказами кожній із `items`, що ще вільна і ніколи не мала
  стану («Це не переказ» — ніколи знову): версія рядка, передача й аудит від імені `actorAccountId` (null — системи:
  правило «категорія „Переказ“» модуля categorization на новій транзакції, доказ `category-rule`, BUD-21@poc п. 16).
  Повертає кількість.
- `createTransferMarking(db, { accounts, ledger, audit, newId, rates })` → `TransferMarking.mark(householdId,
actorAccountId, outflowId, inflowId)` (BUD-01@poc п. 7, AC4; #722 D) — «Позначити як переказ» пари для
  `transfer-matching` (платіж на кредитну картку): та сама дія, що й маршрут (`markTransfer`: блокування обох рядків і
  грошей рахунків, подія переказу в журналі, аудит кожної сторони від імені `actorAccountId`), передачі одразу; `true` —
  позначено, `false` — відмова (сторона змінилась, уже в переказі, інший простір, закритий рахунок, немає курсу), нічого
  не змінено.
- IMP-03@poc п. 26–29 «Очевидна пара» (для transfer-matching; міграція `0031_obvious_pairs.sql`: `transfers.joined_by_system`,
  `joined_batch_id`, таблиця `transfer_unpairs`): `TransferMarking.join(householdId, outflowId, inflowId, { batchId, allows })`
  — та сама дія, що `markTransfer`, від імені системи, з `allows` під блокуванням рядків; `false` — нічого не змінено.
  `TransferMarking.holding(householdId, ids, work)` тримає два рядки, поки `work` пише пару повернення. «Роз'єднати»
  запам'ятовує пару. `TransferCandidates.obviousFacts`, `joinedCount`; `candidatePairs({ includeRefused })` віддає і відхилені
  («Не пара», роз'єднані) з `refused: true`.
- `createTransactionMergeTransactions(db, { accounts, ledger, audit })` → `MergeTransactions` (модуля accounts; FIN-12@poc
  п. 12, AC8, ГВ2): `move` — усі транзакції рахунку, що зливається, на субрахунок тієї самої валюти рахунку, що лишається,
  під замками обох рахунків і рядків; дубль (та сама дата, сума й опис) об'єднується в наявну (`merge`), переказ на
  третій рахунок переноситься (подію виправляє передача витрати), переказ між двома рахунками перестає бути переказом
  (`untransfer`, рішення власника 2026-11-28, 2 а); передачі — одразу, інакше воркер; ідемпотентно. `internalTransfers`
  — скільки переказів між двома рахунками (попередження відповіді).
- `createDuplicateCandidates(db)` → `DuplicateCandidates.candidatePairs(householdId, { windowDays, limit })` — пари
  можливих дублів для `duplicate-matching`: показані,
  на одному рахунку, та сама сума й валюта, у межах `windowDays`, не сторони переказу, не «Не дубль»; `first` — раніша
  (лише читання; правило вирішує той модуль).
- `createImportOrigins(db)` → `ImportOrigins.originOf(householdId, transactionId)` (ENG-07@engine FR 6): джерело
  (`manual`/`imported`), партія, файл і рядок операції; `null` — такої операції немає (чужа чи відкочена). Лише читання,
  для походження в import-sessions.
- `ImportBatchTransactions.createdUndispatched(householdId, ids)` (IMP-08@main-flows п. 14; лише читання): які з `ids` ще
  мають у outbox нерозданий `transactions.created`; питати раніше за задачі споживача.
- `createImportBatchTransactions(db)` → `ImportBatchTransactions.page(householdId, { batchId, limit, after? })` (IMP-08@poc
  п. 11, AC7; для import-sessions): ідентифікатори транзакцій застосованої партії, про категорію яких питають — показані, не
  розділені, не сторона переказу; сторінка в порядку рядків партії (файл, рядок) після `after` на індексі
  `transactions_import_row`. Лише читання. `TransferCandidates`: кожна сторона має `importBatchId` (партія, що її записала;
  null — ручна). `ImportBatchTransactions.reversalsPending(householdId, batchId)` (#674, #976; лише читання): скільки
  відкочених транзакцій партії мають невиконану задачу передачі (`queued`, `running` чи `dead`) — сторно в журналі ще не
  гарантоване; 0 — усе виконано або партія не відкочена чи чужа. Відкат сам виконує до 100 передач одразу, але задачі
  лишаються в черзі, доки воркер їх не повторить (повтор ідемпотентний), тож одразу після відкату число зазвичай більше 0.
  `written(householdId, batchId)` і `newest(householdId, { batchId, limit, after? })` (IMP-08@main-flows п. 14; лише читання):
  усі транзакції партії, що є в просторі зараз (не відкочені, не приховані; сторони переказу й розділені теж), — для
  кількості, періоду й підрахунків та сторінка від найновіших після `after` (дата, id); `kind` — `plain`, `transfer`, `split`.
- `createImportCandidates(db)` → `ImportCandidates.page(householdId, { accountId, from, to, limit, after })` — транзакції
  одного рахунку з датою в [from, to] для плану імпорту модуля `duplicate-matching` (IMP-04@poc п. 1–6): приховані теж,
  злитий ручний дубль (і ручна, злита в банківський рядок) — ні, злита імпортована (замінена очікувана) — так, з `merged`; сума зі знаком, опис, залишок після операції, стан, джерело, партія імпорту, сторона переказу,
  `matched` (у неї вже щось злито); сторінка в порядку (дата, id) після `after` за індексом `transactions_by_account`.
  Лише читання.
- `createImportedTransactions(db, { accounts, ledger, audit, newId, now, merged? })` → `ImportedTransactions.write(householdId,
input, plan)` для кроку застосування `import-sessions` (IMP-01@poc п. 11, IMP-04@poc п. 7): в одній транзакції —
  місце очікування простору (до `IMPORT_WAITERS_MAX` = 4 застосувань водночас, інакше `ImportBusy`, #654), блокування
  імпорту рахунків (`transactions.import:<простір>:<рахунок>`, чекає до 60 с), чи партію вже записано
  (`import_writes` → `first: false`, нічого не створює), чи спробу (`input.attemptId`) не відкликано (`import_voids` →
  `ImportWriteVoided`), перевірки рахунку (закритий — `ACCOUNT_CLOSED`), план (`plan(ctx)` — `ctx.candidates` для
  `planImport`, `ctx.creditCard(accountId)` — вид рахунку «кредитна картка» і `ctx.create(rows)` → `{ unlinked }`), рядки з джерелом `imported` (ключ `(партія, файл, рядок)` — унікальний, тож другий
  запис того самого рядка нічого не додає), «До розбору», банківський опис окремо (`bank_description`), подія
  `transactions.created`; IMP-04 п. 5 (`mergeInto`, #658): банківський рядок лишається показаним (дата, опис банку,
  власна подія журналу) і бере нотатку, теги й стан «До розбору» ручної; ручну злито в нього (прихована, `mergedInto`,
  її подія журналу сторнується; передачі `merge` ручної, потім `create` рядка; «Роз'єднати» повертає її), подія
  `transactions.import-merged` — категорію переносить categorization (порт `merged` одразу після коміту, задача — ще
  раз), п. 6 (`replaces` з сумою з плану): очікувану злито в проведений рядок (прихована, передача `merge`); інша
  транзакція блокується (рядки зв'язків — за зростанням ідентифікатора, як «Об'єднати»; нижчий за вже взятий — лише
  без очікування, `SKIP LOCKED`, зайнятий — зв'язку немає) й перевіряється знову (той самий рахунок і гаманець, не злита, не переказ, без злитих у неї;
  ручна — проведена, показана, не розділена, та сама сума; очікувана — імпортована, та сама сума, що в плані; проведена «в обробці», `bank_status = 'processing'`, IMP-01 FR 16, рішення власника 2026-12-05 — так само, як очікувана: її текст, нотатка, теги й категорія лишаються з новим рядком; `reverts` (рядок «Невдала» наступної виписки) — прихований запис-скасування `pending` з `bank_status = 'failed'`, без події журналу, у який злито «в обробці», проведену чи очікувану (подія проведеної сторнується, відкат партії її повертає); IMP-01@engine FR 3: `ImportedRowInput.status: "pending"` разом із `bankStatus: "processing"` пише рядок «в обробці» очікуваним — поза залишком, у витратах місяця, доки виконаний його не замінить), інакше зв'язку немає
  (`unlinked`; рядок пишеться сам або, з `ifUnlinked: "skip"`, ні); лише потім блокування грошей рахунків і повторна перевірка рахунку (закритий чи замінений
  гаманець — `ImportWriteRefused`, усе відкочено; #654), передачі в журнал, запис `import_writes`. Після коміту виконує
  до 100 (`IMPORT_HAND_OFF_NOW`) передач, решту — воркер. Рядок, який рахунок не приймає, — `ImportWriteRefused` (усе
  відкочено). `ImportedTransactions.settle(householdId, { batchId, attemptId, accountIds })` (#654): під блокуванням
  імпорту — лічильники запису партії, якщо він є, інакше спробу відкликано (`import_voids`) і `null`. `importedText`
  — текст банку так, як його зберігає рядок (для плану; також `reference` — до 200 символів), `importedRate` — курс банку
  так, як його зберігає рядок (додатний, до 18 знаків, інакше null). IMP-02 п. 4: `ImportedRowInput.original`
  (початкова сума), `rate`, `valueDate`, `reference` пишуться в колонки `0014_bank_fields.sql`. Типи `ImportWriteInput`, `ImportedRowInput`, `ImportCreated`, `ImportCounts`,
  `ImportWriteResult`, `ImportPlanContext`.
  `ImportPlanContext.create(rows, progress?)`: `progress` отримує кількість уже оброблених рядків виклику (перед кожним і
  в кінці; не має кидати) — це не коміт.
- `createImportedTransactions(db, { …, categories?, pairs? })` → `ImportedTransactions.rollback(householdId, { batchId, actorId,
accountIds, mode })` (IMP-04@poc п. 8, IMP-16@poc п. 1–5, рядок 44): «Відкотити» партію в одній транзакції модуля — місце
  очікування, блокування імпорту рахунків партії (за id), запис `import_rollbacks` (є — `first: false`, нічого не змінює),
  рядки партії й злиті в них — одним запитом за зростанням id (`FOR UPDATE`; злитий у рядок партії тим часом —
  `ImportRollbackBusy`), блокування грошей і стан рахунків (закритий — `ImportWriteRefused`). Кожен рядок партії: сторона
  переказу, друга сторона якого поза партією (ручна чи інша партія), — пара роз'єднується передачами `untransfer` (спершу
  вихідна, з `transferId`, щоб журнал сторнував подію переказу), друга сторона лишається показаною й повертається в «До розбору»
  (`review = 'queued'`; IMP-16 п. 6), а сторона партії відкочується; пара з обома сторонами в партії — лишається (`transfers`);
  друга сторона блокується разом з рядками партії (в порядку id), її рахунок — разом з грошовими блокуваннями; змінений людиною після застосування (розділення, власна
  нотатка, категорія «вручну» за портом `categories` модуля categorization; нотатка й категорія ручної, злитої при
  застосуванні, — не зміна) з `keep-changed` — лишається (`kept`); інакше відкочено — прихований, `rolled_back_at`, передача
  `rollback` сторнує його подію журналу (нічого не видаляється), а злиті в нього (ручна, замінена очікувана) повертаються
  передачею `unmerge` (`restored`). Результат — `mode`, `rolledBackBy`, `rolledBackAt` (першого запиту), `counts` і
  `kept` (до 200 id). `ImportedTransactions.rolledBack(householdId, batchId)` — збережений результат або null;
  `rollbackPreview(householdId, batchId)` (IMP-16@poc п. 4, рішення власника 2026-11-26, № 13) — без блокувань, за тим
  самим правилом, що й відкат: `{ transactions, changed, transfers }` діалогу відкату, null — уже відкочено;
  `rolledBackSince(householdId, since, before)` — записані відкати за проміжок (до `ROLLBACK_RECOVERY_LISTED` = 200,
  найраніші першими) для щоденного відновлення модуля import-sessions. Без порту `categories` відкат кидає помилку.
  Пари повернення й холду (IMP-16@poc п. 6, IMP-03@poc п. 10, 11; рішення ведучого 2026-11-29): після своєї транзакції
  `rollback` (також повторний, `first: false`) викликає порт `pairs` (`PairRelease.release` модуля transfer-matching;
  `createImportedTransactions(db, { …, pairs? })`) з id відкочених рядків партії — пари з такою стороною роз'єднуються
  (холд показується знову, категорія повернення повертається), аудит від `rolledBackBy`; збій порту логується (`transactions.pair_release_deferred`) і
  відкат не провалює (партія стає «відкочено»; #811, рев'ю 1), а щоденне відновлення (`releasePairs`) виконує його знову. `releasePairs(householdId, batchId,
actorAccountId)` — те саме для відновлення import-sessions (збій йде вгору).
  `restore(householdId, { batchId, actorId, accountIds, fileIds }, plan)` (IMP-16@poc п. 7, AC3) — рядки пізнішої партії, пропущені
  як дублі відкочених транзакцій: `plan` (той самий план дублів, що й у застосуванні, `planImport`) виконується в цьому записі під
  блокуванням імпорту й створює лише рядки без живого дубліката; повертає `{ created, written }`. Рядки пишуться в неї тим самим записом, що й застосування (`writeImport` з `restore`: ті самі
  перевірки, блокування й передачі; без запису-доказу партії — `ImportNotWritten`; партія відкочена — нічого; кожен рядок один раз
  за ключем (партія, файл, рядок)); `rolledBackAmong(householdId, ids)` — які з транзакцій відкочені. Спільної транзакції немає (ADR-0002). Відкочена транзакція поза
  будь-яким читанням і зміною модуля (`find` / `lock` її не бачать, список — за `listed_hidden`, кандидати плану імпорту
  й категоризація — теж). Типи `ImportRollbackInput`, `ImportRollbackResult`, `RollbackMode` (`ROLLBACK_MODES`),
  `RollbackCategory`.
- `TRANSACTION_TYPES`, `typeOf`, тип `TransactionType`, тип `DuplicateCheck`.

Журнал переказу (`application/hand-off.ts`): поки позначено, власна подія зарахування сторнована, власна подія списання —
комісія (в одній валюті, якщо є) за датою переказу, а подія `transfer` / `fx-transfer` з джерелом `transactions` /
ідентифікатор переказу (ключ `transactions.transfer:<переказ>`) — від рахунку журналу списання до рахунку зарахування.
Подію переказу веде передача списання; передача зарахування сторнує лише подію переказу, якого рядок уже не має. Дії
передачі `transfer` / `untransfer` несуть `transferId`; запис аудиту — `update` з полями `transfer.side`,
`transfer.with`, `transfer.rate`.

Порядок однієї зміни (`application/transactions.ts`; ARC-04 п. 2, 3, ADR-0015) — у транзакції модуля з рядком під
блокуванням: перевірки → рядок → задача передачі `transactions.hand-off` (`application/hand-off.ts`; ключ
`<дія>:<транзакція>:<версія рядка>`) → коміт. Журнал і аудит — лише після коміту: одразу сам запит (поза транзакцією
зміни) і воркер із черги, якщо це не вдалося; невдача одразу не є помилкою запиту (201 / 200, подія логу
`transactions.hand_off_deferred`, WARN, лише клас помилки). Передача не несе суми: під блокуванням рядка в новій
транзакції модуля журнал доводиться до рядка, яким він є на момент виконання — немає рядка: кожен запис, що діє,
сторнується (`reverse`, ключ `transactions.delete:<запис>`), так само для рядка «Очікує»; немає запису: `post`
(`transactions.create:<транзакція>` для версії 1, далі `transactions.post:<транзакція>:<версія>`);
запис на іншому рахунку журналу, з іншою сумою чи датою: `correct` (`transactions.edit:<запис, що діє>`). Тож пізня
передача ранньої зміни не скасовує пізнішої. Потім — запис аудиту `transactions.transaction`/`create`·`update`·`delete`
(розділення, приховування й показ — `update` з полями `split.*` чи `hidden`; дія передачі `split`, `hide`, `show`)
з ключем `transactions.<дія>:<транзакція>:<версія>` (поля до й після; контрагент і опис замасковані вже в задачі, тож
корисне навантаження черги вільного тексту не має). Поки передачу не завершено (лише після збою), транзакція є без
запису журналу (залишок її ще не показує) і без запису аудиту — ніколи навпаки. Рахунок журналу субрахунку береться з
`AccountDirectory` модуля accounts; поки передача створення рахунку його не відкрила, задача повторюється. Стан рахунку
(закритий) читається окремою транзакцією модуля accounts, але під блокуванням грошей рахунку (`lockAccounts` модуля
accounts, рядок 198; #455, #409, #240, #290): кожен запис — створення, зміна (обидва рахунки), видалення, приховування,
розділення, переказ, позначка й зняття позначки переказу, злиття, роз'єднання, «Не дубль», «Не пара» — бере його для всіх своїх
рахунків разом, після блокувань рядків, і тримає до коміту. Тож закриття, «Оновити залишок» чи видалення гаманця йде
до запису (і запис бачить рахунок закритим: 409 `ACCOUNT_CLOSED`) або після нього (і бачить запис). Закриття спершу
доводить до журналу передачі, що вже в черзі (`createTransactionPendingPostings.settle`, FIN-01 граничний випадок 4), а
під блокуванням питає `unsettled`, чи не з'явилася передача після того.

IMP-16@main-flows (G4): `ImportedTransactions.accountsHolding(householdId, accountIds, ignoring)` — які з рахунків тримають транзакції, що не відкочуються (`ignoring` — ті, що відкочуються). `rollback` і `previewRollback` рахують `pairs` (пара, обидві сторони якої у партії, знімається цілою; зі «Залишити змінені вручну» пара зі зміненою стороною лишається) і віддають `rolling` (id для перегляду «що лишиться»; клієнту не передаються).

IMP-04@main-flows (G5, частина 3): `ImportedRowInput.doubtful` (до `DOUBTFUL_PER_ROW` = 10 посилань `{ with, reason }`) записується в `doubtful_pairs` в одній транзакції БД з рядком (`insertDoubtful`: той самий рахунок і валюта, інша транзакція існує, видима, не скасована); `duplicateCandidates` віддає відкриті збережені пари з `doubt` разом зі знайденими; «Не дубль» працює і для пари з різними сумами, якщо її записав імпорт (`hasDoubtful`).
IMP-04@main-flows (G5, частина 2): злиття з таблицею записується в apply. Транзакція лише з таблиці (імпортована, з відбитком `sheet_fingerprint`, без `bank_reference` і без двійника-виписки) — партнер рядка виписки у вікні ± 3 дні, якщо єдиний кандидат: `ImportedTransactions.create` з `mergeInto` ховає її двійником (`hidden`, `merged_into`), а рядок виписки несе відбиток, розбиття і нотатку; у зворотному напрямку (рядок таблиці на наявну транзакцію виписки) двійником стає рядок таблиці, а видима лишається виписка з відбитком. «Роз'єднати» (`DELETE /v1/transactions/{id}/merge`) знімає відбиток, розбиття і нотатку таблиці з транзакції, що лишилась, якщо їх не змінено вручну, і повертає двійника; відкат партії (G4, `rollbackImport`) так само замикає транзакцію, в яку злито рядок партії, і повертає їй її значення. `POST /v1/import/sheet-decisions` (`applyImportSheetDecisions`, ключ `data.import`, `household.data.write`, область → 404): «Прибрати» ховає імпортовану транзакцію, якої немає в таблиці; «Взяти» («З таблиці» — як звичайна правка суми, дати чи опису; «Як є» і «З банку» — значення лишаються) завжди записує новий відбиток; одна транзакція БД, до 500 рішень, рядки замикаються в порядку id.

IMP-04@main-flows FR 3 (сценарій 5 `main-flows`): `createSheetFingerprintAccounts(db)` → `SheetFingerprintAccounts.accountsOf(householdId, fingerprints)` — на який рахунок лягли не відкочені транзакції простору з цими відбитками рядків таблиці (`sheet_fingerprint`), `Map<відбиток, accountId>`; до `SHEET_ACCOUNTS_MAX` = 5000 відбитків за раз (решта не шукається). Читає `adapters/db/sheet-accounts.ts` в межах простору (RLS); індексу на `sheet_fingerprint` немає (0024), запит обходить транзакції простору. Викликає воркер розбору import-sessions.

IMP-08@main-flows FR 7: `createAccountOperations(db)` → `AccountOperations.matches(householdId, accountIds, operations)` — які з операцій файлу (дата банку, сума зі знаком, валюта) вже є в кожному рахунку, з першою й останньою датою рахунку (рахунки без транзакцій не повертаються). Один запит в межах простору на індексі `transactions_by_bank_date`, до 200 рахунків і 1000 операцій (більше — нічого не шукається); відкочені й злиті вручну дублікати не рахуються. Читає `adapters/db/operation-matches.ts`; викликає воркер розбору import-sessions.

## Розгортання і прапорці

Прапорці `transactions.states`, `transactions.transfers` і `transactions.duplicates` тримати вимкненими, доки всі процеси
(API і воркер) не працюють на цій версії: старий воркер не знає нових дій передачі (`merge`, `unmerge`, `not-duplicate`,
`transfer`) і не знімає прихований дубль з балансу, а старий `DELETE` не знає про злиті дублі (#281 п. 6, #264 п. 10).
Обмеження FIN-03 п. 18 (приховати можна лише «Можливий дубль», сторону переказу не приховують і не розділяють,
злитий дубль змінюється лише через «Роз'єднати») діють і при вимкненому прапорці відповідної частини: код перевірок не за
прапорцем (#281 п. 7). Те саме для п. 34 і 35. Блокування дублів простору змінено з `transactions.hide:<простір>:<рахунок>`
на `transactions.duplicates:<простір>`: стара версія й нова не бачать блокувань одна одної, тож і тут — прапорці
вимкнені, доки всі процеси не на цій версії. Так само для «Не пара» (IMP-03, рядок 48): старий воркер не знає дії
передачі `not-transfer`, тож нова версія розгортається на всі процеси до того, як «Не пара» стане доступною. Зняти прапорець `transactions.states` — приховані рядки зникають зі списку (див. вище).
Атрибути (BUD-13) — за прапорцем `transactions.attributes`: стара версія не знає задачі `transactions.tag-audit`
(задача чекає в черзі, потім `dead`, і щоденне повернення ставить її знову, коли процеси оновлено), а її `PATCH` не
стирає `note` і `tag_ids` (не пише цих колонок). «До розбору» (BUD-12) — за прапорцем `transactions.review`: стара
версія не пише й не стирає `review`, а запис аудиту підтвердження — звичайна дія передачі `update`.
Відкат партії (IMP-16, міграція `0012`): повернути код на версію до відкату партій можна, але стара версія бачить відкочений
рядок як прихований імпортований — його подія в журналі вже сторнована, тож «Показати» там провела б його знову (#666, NB4).
Тому після відкату коду не показувати рядків відкочених партій, доки процеси не повернуто на цю версію. Задача передачі
з напрямом `rollback`, що чекає в черзі, не проходить перевірки старого коду (`z.enum` дій) і чекає нової версії (`dead`,
потім щоденне повернення).

- `TransferCandidates.refundCandidates(householdId, { windowDays, limit })` і `refundSides(householdId, ids)` (IMP-03@poc п. 5,
  10, частина «повернення»; для transfer-matching, лише читання): пари «вільна покупка — вільне повернення» одного рахунку й валюти
  (повернення не більше за покупку, від її дня до `windowDays` після, той самий контрагент без урахування регістру й пробілів) і
  операції за id з ознакою «вільна» (проведена, не прихована, не розділена, не злита, не в переказі, не відкочена, не «Це переказ»).

- `TransferCandidates.holdCandidates(householdId, { windowDays, maxShare, limit })` і `holdSides(householdId, ids)` (IMP-03@poc п. 5,
  11): вільний холд («Очікує», витрата) і вільна проведена витрата того ж рахунку, валюти й контрагента, у межах днів і частки
  суми; лише читання. `createHoldSettlement(db, { accounts, ledger, audit })` → `HoldSettlement` (`hide`, `show`; п. 11): підтверджена
  пара «холд → списання» приховує холд (та сама дія, що «Приховати транзакцію», з аудитом, без правила дубля), «Роз'єднати» показує знову.
- `createTransactionsServices({ …, inRefundPair? })` (IMP-03@poc п. 12): порт модуля transfer-matching — сторона підтвердженої пари
  повернення не є ногою переказу (`POST /v1/transactions/{id}/transfer` → 400 `in_transfer`).

## Залежності

Шар: subject. Модулі: accounts, audit, bulk-actions (типи портів), categories, fx-rates, ledger (`apps/api/module-rules.json`).
Викликає його import-sessions (`ImportedTransactions`, `ImportWriteRefused`).

## Події

| Публікує                       | Версія | Коли                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactions.created`         | 1      | «Нова транзакція»: у транзакції створення, лише ідентифікатор і, за потреби, `fileCategoryId` — категорія «з файлу» (BUD-01@main-flows п. 4, G6 ч. 2; необов'язкове поле, суворі старі споживачі його відхиляють; рядок із ним не йде в «До розбору»); BUD-14 п. 8 — правила категорій `categorization`                                                                                                                                                                                                                                                          |
| `transactions.import-merged`   | 1      | «Злито з імпортом» (IMP-04 п. 5, #658): у транзакції запису партії, а також «Об'єднати» користувача для ручної та імпортованої (FIN-03 п. 11, 17) — банківський рядок, злита в нього ручна, хто застосував чи об'єднав, `mergeVersion` — версія рядка ручної після злиття (необов'язкове, додано 2026-11-28), `supersededId` — попередня версія рядка банку, замість якої тепер `transactionId` (необов'язкове, FIN-03@accounts п. 44); лише ідентифікатори (категорію переносить `categorization`) |
| `transactions.import-unmerged` | 1      | «Роз'єднати» ручної, злитої в банківську (FIN-03 п. 11, крайній випадок 4; рішення власника 2026-11-28): банківський рядок, ручна, хто роз'єднав, `mergeVersion` — версія рядка ручної після роз'єднання; лише ідентифікатори (перенесену категорію знімає `categorization`)                                                                                              |
| `transactions.pairing-changed` | 1 | у транзакції зміни, що не пише проводки, але змінює пропозиції пар переказів («Не пара» та її «Відмінити», односторонній переказ, розділення, приховування й показ), і будь-якої зміни рядка «Очікує» (його читають нараховані відсотки кредиту, а проводки він не має); без даних, крім простору. Споживач — `reports` (#2212) |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `transactions`; міграції — `adapters/db/migrations/NNNN_slug.sql`. Політика простору — від запуску міграцій.

| Таблиця                 | Що                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactions`          | Транзакція: рахунок і субрахунок (модуля accounts), сума NUMERIC(38,18) зі знаком (не 0) і валюта, дата, контрагент, опис, стан (`posted` / `pending`), джерело (`manual` / `imported`; імпортовану пише крок застосування імпорту), `import_batch_id` (партія import-sessions лише в імпортованої) і `balance_after` (залишок після операції з виписки) (`0009_imported.sql`), `import_file_id`, `import_row` (унікальний ключ рядка партії) і `bank_description` (опис банку) (`0010_import_rows.sql`), `original_amount` і `original_currency` (початкова сума), `exchange_rate` (курс банку), `value_date` (дата валютування), `bank_reference` (референс банку) — лише в імпортованої (`0014_bank_fields.sql`), `bank_fee` і `bank_fee_currency` (комісія банку, додатна, у своїй валюті — валюті рядка під час імпорту; обидва або жодного; лише в імпортованої; подія журналу — основна нога й нога комісії, `0015_bank_fee.sql`), `hidden`, режим розділення і `split_needs_review`, `one_off` («Одноразова витрата», BUD-06 п. 8, `0013_one_off.sql`), `one_sided` (`flagged` · `marked` · `dismissed`) і `one_sided_evidence` (односторонній переказ, IMP-03 п. 14, 22, `0018_one_sided_and_fee_category.sql`), `manual_fields` (поля імпортованої, змінені людиною; лише назви з перевірки, до 10) і похідний `external_id` (зовнішній ідентифікатор: `ref:<bank_reference>` або `<import_file_id>#<import_row>`; null у введеної вручну) (NFR-05@import п. 7, `0021_manual_fields.sql`), `merchant_key` і `merchant_source` (`counterparty` · `bank_description` · `none`; мерчант, збережений на транзакції, BUD-12 п. 14; null — ще не визначено, `0023_merchant.sql`), версія, час запису; похідні `direction`, `magnitude`, `search_text`, `is_split` для фільтрів списку (`0001_transactions.sql`, `0004_states_and_splits.sql`) |
| `tags`                  | Теги простору (BUD-13 п. 2): назва, ключ `name_key` (обрізана, нижній регістр; унікальний у просторі), версія; у `transactions` — `note` (до 2 000) і `tag_ids` (до 20, по порядку; GIN-індекс для фільтра) (`0007_attributes.sql`); `review` — «До розбору» (BUD-12: `queued` · `confirmed` · null), частковий індекс черги (`0008_review.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `transaction_parts`     | Частини розділення по порядку: категорія (дерева модуля categories), місяць частки «На кілька місяців», сума зі знаком і валюта; видаляються з транзакцією (`0004_states_and_splits.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `transfers`             | Пара переказу: списання і зарахування (кожна транзакція — в одному переказі), у двох валютах — курс (1 одиниця валюти зарахування у валюті списання), його дата і джерело (`0005_transfers.sql`), `fee_category_id` — категорія комісії чи різниці (null — «Комісії банку», IMP-03 п. 21, `0018_one_sided_and_fee_category.sql`); у `transactions` — `transfer_id` і похідна `is_transfer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `duplicate_dismissals`  | «Не дубль»: пара транзакцій у порядку ідентифікаторів; зникає з будь-якою з них (`0006_duplicates.sql`); у `transactions` — `merged_into` (злитий дубль)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `doubtful_pairs` | Сумнівні пари імпорту (IMP-04 п. 7, AC12; `0025_doubtful_pairs.sql`): рядок виписки, записаний поряд із транзакцією рахунку, що не є певним збігом (причина `date`/`amount`/`ambiguous`/`refund`/`transfer`; для `amount` — різниця сум), у порядку ідентифікаторів, із партією, що її записала; пара відкрита, поки обидві видимі і немає «Не дубль»; зникає з будь-якою з них |
| `transfer_dismissals`   | «Не пара» (IMP-03 п. 12): пара списання і зарахування, яку більше не пропонують; зникає з будь-якою з них (`0017_transfer_dismissals.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `import_writes`         | Записана партія імпорту: лічильники, хто й коли (один рядок на партію; `0010_import_rows.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `import_voids`          | Відкликані спроби застосування партії: партія, спроба, коли (`0011_import_voids.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `import_rollbacks`      | Відкати партій (IMP-16 п. 3): партія, режим, лічильники, id залишених (до 200), хто й коли; `transactions.rolled_back_at` — транзакцію відкочено з партією, `listed_hidden` — фільтр «Приховані» без відкочених (`0012_import_rollbacks.sql`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `idempotency_keys`      | Ключі ідемпотентності створення (ARC-07 п. 4; `0002_idempotency_keys.sql`, дослівно)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `auto_join_blocks`      | Операції, змінені масовою дією «Односторонніх» (IMP-03 п. 33; `0032_join_blocks.sql`): лише id; система не поєднує їх у пару — і після «Відмінити». Ручне поєднання дозволене                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `deleted_transactions`  | Копія видаленої вручну введеної транзакції на час вікна «Відмінити» (DS-03@poc AC10; `0020_deleted_transactions.sql`): рядок, частини, пари «Не дубль» / «Не пара» (jsonb), `shown_copies` — приховані копії, які видалення показало знову (FIN-03 п. 35; «Відмінити» ховає їх знову, якщо вони не змінені), версія, хто й коли, `restorable_until`; стирається задачею `transactions.erase-deleted` або щоденним відновленням — не довше вікна. Списки, підсумки й баланси її не читають                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `jobs`, `outbox_events` | Черга модуля (ARC-04; `0003_queue.sql`, дослівно `queue-tables.sql`): задачі передачі `transactions.hand-off` і стирання копій `transactions.erase-deleted`; подія `transactions.pairing-changed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Синтетичні дані: `synthetic.ts` (20 транзакцій — серед них «Очікує», прихована і розділена на 2 частини, 1 переказ, 1 пара «Не дубль», 1 пара «Не пара», 2 теги на одній транзакції з нотаткою, 2 ключі, 3 виконані задачі передачі й 1 передана подія на простір).

Позначка переказу з таблиці (G6 ч. 3; міграція `0026_table_transfer.sql`, лише додавання): `transactions.table_transfer boolean NOT NULL DEFAULT false`;
`ImportedRowInput.tableTransfer` її ставить, `fromTable` виводить рядок таблиці (з категорією, без неї, з позначкою переказу) із «До розбору».
`TransferCandidates.tableTransferSides(householdId, batchId, limit)` дає вільні позначені рядки партії; `pairingSingles` повертає `tableTransfer`.
