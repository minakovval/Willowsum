# Модуль transfer-matching

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Розпізнавання переказів між власними рахунками й обмінів валют між гаманцями одного рахунку.

Домен каталогу ARC-01: Гроші. Реліз, з якого модуль у каталозі: PoC.

Модуль зберігає лише підтверджені пари повернення і «холд → списання» (`refund_pairs`, `hold_pairs`); пропозиції знаходяться під час кожного читання з транзакцій простору, якими вони є зараз
(кандидати дає публічний `TransferCandidates` модуля transactions, курси — `rates` модуля fx-rates). Сама позначка
переказу, її журнал і аудит — у модулі transactions (`POST /v1/transactions/{id}/transfer`): «Підтвердити» пропозиції — та
сама дія. «Не пара» (IMP-03 п. 12) — теж дія модуля transactions (`POST /v1/transactions/{id}/not-transfer`, таблиця
`transactions.transfer_dismissals`): такої пари вже немає серед кандидатів.

## Вимоги

FIN-03@poc b) (хвиля 2, рядок 16b — серверна частина): п. 5 (пари в межах 3 днів; одна валюта — різниця 0–2 %, дві —
до 3 % за офіційним курсом дати, крос-курс через гривню), п. 6 (лише пропозиція; «Підтвердити» — позначка модуля
transactions), AC2, AC4, граничний випадок 1 (дата ранішої сторони). Далі: «Не пара» (п. 6) і платіж на кредитну картку з
відомим джерелом (п. 6, виняток) — наступна частина; UI «Пари · N» — рядок 139.

FIN-03@accounts б) (хвиля 5, рядок 17): п. 5 після ручного введення — пару шукає те саме читання «Пари · N» з транзакцій
простору, якими вони є зараз, тож введена, змінена чи видалена вручну сторона — уже в наступному читанні; у двох валютах
курс дати дає `rates` модуля fx-rates (ECB, для пар з UAH — НБУ, VAL-05@accounts п. 3), пошук просить курс самої пари на
дату ранішої сторони і міряє 3 % за ним. Нового коду немає — тести критерію (`application/fin03-v2-rate-source.test.ts`,
`apps/api/test/fin03-v2-manual-pairs.it.test.ts`). Частина «після синхронізації» — реліз family.

IMP-03@poc a) (хвиля 2, рядок 47 — серверна частина): п. 2 (вид «обмін валют»: списання в одній валюті і зарахування в
іншій на двох гаманцях одного мультивалютного рахунку), п. 4 (курс близький до довідкового: у межах 1 % або 3 %), п. 21
(курс банку поруч із довідковим), AC2. Вікно — 3 дні, як для переказу (FIN-03 п. 5); поза 3 % від довідкового курсу —
не пара.

IMP-03@poc b) (хвиля 2, рядок 48 — серверна частина, перша половина): п. 3 (оцінка 0–100 — сума балів доказів, від 55;
впевненість висока від 80, середня від 65), п. 4 (докази цієї частини: точна сума ±1 мінімальна одиниця, сума за
вирахуванням комісії, курс у межах 1 % або 3 %, той самий день або дні між сторонами, та сама група гаманців; бали —
`EVIDENCE_POINTS`, `domain/scoring.ts`), п. 7 («неоднозначно з…» в межах 5 балів; за рівної оцінки — вид, менше днів,
менша різниця), п. 12 (пропозиції один-до-одного; «Не пара» — пара більше не пропонується), п. 19 (аудит «Не пара»), AC1,
AC3, AC5, AC6, AC13, AC14, граничні випадки 1, 2, 4. Далі: слова-маркери і ідентифікатор рахунку в описі (вікно 5 днів),
повернення, холди, односторонні перекази, платіж на картку, запуск після застосування партії й аудит пропозицій.

IMP-03@poc c) (рядок 48, друга частина — серверна): п. 24 («Позначити як переказ», ручне поєднання: кандидати — вільні
транзакції протилежного напрямку на інших власних рахунках, ±7 днів, в тій самій валюті зарахування не більше за списання і менше щонайбільше на 5 % суми (власник, 2026-11-27), в іншій — без
обмеження суми; за близькістю дати, потім суми; різниця сум для «Комісії банку» або рядок різниці з курсом пари, п. 21),
AC18, AC19, AC21 (серверна частина); п. 1, 6, 8, 23, AC4 — тести наявної поведінки. Далі: повернення і холди (п. 5, 10,
11, AC7, AC8, граничний випадок 3), односторонні перекази і «Це переказ» (п. 14, 22, AC9, AC20), платіж на картку за
текстом рядка (п. 15, AC10, AC11, AC15), збій парування після застосування (п. 16, AC12); UI — рядок 139.

IMP-03@poc d) (рядок 242 — серверна частина «Пар», якої бракувало рядку 139): п. 14 (позначка «односторонній переказ»:
слова переказу й власного рахунку, без пари 4 дні — `ONE_SIDED_AFTER_DAYS`, `domain/one-sided.ts`), п. 15 (платіж на
кредитну картку за текстом рядка — позначка з доказом `card-payment` одразу; повернення, кешбек, відсотки, бонуси, сторно
— ні), п. 18 (списки «Односторонні · N» і «Підтверджені · N»), п. 23 («Шукати пари знову» — справжній повторний пошук,
що ставить позначки), п. 1 (перевірка після нових транзакцій), AC9, AC10, AC11, AC20 (серверна частина). «Це переказ» /
«Це не переказ» і категорія комісії (п. 21, 22) — модуль transactions. Далі: AC12, повний список слів 37 мов (п. 4).

IMP-03@poc e) (виняток п. 15, AC15; рішення власника 2026-11-30, п. 8 (б)): платіж на кредитну картку, оригінальний текст рядка якого містить ПОВНИЙ IBAN (будь-який регістр, з пробілами,
від 15 знаків) іншого рахунку простору, одразу позначається «Це переказ» (`mark` у `flag`, докази
`card-payment`, `own-account-number`, запис журналу аудиту з доказами). Номери рахунків дає `ownNumbers` (`OneSidedDeps`,
необов'язковий; модуль accounts `createAccountNumbers`, повний номер розкривається лише для порівняння). Після імпорту
номер у книгах лише маска (IMP-05), тому порівняння робить застосування партії ДО маскування: `CardPaymentTransfers.ownSourceKeys`
повертає ключі рядків (партія, картка, дата, сума), а `markFor` з `ownSources` позначає їх. Збіг лише за 4 останніми
символами нічого не позначає — рядок лише з позначкою «платіж на картку» для перевірки. Далі: повернення
і холди (п. 5, 10, 11, AC7, AC8, граничний випадок 3), AC12 (журнал збою парування і крок «Результат» — import-sessions).

IMP-03@poc f) (refund part: п. 10 повернення, частина п. 4, 5, AC8; холди — наступна частина): пара «повернення» — у тому
самому списку «Пропозиції» (`pairKind` `refund`: `outflow` — покупка, `inflow` — повернення; `shortfall` — частина покупки, що
не повернулась): той самий рахунок і валюта, повернення того ж дня або до 120 днів після покупки (`REFUND_WINDOW_DAYS`), на ту
саму або меншу суму (часткове повернення), той самий продавець (контрагент без урахування регістру й зайвих пробілів);
докази `same-merchant`, `exact-amount` / `partial-refund`, `refund-30-days` (до 30 днів) / `refund-after-30-days`, `domain/refunds.ts`.
Спільний референс — наступна частина (у транзакції немає поля). Підтвердження — `POST /v1/refund-pairs`, «Роз'єднати» —
`DELETE /v1/refund-pairs/{refundId}`; повернення не є доходом і бере категорію покупки, якщо мало категорію доходу або
жодної (мало категорію витрат — лишає свою); журнал не змінюється; «Роз'єднати» повертає попередню категорію, якщо її не
змінили після пари.

IMP-03@poc g) (hold part: п. 11, частина п. 4, 5, AC7, EC «холд → списання з іншою сумою»): пара «холд → списання» — у тому
самому списку «Пропозиції» (`pairKind` `hold`: `outflow` — холд, очікувана («pending») витрата, `inflow` — остаточне
списання, проведена витрата): той самий рахунок, валюта і продавець (як у поверненні), списання в день холду або до 10 днів
після (`HOLD_WINDOW_DAYS`), сума відрізняється від холду до 40 % в обидва боки (`HOLD_MAX_DIFFERENCE`); докази `same-merchant`,
`exact-amount` / `hold-amount-close` (до 5 %) / `hold-amount-differs`, `hold-within-3-days` / `hold-within-10-days`,
`hold-marker` (слово-маркер холду в тексті однієї з операцій; короткий список мов, решта з 37 — наступна частина),
`domain/holds.ts`. Підтвердження — `POST /v1/hold-pairs`, «Роз'єднати» — `DELETE /v1/hold-pairs/{holdId}`: холд приховується
(порт `HoldSettlement` модуля transactions — та сама дія, що «Приховати транзакцію», для синхронізованого банком і для
введеного вручну; нічого не видаляється, тому «Роз'єднати» показує холд знову); журнал не змінюється (холд не проведений).
Транзакція — у щонайбільше одній парі будь-якого виду: `hold_pairs` і `refund_pairs` перевіряються разом під блокуванням
простору (`pg_advisory_xact_lock`); відкрита пропозиція «холд → списання», що ділить транзакцію з пропозицією переказу чи
повернення, у списку не показується. Запис пари, приховування холду й аудит — у різних базах: збій приховування відкочує
пару, збій аудиту показує холд знову, збій коміту пари після обох лишає холд прихованим без пари (його видно в прихованих).

IMP-16@poc п. 6 з IMP-03@poc п. 10, 11 (рішення ведучого 2026-11-29, `docs/decisions/log/2026-11-29-imp16-rollback-pairs.md`): відкат
партії імпорту роз'єднує пари повернення й холду, в яких є відкочена транзакція партії — так само, як переказ. Модуль
transactions після відкату викликає `PairRelease.release(householdId, actorAccountId, batchId, rolledBackIds)`
(`createPairRelease({ db, holds, refunds })`, `application/pair-release.ts`): під блокуванням пар простору береться кожна пара з
відкоченою стороною й роз'єднується тим самим `unpairHold` / `unpairRefund`, що й `DELETE /v1/hold-pairs/{id}` та
`/v1/refund-pairs/{id}` (холд, прихований парою, показується знову, крім відкоченого; категорія повернення повертається, крім
відкоченого повернення), аудит пари з полем `rolledBackBatch`. Інша сторона (інша партія чи ручна) лишається. «Не пара»
(`pair_dismissals`) не змінюється — як `transfer_dismissals`. Ідемпотентно; міграції немає.

BUD-01@poc (#722 D, серверна частина): п. 7, виняток — платіж на кредитну картку з відомого власного рахунку простору стає
переказом одразу, без підтвердження (AC4); платіж на картку без такого списання лишається надходженням до
підтвердження. #731: позначається лише зарахування картки, що читається як погашення (IMP-03 п. 15: «payment received»,
автоплатіж, «Zahlungseingang»…; повернення, кешбек, відсотки, бонуси, сторно — ні), без «неоднозначно з…» (`ambiguousWith`,
IMP-03 п. 7) і не з обмеженого читання (`more`). Далі: поріг високої впевненості IMP-03 п. 15 (питання власнику — AC4
BUD-01 дає оцінку 75) і лічильник `cardPaymentTransfers` кроку «Результат» (IMP-08 п. 11).

## Очевидна пара (IMP-03@poc п. 25–30)

Прапорець `transactions.obvious-pairs` (вимкнений — нічого не поєднується і впевненість не обмежується). Правило — чисті
функції `domain/obvious.ts`; поєднує `application/auto-join.ts` під час пошуку після імпорту і «Шукати пари знову»
(`joined` у відповіді пошуку; `followUp.joinedPairs` на «Результат»). `createObviousPairs(…)` → `ObviousPairs` (`enabled`,
`join`, `joinedCount`). Переказ поєднує `TransferMarking.join` модуля transactions, повернення — те саме «Підтвердити» від
імені системи під блокуванням обох транзакцій; кожна умова перевіряється ще раз під блокуванням. Обрізане читання
кандидатів будь-якого виду чи невідомий курс нічого не доводять. Для пари повернення кандидат-повернення з нерівною
сумою іншим кандидатом не рахується (IMP-03 п. 26). «Роз'єднати» пари повернення пишеться в `pair_unpairs`
(переказу — `transactions.transfer_unpairs`): таку пару система не поєднує знову. Підтверджені пари віддають
`joinedBySystem`. Міграція `0005_obvious_pairs.sql`.

Перед кожним поєднанням система ще раз шукає інших кандидатів обох сторін (у вікні дат пар, яких вони торкаються).
Між цією перевіркою і записом лишається вікно: транзакцію, якої ще немає, блокування рядків не тримає.
Порядок пулів для системи, ручної позначки переказу і ручних «Підтвердити» / «Не пара» повернення один: спершу рядки
transactions (`holding`), потім transfer-matching; сторони й `free` читаються під блокуванням.

## Публічний інтерфейс

`index.ts`:

- `transferMatchingModule` — опис модуля з маршрутом `GET /v1/transfer-proposals` (`listTransferProposals`, дозвіл
  `household.data.read`, прапорець випуску і ключ функції `transactions.transfers`; учасник з областю — 404): `items`
  (новіші спочатку; `outflow` і `inflow` — `transactionId`, `accountId`, `amount` зі знаком, `date`; `date` — дата ранішої
  сторони; `pairKind` — `transfer` (два рахунки) або `exchange` (IMP-03 п. 2: два гаманці одного рахунку у двох валютах),
  розширюваний; IMP-03 п. 3, 4, 7: `score` (55–100), `confidence` (`high` / `medium` / `low`), `evidence` (`code`
  розширюваний, `points`, `days`), `ambiguousWith` (`transactionId` іншої сторони, `score`); `kind` — `same-currency` з `fee` (різниця, ≤ 0) або `cross-currency` з `rate` (довідковий: 1 одиниця
  валюти списання у валюті зарахування), `converted` і `difference` без округлення, `bankRate` (IMP-03 п. 21: зарахування ÷
  списання, 18 знаків) і `rateBand` (`within-1` / `within-3`, IMP-03 п. 4)), `count` (N «Пари · N»), `more` (пошук переглянув свої
  `CANDIDATES_MAX` = 500 пар). З прапорцем `transactions.obvious-pairs`
  повернення, якому пасує кілька покупок, — одна пропозиція з `purchases` (IMP-03 п. 31: сторона, контрагент, опис,
  категорія, `score`, `confidence`, `evidence`; перша в списку запропонована: з точно сумою повернення найближча перед ним,
  інакше найближча за датою; решта від найближчої дати до найдавнішої, за рівних дат за id); «Підтвердити» і «Не пара» — тими самими маршрутами з обраним
  `purchaseId`. Кожна пропозиція має `id` (сталий uuid від виду й пари, `adapters/proposal-ids.ts`) і `unambiguous` (без
  іншого кандидата в межах 5 балів і не картка зі списком покупок); `unambiguousCount` — скільки таких у всьому просторі,
  не лише серед показаних (IMP-03 п. 32, 33).
- Маршрут `GET /v1/transactions/{transactionId}/transfer-candidates` (`listTransferCounterparts`, IMP-03 п. 24; дозвіл
  `household.data.write`: переглядач, радник і учасник з областю — 403; інший простір — 404; той самий прапорець і ключ
  `transactions.transfers`): `transaction` (обрана, як сторона) і `items` — кандидати (`domain/counterparts.ts`:
  `COUNTERPART_WINDOW_DAYS` 7, `COUNTERPART_AMOUNT_SHARE` 0,05, до `COUNTERPARTS_MAX` = 50, `more`), кожен — сторона,
  `counterparty`, `description`, `kind`, `difference` (одна валюта: зарахування плюс списання — ≤ 0, комісія; > 0 —
  зарахування більше за списання, `markable` false, «Позначити як переказ» відповідає `amount_mismatch`; дві — зарахування
  мінус списання за довідковим `rate`), `rate`, `converted`, `bankRate`. Обрана в переказі, очікує, прихована, розділена чи
  нульова — 400 (`in: path`, `transactionId`, коди `in_transfer`, `pending`, `hidden`, `split`, `zero`). «Не пара» кандидата
  не прибирає: це вибір людини. «Поєднати в пару» — `POST /v1/transactions/{id}/transfer` модуля transactions.
- Маршрут `GET /v1/one-sided-transfers` (`listOneSidedTransfers`, IMP-03 п. 18, 22; дозвіл `household.data.read`, учасник
  з областю — 404; прапорець і ключ `transactions.transfers`): `items` — вільні транзакції зі станом `flagged` (позначка
  системи, рахується як звичайна) або `marked` («Це переказ»), новіші спочатку, до `PAIR_LIST_MAX` = 200; сторона,
  `counterparty`, `description`, `state`, `evidence` (`transfer-words`, `own-account-words`, `card-payment`,
  `category-rule` — правило «категорія „Переказ“» модуля categorization, BUD-21@poc п. 16; розширюваний); `count`.
  «Це переказ» / «Це не переказ» — `PUT /v1/transactions/{id}/one-sided-transfer` модуля transactions.
- Маршрут `GET /v1/transfer-pairs` (`listConfirmedTransfers`, IMP-03 п. 18, 20, 21; ті самі права): `items` —
  підтверджені пари (`id` переказу, `outflow`, `inflow` з текстами, `date`, `kind`, `fee` або `currencyDifference`, `rate`,
  `feeCategoryId` — null: «Комісії банку»), новіші спочатку, до 200; `count`.
- Маршрут `GET /v1/pair-totals?part=proposals|one-sided|confirmed` (`getPairSummary`, IMP-03 п. 34; ті самі права, що в
  списків) → `{ currency, directions: [{ direction, amount, approximate, withoutRateCount, count }] }`: одна сума `all`, на
  «Односторонні» — `out` і `in`. Рахує всі відкриті елементи частини (понад 500 кандидатів і 200 рядків списків).
  Коли елементів більше, ніж бере одне читання (`TOTAL_MAX`), `amount` — null, а не часткова сума. Що бере
  пара і сам підсумок — `application/pair-totals.ts` (`countedOfProposal`, `countedOfConfirmed`, `sumOfOperations`, його
  ж бере сума вибраних пар); переведення у валюту звітності — `FxReporting.total` модуля fx-rates (порт `totals`).
- Маршрут `POST /v1/pair-totals/selection` (`sumPairSelection`, IMP-03 п. 34, AC50; читання, ті самі права й форма
  відповіді): сума позначених елементів — `{ part: "proposals", proposals: [{ pairKind, inflowTransactionId }] }` або
  `{ part: "one-sided", ids }`, до 500. Операція двох позначених пропозицій рахується один раз; невідомий елемент
  нічого не додає.
- Маршрут `POST /v1/transfer-proposals/search` (`searchTransferPairs`, IMP-03 п. 23; дозвіл `household.data.write`:
  переглядач, радник і учасник з областю — 403): позначає односторонні перекази (`flagOneSidedTransfers`; увесь простір сторінками по `SINGLES_PAGE` = 2 000 за keyset, одна сторінка в пам'яті) і рахує
  відкриті пропозиції всіх видів заново — ті самі, що й у `GET /v1/transfer-proposals` → `{ count, more, flagged, joined? }`
  (`joined` — скільки очевидних пар поєднала система, лише з прапорцем `transactions.obvious-pairs`).
- Маршрут `GET /v1/transfer-pairs/manual-sides` (`listManualPairSides`, IMP-03@import п. 24, AC24, хвиля 6 рядок 9;
  дозвіл `household.data.write`: переглядач, радник і учасник з областю — 403; інший простір не видно; прапорець і ключ
  `transactions.transfers`): половини для пари вручну — `direction` (`outflow` / `inflow`, обов'язковий), фільтри `from`,
  `to` (дати), `accountId` (один або кілька, до 100), `amountFrom`, `amountTo` (модуль суми; з `amountCurrency` — лише для
  транзакцій цієї валюти), `search` (контрагент, опис, опис банку; `%` і `_` буквально). Лише вільні: без переказу, не
  «Це переказ», не сторона пари повернення чи холду (`paired`); позначена системою (`flagged`) і «Це не переказ» —
  вільні. Новіші спочатку, до `MANUAL_SIDES_MAX` = 200, `more`. `{ items, more }`, кожен — сторона, `counterparty`,
  `description`. Межа 30 днів і «лише вільні» перевіряються ще раз на сервері в `markTransfer` модуля transactions.
- `createTransferMatchingServices({ candidates, rates, oneSided? })` → `TransferMatchingServices` (`src/api.ts` →
  `ctx.services`; `main.ts`): `createTransferCandidates` модуля transactions (з `counterpartsOf`, IMP-03 п. 24, і
  `manualSides`, IMP-03@import п. 24) і `rates`
  модуля fx-rates; `oneSided` — `OneSidedDeps` (`singles`, `oneSided`, `confirmed` модуля transactions, `cards`, `flag` —
  `OneSidedFlagging` модуля transactions, `today`); без нього три маршрути вище — 500.
- `createImportBatchProposals({ candidates, rates })` → `ImportBatchProposals.countFor(householdId, batchId)` (IMP-08@poc
  п. 11, AC7; для import-sessions) — скільки пропозицій «Пари · N» (те саме читання, що й маршрут) мають сторону, записану
  цією партією імпорту (`importBatchId` сторони); `more` — як у маршруту. `listFor(householdId, batchId)` (IMP-08@main-flows
  п. 13) — ті самі пропозиції, обидві сторони; `countFor` рахує саме їх.
- `createTransferProposalSides({ candidates, rates })` → `TransferProposalSides.pendingSides(householdId)` — ідентифікатори
  транзакцій, що є стороною запропонованої, ще не підтвердженої пари (те саме читання, що й маршрут; до
  `CANDIDATES_MAX` пар) — для «Перекази без пари» модуля cashflow (BUD-08@poc п. 8).
- `createCardPaymentTransfers({ candidates, texts, rates, cards, enabled, mark })` → `CardPaymentTransfers.markFor(householdId,
actorAccountId, fresh)` (BUD-01@poc п. 7, AC4) — одразу після появи нових транзакцій (`fresh`: id транзакцій,
  введених вручну, або `importBatchId` застосованої партії): з пропозицій «Пари · N» (те саме читання) ті, що є
  платежем на кредитну картку простору (`cards` — рахунки виду `credit-card` модуля accounts) зі списання з іншого
  рахунку простору, зарахування читається як погашення картки (`texts` — `TransferCandidates.pairingTexts` модуля
  transactions; IMP-03 п. 15), мають нову сторону, без `ambiguousWith` і однозначні (жодна сторона не входить в іншого кандидата того ж читання — пропозиції
  один-до-одного, IMP-03 п. 12, тож рахуються всі оцінені кандидати; інакше лишаються пропозицією), позначаються `mark` — `TransferMarking` модуля transactions; поки `enabled` (прапорець
  `transactions.transfers`) вимкнено — нічого. Повертає кількість позначених пар. Нічого не зберігає; пару, з якої
  людина зняла позначку, пізніша поява чогось іншого не позначає знову (`domain/card-payments.ts`). З `oneSided`
  (IMP-03 п. 1, 14, 15) — після цього позначає односторонні перекази серед вільних транзакцій простору; збій цього кроку
  пишеться WARN `transfer_matching.one_sided_deferred` і позначок не скасовує.
  `CardPaymentTransfers.pairAfterImport(householdId, actorAccountId, { importBatchId, ownSources? })` (IMP-03 п. 16,
  AC12) — те саме для партії імпорту, але збій будь-якого кроку відхиляє виклик (зроблені позначки лишаються, повтор
  ідемпотентний): import-sessions записує збій на партії й пропонує «Шукати пари знову».
- Маршрут `POST /v1/refund-pairs` (`confirmRefundPair`, IMP-03 п. 10; дозвіл `household.data.write`: переглядач, радник і
  учасник з областю — 403; інший простір — 404; той самий прапорець і ключ): тіло `purchaseId`, `refundId` → 201 `categoryTaken`;
  не вільна транзакція — 400 `not_free`, не покупка з поверненням за правилом — 400 `not_a_refund_pair`, уже в парі — 400
  `already_paired` (дві одночасні вимоги лишають одну пару). Маршрут `DELETE /v1/refund-pairs/{refundId}` (`unpairRefund`) → `categoryRestored`.
  Транзакції підтвердженої пари не є стороною пропозиції переказу в маршруті `GET /v1/transfer-proposals`.
- `createTransferMatchingServices({ …, refunds? })` — `RefundDeps`: `sides` (`refundCandidates`, `refundSides` модуля
  transactions) і `categories` (`createRefundCategories` модуля categorization); без нього список без пар «повернення», а два маршрути — 500.
- Маршрути `POST /v1/hold-pairs` (`confirmHoldPair`, IMP-03 п. 11; ті самі права, прапорець і ключ, що в повернення): тіло
  `holdId`, `chargeId` → 201; не вільна — 400 `not_free`, не холд зі списанням за правилом — 400 `not_a_hold_pair`, уже в парі
  будь-якого виду — 400 `already_paired`; `DELETE /v1/hold-pairs/{holdId}` (`unpairHold`) → `holdRestored`. Аудит
  `transfer-matching.hold-pair` (лише ідентифікатори). `createTransferMatchingServices({ …, holds? })` — `HoldDeps`: `sides`
  (`holdCandidates`, `holdSides`), `settlement` (`createHoldSettlement`) і `audit`; без нього список без пар «холд → списання», а маршрути — 500.
- `createRefundPairLookup(db)` → `RefundPairLookup` (`pairedIds`, `inPair`; IMP-03 п. 12): транзакції підтверджених пар повернення і «холд → списання».
  `ProposalDeps.paired` (необов'язкове; `pairedIds`) прибирає їх зі сторін пропозицій переказу і кандидатів «Позначити як
  переказ» у всіх читаннях; `inPair` — порт `inRefundPair` модуля transactions: сторона такої пари не є ногою переказу
  (400 `in_transfer`). Підтвердження і «Роз'єднати» пишуть запис аудиту `transfer-matching.refund-pair` (`RefundDeps.audit`;
  лише ідентифікатори). Запис пари, зміна категорії й аудит — у різних базах модулів: збій категорії чи аудиту відкочує
  пару; збій коміту пари після них лишає категорію без пари (її можна змінити вручну).
- «Не пара» для повернення і холду (IMP-03 п. 10, 11, 12, 19): `POST /v1/refund-pairs/dismiss` (`purchaseId`, `refundId`) і
  `POST /v1/hold-pairs/dismiss` (`holdId`, `chargeId`) → 200; ті самі права, прапорець і ключ, що в «Підтвердити» (переглядач,
  радник, учасник з областю — 403; інший простір — 404); пара поза правилом — 400 `not_a_refund_pair` / `not_a_hold_pair`,
  не вільна — `not_free`, уже в парі — `already_paired`. Пара більше не пропонується, навіть після «Роз'єднати»; повторно —
  нічого не змінюється. Аудит `transfer-matching.refund-pair-dismissal` / `hold-pair-dismissal` (лише ідентифікатори).
- `GET /v1/transfer-pairs` («Підтверджені», п. 18) містить і підтверджені пари повернення та холду: кожен елемент має
  `pairKind` (`transfer`, `exchange`, `refund`, `hold`); `id` — те, що бере «Роз'єднати» (`DELETE /v1/refund-pairs/{id}`,
  `/v1/hold-pairs/{id}`); `fee`, `currencyDifference`, `rate`, `feeCategoryId` для них null; `count` — усі пари.
- Сторони пар у `GET /v1/transfer-proposals` і `GET /v1/transfer-pairs` несуть `counterparty`, `description` (з текстом
  банку імпортованої операції) і `categoryId` (IMP-03@PoC п. 35). Читає порт `createTransferMatchingServices({ …, sideFacts? })`
  — `SideFacts`: `texts` (`pairingTexts` модуля transactions) і `categories` (`categoriesOf` модуля categorization), по
  одному пакетному читанню на відповідь; тексти не логуються. Без порту — лише тексти самих списків пар, без категорії.
- `createPairBulkActions({ db, proposals, refunds, holds, pairing, listsPurchases, enabled })` → `{ targets, actions }` для
  `createBulkActionsServices` (IMP-03 п. 32, 33): сутність `transfer-proposals`, дії `proposals.confirm` («Підтвердити»,
  «Підтвердити всі» — фільтр `unambiguous.eq:true`) і `proposals.not-pair` («Не пара»). Неоднозначність картки не
  входить у її версію: «Підтвердити» перевіряє її в чергу запису (`stillHolds`).
- `createTransferMatchingErasure(db).eraseHousehold(householdId)` — стирання підтверджених пар повернення і холду та їхніх «Не пара» (NFR-12@poc FR 3).
- `MATCH_WINDOW_DAYS` (3), `FEE_MAX_SHARE` (0,02), `CROSS_CURRENCY_MAX_SHARE` (0,03) — правило п. 5 (`domain/matching.ts`);
  `RATE_CLOSE_SHARE` (0,01) — межа `within-1` (IMP-03 п. 4).
- Пропозиції всіх трьох читань (маршрут, `countFor`, `pendingSides`) — уже з оцінкою від 55 і один-до-одного (IMP-03 п. 3,
  п. 12).

## Залежності

Шар: subject. Модулі: categorization, fx-rates, transactions (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `transfer_matching`; міграції — `adapters/db/migrations/NNNN_slug.sql`. Таблиця `refund_pairs` (0001): підтверджена пара
повернення (`refund_id`, `purchase_id`; операція — в одній парі щонайбільше) і попередня категорія повернення (`before_*`,
`carried_version`), щоб «Роз'єднати» її повернув. Лише ідентифікатори, без зовнішніх ключів між схемами.
Таблиця `pair_dismissals` (0003): «Не пара» для повернення (`kind` `refund`; `first_id` — покупка, `second_id` — повернення) або
холду (`kind` `hold`; холд, списання). Транзакційні «Не пара» переказів — `transactions.transfer_dismissals`.

Переказ з двох рядків таблиці (IMP-03@main-flows п. 1, 8, 14, 17, AC1, AC2, AC4; BUD-12@main-flows п. 1; G6 ч. 3): рядок із позначкою переказу
в колонці користувача зберігається в `transactions.table_transfer` (міграція 0026). Після застосування партії (`pairAfterImport`, «Шукати пари знову»)
`markTableTransfers` (`application/table-transfers.ts`) бере вільні позначені рядки партії (`tableTransferSides`) і `tableTransferPairs`
(`domain/table-transfers.ts`) складає пару лише коли списання й зарахування — на різних рахунках, в одній валюті, рівні за сумою, не далі
`MATCH_WINDOW_DAYS` одне від одного й пара єдина з обох боків; інакше — пропозиція в «Парах». Позначка йде через `TransferMarking.mark` (той самий журнал і
аудит, що «Підтвердити»), тому залишки не рахуються двічі; повторний запуск нічого не міняє. Прапорець `transactions.transfers` вимкнено — пар немає.
Позначений рядок без пари, що не є стороною відкритої пропозиції, через `ONE_SIDED_AFTER_DAYS` дні ставить прапорець `one_sided` з ознакою `table-transfer`.
