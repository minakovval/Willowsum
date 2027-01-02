# Модуль categorization

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Категорія транзакції і її джерело, автоматичне визначення категорії і правила користувача.

Домен каталогу ARC-01: Гроші. Реліз, з якого модуль у каталозі: PoC.

Транзакція належить модулю `transactions`; тут — лише її категорія і джерело категорії за непрозорим ідентифікатором
транзакції. Категорії частин розділеної транзакції — у `transactions` (BUD-01 п. 6). Дерево категорій — `categories`.

IMP-01@poc п. 17: словник ключових слів імпорту (`keyOfImportKeyword`) віддає `loan-interest` («відсотки», «interest») лише для списання (від'ємна сума) на рахунку виду «Кредит» (`RuleDeps.accounts.kindOf`): відсотки банку за кредитом — витрата в «Відсотки за кредитами».

## Вимоги

BUD-14@main-flows п. 2–6 (G8 ч. 2: об'єднання правил, лише сервер; п. 7–9 — рядки G6/G7).

BUD-01@poc b) (хвиля 2, рядок 20 — серверна частина): п. 1 («Без категорії» — стан, а не категорія; повернення
отримує категорію покупки), 4 (джерело категорії зберігається; пріоритет джерел — `pickCategory`, `proposalApplies`),
6 (розділена — категорії частин), 8 (об'єднання переносить транзакції — подія `categories.merged`), 9 (категорія з
дерева простору), 12 (відповідь «категорія в ужитку»); AC8, AC12, граничний випадок 3; зміна вручну лише цієї
транзакції (п. 5 без перемикача). DAT-03@poc п. 2, AC1 (#272 п. 1): дія «Змінити категорію» на цілі «транзакції».
Джерело «з файлу» (BUD-01@main-flows п. 2, G6 ч. 1; міграція 0015): `file` стоїть після `manual` у `CATEGORY_SOURCES`; `manual` і `file` захищені
(`isProtectedSource`, `proposalApplies`): правило, «як раніше», банк і словник їх не замінюють, «Застосувати до наявних» лічить їх окремо
(`skipped.file`, результат елемента `file`), «як раніше» (`manualAmong`, `lastManualCategory`) бере і ручні, і з файлу. Запис категорії з рядка
таблиці й виключення з «До розбору» — наступні частини G6.
G6 ч. 2: завдання `transactions.created` з `fileCategoryId` (категорія, яку людина вирішила створити для мітки файлу) викликає `applyImportCategories(…, { categoryId, only })`: категорія «з файлу» — перше джерело, вище правила, і діє також при вимкненому `categorization.import-categories` (`only`); ручна й «з файлу» не замінюються; недоступна категорія не дає нічого.

Імпорт (цей зріз): п. 4 (джерела «як раніше», «з банку», «за словником» для імпортованої транзакції), AC1, AC9–AC11 — крок
`applyImportCategories` у задачі `transactions.created` після правил (прапорець `categorization.import-categories`):
остання ручна категорія мерчанта в просторі (за контрагентами мерчанта, індекс `transactions_by_counterparty`, без ліміту на кількість ручних змін), категорія
банку зі стовпця виписки (`transactions.bank_category`, словник назв `domain/dictionary.ts`), код MCC (`transactions.mcc`)
довідник відомих магазинів і сервісів і ключові слова назви мерчанта (MCC → довідник → ключові слова, усі «за словником»); категорія — системна за стабільним ключем (об'єднана — її ціль). Не імпортована
(ручна) транзакція цих кроків не проходить. Далі: збіг категорії банку з власною (перейменованою чи створеною)
категорією простору за назвою, стовпець «Категорія» без слова «банку» в заголовку, правила
і перемикач «Застосувати до всіх…» (BUD-14, рядок 23; п. 5, AC2), пари переказів «Переказ» (п. 7, AC4 —
`transfer-matching`), колонка й фільтр «Категорія» списку транзакцій, UI (рядок 118).

BUD-14@main-flows FR 10, AC14–AC18 (довідник відомих магазинів): `keyOfMerchant(очищена назва, текст банку, сума,
рахунок-кредит)` у `domain/known-shops.ts` — довідник, а якщо назва йому невідома, ключові слова (`domain/dictionary.ts`);
довша ключова фраза перемагає коротшу назву довідника («Amazon Prime», «Carrefour gasolinera»). Довідник — лише витрати;
збіг з повною назвою (числа не рахуються) або з її початком цілими словами, найдовший перемагає; назви з `exact` — лише
повністю. Дані: `domain/known-shops.json` — генерує `pnpm --filter @willowsum/api shops:update --from <nsi.min.json>` (`--from` обов'язковий)
(`scripts/lib/known-shops.ts`: типи, країни, винятки, перелік мереж, що збігаються з початком назви; закріплена версія
name-suggestion-index, BSD-3-Clause, `docs/legal/third-party-licences.md`), руками не редагується;
`domain/known-shops-hand.ts` — лише блокування (маркетплейси, універсальні магазини, магазини застосунків). API нічого не
завантажує.

BUD-14@main-flows FR 11, AC19–AC27 (база закладів світу, останнє джерело перед «Без категорії», «за словником»): порт
`PlacesPort.find(name, countries, cells?)` (`application/places.ts`), читач з диска `adapters/places.ts` (двійковий пошук;
брак чи пошкодження файлу — «не відомо», без помилки), правила — `domain/places.ts` і `domain/purchase-place.ts`: місто з тексту, інакше із сусідніх витрат рахунку
(`TransactionRuleInputs.around`), міста — `adapters/cities.json` (`PlacesPort.cities`); без міста — країни валюти операції;
одна названа категорія в усіх записах, без загальних слів, переказів за MCC і назв, за які відповідають довідник, MCC чи категорія банку. Тека —
`categorizationRulePorts({ placesDir })`, з `WS_PLACES_DIR`; без неї джерела немає. Файли готує й завантажує
[`tools/places`](../../../../../tools/places/README.md).

BUD-14@poc b1) (хвиля 2, рядок 23 — серверна частина, перший зріз): п. 4 (серверна частина: правила в порядку
пріоритету, «Застосовано: N», «Увімкнено», «Змінити правило», порядок «#» / «Вище» / «Нижче»), 5 (умови «Мерчант», «Опис»,
«Сума», «Рахунок»; «Лише для рахунків»; дія — категорія), 7 («Показати» і N наявних, що підходять, без змін; без прапорця
минулі транзакції не змінюються), 8 (нові транзакції — перше правило, що підходить), 9 (ручна категорія не
перезаписується), 10 («Потребує уваги», об'єднання категорій переписує правила), 11 (попередження про ідентичні умови),
12 (дії «приховати» немає), 13 (серверна частина: правило, що задало категорію); AC7, AC8, AC9, AC12, AC14 (серверна
частина). Далі (зріз b2): «Застосувати до N наявних транзакцій» однією операцією (до 500 — одразу, понад 500 — у фоні),
«Відмінити» 7 днів, «Пропущено: ручні зміни» (п. 7, AC2, AC4–AC6, AC15, граничні випадки 1 і 5), дія «теги» і
«Застосовано правила: №…» з кількох правил (п. 8, AC3) — після тегів транзакцій BUD-13; UI — рядок 120.

BUD-14@poc b2) (хвиля 2, рядок 23 — серверна частина, другий зріз): п. 5 (дія «теги»), 7 («Застосувати до N наявних
транзакцій» однією операцією: до 500 — одразу, решта — у фоні з прогресом; «Відмінити» 7 днів — лише незмінене відтоді),
8 (кожен атрибут — від першого правила, що його задає; «Застосовано правила: №…»), 9 (ручна категорія лишається, теги
правила додаються; «Пропущено: ручні зміни»), 15 («Видалити» правило); AC2–AC6, AC15, AC17, граничні випадки 1 і 5.

BUD-21@poc c) (хвиля 2, рядок 235 — серверна частина): п. 9 (мерчант рядка — очищенням модуля merchants, лише
читання), 10 (виведення над усім масивом після підтвердження: до 2 000 рядків — у запиті, більше — у фоні з прогресом;
20 000 рядків — до 60 с), 11 (детермінований рушій, лише умови редактора правил), 12 (порядок кандидатів), 13 (оцінка й
пороги), 14 (винятки у файлі), 15 (зміна звички), 17 (теги); AC11–AC17, AC19, AC29, AC31, граничні випадки 7 і 10.
Далі: пропозиції «Переказ» (п. 16, рядок 236), перевірки, наявні правила, прийняття й відхилення (п. 18–20, 22, 23,
рядок 237), сторінка «Пропозиції правил» (п. 21, UI).

BUD-21@poc d) (хвиля 2, рядок 236 — серверна частина; відповідь власника 2026-11-27, питання 1, варіант б): п. 16
(рядки-перекази файлу отримують службову категорію «Переказ» простору і йдуть тим самим рушієм з тими самими порогами;
пропозиція з нею — група «Переказ», `action: transfer`; правило «категорія „Переказ“» на новій транзакції не дає
категорії й не робить її переказом — транзакція отримує позначку «односторонній переказ» модуля transactions з доказом
`category-rule` і чекає «Це переказ» / «Це не переказ» на вкладці «Пари»; підтверджена пара має перевагу), AC18
(серверна частина: правило створюється прийняттям, рядок 237), граничний випадок 11. Далі: прийняття пропозицій і
застосування до наявних (рядок 237: запуск правила «Переказ» нічого не змінює — `categoryAllowed`).

BUD-21@poc e) (хвиля 2, рядок 237 — серверна частина): п. 18 (перевірка на історії: правила з ранніх 80 % рядків за
датою — впевнені пропозиції в їхньому порядку — на пізніх 20 %; покриття й збіг; під 50 рядків — «історія закоротка»),
19 (скільки наявних транзакцій простору підходить кожній пропозиції; попередження про описи — від 50 імпортованих з
виписок, усі пропозиції разом підходять менше ніж 10 %), 20 (пропозиція з тими самими умовами й категорією, що наявне
правило, не показується; з іншою — конфлікт з номером правила, не вибрана; порядок прийнятих), 22 (прийняття у звичайні
правила «з історії» нижче наявних, створення тегів, «Застосувати до наявних» одним запуском з «Відмінити» 7 днів), 23
(«Відхилити» назавжди), граничний випадок 8 (категорію видалено — прийняття відмовлено з причиною; об'єднано — цільова);
AC20–AC26, AC28; BUD-14@poc п. 16 (серверна частина: `origin` правила і кількість неприйнятих пропозицій). Рішення
ведучого — `docs/decisions/log/2026-11-28-bud21e-acceptance.md` (наявна транзакція, якій першим підходить прийняте
правило «Переказ», лишається як є — питання власнику).

FIN-03@poc (issue #438 — серверна частина S-048, крок 2): п. 30 (вибір відомого контрагента підставляє категорію за
правилом або «як раніше» — остання ручна категорія мерчанта; категорія біля кожного відомого контрагента), п. 31 (перша
група списку «Категорія» — «Часто для <мерчанта>» або «Нещодавні»). Джерело «як раніше» для нових транзакцій (FR 15 у
`transactions.created`) — далі, як і раніше.

## Публічний інтерфейс

`index.ts`:

- `categorizationModule` — маршрути (прапорець випуску і ключ функції `categories.tree`, як у дерева категорій; дозвіл
  читання `household.data.read`, зміни — `household.data.write`; простір — лише сесії; транзакція чи категорія іншого
  простору — як неіснуючі; учасник з областю: «Транзакції» закриті політикою видимості за замовчуванням — читання 404,
  зміни 403):
  - `GET /v1/transactions/{transactionId}/category` (`getTransactionCategory`) → `transactionId`, `categoryId` (null —
    «Без категорії»), `source` (`manual` «вручну», `file` «з файлу», `rule` «за правилом», `merchant` «як раніше», `bank` «з банку»,
    `dictionary` «за словником», `none` «немає»). Транзакція, якої немає в просторі, — 404.
  - `PUT /v1/transactions/{transactionId}/category` (`setTransactionCategory`) — `{ categoryId }`: категорія «вручну»
    лише цієї транзакції (AC8); null — «Без категорії» (`none`). Категорія — з дерева простору через `CategoryDirectory`
    (до транзакції модуля): іншого простору, невідома, об'єднана чи службова — 400 `categoryId: not_found`; прихована —
    можна; тип категорії зі знаком суми не звіряється (повернення, п. 1). Сторона переказу — 409
    `TRANSACTION_IN_TRANSFER`, розділена — 409 `TRANSACTION_SPLIT`, злитий дубль — 409 `TRANSACTION_MERGED`; рядок
    вставив одночасно інший запит — 409 `VERSION_CONFLICT`. Без змін — нічого.
  - `GET /v1/transactions/{transactionId}/category` також повертає `rule` (BUD-14 п. 13: `{ id, position }` правила, що
    задало категорію зі джерелом `rule`; інакше поля немає) і `appliedRules` (BUD-14 п. 8, AC3: «Застосовано правила:
    №…» — правило категорії й правило тегів у поточному порядку; немає — поля немає).
- Правила категорій (BUD-14 b1; прапорець випуску і ключ функції `categorization.rules` «правила», потребує
  `transactions.merchants`; дозвіл читання `household.data.read`, зміни — `household.data.write`; учасник з областю —
  404; правило, категорія чи рахунок іншого простору — як неіснуючі). Правило: `id`, `position` (1 — найвищий
  пріоритет), `conditions` (1–10: `merchant` / `description` — `equals` / `contains`, 1–200 символів одним рядком, без
  урахування регістру; `oneOf` (BUD-14@main-flows п. 1, «одне з») — `values`, поле дорівнює будь-якому зі значень: 1–100
  значень на всі умови правила разом, кожне як текст інших операторів, без повторів з точністю до регістру; `amount` — `equals` / `greater` / `less`, `{ amount, currency }` додатне, не більше знаків, ніж у
  валюти, порівнюється із сумою без знака в тій самій валюті; `account` — `equals`, ідентифікатор рахунку), `accountIds`
  («Лише для рахунків», до 20), `categoryId`, `enabled`, `needsAttention` (`category_deleted` / `account_deleted` / null),
  `appliedCount`, `tags` (п. 5: теги, які правило додає, за назвою — 0–20, кожен 1–60 символів одним рядком, той самий без
  урахування регістру — раз). «Опис» — оригінальний опис банку (контрагент транзакції).
  - `GET /v1/category-rules` (`listCategoryRules`) → `items` у порядку пріоритету.
  - `POST /v1/category-rules` (`createCategoryRule`) — `{ conditions, accountIds?, categoryId, enabled? }` → 201 правило
    з `duplicateOf` (п. 11: правило з ідентичними умовами вищого пріоритету або null; збереження не блокується). Нове —
    останнє в порядку. Понад 500 правил — 422 `LIMIT_REACHED` (`limit: 500`). Категорія поза деревом простору, об'єднана
    чи службова — 400 `categoryId: not_found`; рахунок не простору — 400 `accountIds` / `conditions.N.value: not_found`.
  - `PATCH /v1/category-rules/{ruleId}` (`updateCategoryRule`) — ті самі поля, кожне необов'язкове (`enabled` —
    «Увімкнено») → правило з `duplicateOf`; минулі транзакції не змінюються (п. 7).
  - `POST /v1/category-rules/{ruleId}/move` (`moveCategoryRule`) — `{ position }` (1…n; більше — 400
    `position: out_of_range`) → усі правила в новому порядку.
  - `DELETE /v1/category-rules/{ruleId}` (`deleteCategoryRule`, п. 15, AC17) → `{ deleted: true }`: правило зникає, інші
    зберігають порядок (позиції 1…n); транзакції лишаються з категорією («за правилом») і тегами, посилання на правило
    (`rule_id`, `tag_rule_id`) знімається без нової версії рядка. Запис аудиту `delete` (умови й теги замасковано).
  - `POST /v1/category-rules/{ruleId}/apply` (`applyCategoryRule`, п. 7, 9; AC2, AC4, AC5, AC15) — `{}` → 201 звіт
    запуску: ті самі N, що «Показати»; до 500 — у запиті частинами по 100, решта — у фоні (`background`). Ручна категорія
    лишається (`skipped.manual`), теги додаються; будь-яка інша категорія замінюється на категорію правила «за правилом».
    Інший запуск простору виконується — 409 `RULE_RUN_RUNNING`; правило «Потребує уваги» — 409 `RULE_NEEDS_ATTENTION`.
  - `POST /v1/category-rules/apply-uncategorized` (`applyCategoryRulesToUncategorized`, п. 18; AC18, AC19, AC22–AC26) — `{}` → 201
    звіт запуску: усі увімкнені правила за пріоритетом (`rulesFor`: категорія з першого правила, що її ставить і не
    потребує уваги, теги з першого з тегами; суб'єкт — `subjectOf`, як для нових транзакцій) лише по транзакціях без
    категорії серед найновіших `scanMax`. Імпортованій транзакції, якій жодне правило не дало категорії, її дають
    джерела імпорту (`importChoice`, спільна з `applyImportCategories`): «як раніше», «з банку», «за словником»; у
    запису — `category_source` і `rule_id = null`, у транзакції — справжнє джерело, тегів немає. Читання — сталою
    кількістю запитів (`lastManualByMerchant`, дерево категорій один раз). Введена вручну — лише правила; прапорець
    `categorization.import-categories` вимкнено — лише правила. Без жодного джерела транзакція не входить. Той самий запуск
    (`rule_runs.uncategorized`, `ruleId` у звіті `null`, у записів — власні правила, як у запуску прийняття BUD-21 п. 22),
    ті самі 500 одразу і фон, та сама «Відмінити» (`undo`) до 7 днів. Категорія, що з'явилась до обробки запису (вручну
    чи іншим правилом), лишається (`skipped.manual` / `unchanged`), теги теж не додаються. Інший запуск — 409
    `RULE_RUN_RUNNING`; повторний виклик знаходить лише те, що ще без категорії. Права як у `apply`: запис, не обмежений
    учасник — 404/403. Запис аудиту `categorization.rule-run` з полем `scope = uncategorized`.
  - `GET /v1/category-rule-runs` (`listCategoryRuleRuns`, 20 найновіших) і `GET /v1/category-rule-runs/{runId}`
    (`getCategoryRuleRun`) — звіт: `status` (`running`, `completed`, `undoing`, `undone`), `count`, `processed`
    («Оброблено X з N»), `changed`, `skipped` (`manual`, `unchanged`, `unavailable`), `truncated`, `undo` (`available`,
    `until`, `restored`, `notRestored`), `createdAt`, `endedAt`.
  - `POST /v1/category-rule-runs/{runId}/undo` (`undoCategoryRuleRun`, AC6, граничний випадок 5) — «Відмінити» до 7 днів
    після `endedAt`, один раз: категорія повертається, якщо версія рядка та, що лишив запуск; теги — якщо вони ті самі;
    інакше — «не відновлено». 409 `RULE_RUN_UNDO_EXPIRED` («Час для відміни минув»), `RULE_RUN_UNDONE` («Запуск уже
    відмінено»), `RULE_RUN_RUNNING`. Понад 500 записів — у фоні (`undoing`).
  - `POST /v1/category-rules/matches` (`matchCategoryRule`) — `{ conditions, accountIds? }` → `count`, `totals` (сума зі
    знаком за валютами), `items` (до 100 найновіших: `transactionId`, `accountId`, `date`, `amount`, `counterparty`),
    `truncated`. Перевіряються найновіші 20 000 показаних транзакцій простору (не сторони переказу, не розділені, не
    злиті); нічого не пише.
- Підказки категорії «Нової транзакції» (FIN-03@poc FR 30, FR 31; прапорець випуску і ключ функції
  `categorization.suggestions`, потребує `categorization.rules`; дозвіл `household.data.read`; учасник з областю — 404;
  лише читання: нічого не пишеться, мерчант не народжується):
  - `GET /v1/category-suggestions` (`getCategorySuggestions`; `counterparty?` — один рядок до 200 символів, `accountId?`,
    `amount?` без знака разом із `currency`, `type?` `expense` / `income`) → `merchant` (показана назва мерчанта
    контрагента або null), `suggestion` (`{ categoryId, source: rule | merchant, rule: { id, position } | null }` або null),
    `top` (`{ kind: frequent | recent, merchant, categoryIds }`, до 3), `merchants` (відомі мерчанти простору з підказкою,
    за назвою; не більше 100 (`MERCHANTS_MAX`): спершу ті, назва яких містить `counterparty`, далі найновіші), `truncated`. Історія — найновіші `scanMax` показаних транзакцій простору (як у «Показати» правил). Порядок
    підказки: перше ввімкнене правило без «Потребує уваги», що підходить (правило на «Сума» чи «Рахунок» — лише з `amount` чи
    `accountId`), потім остання категорія «вручну» цього мерчанта. Категорія пропонується, лише якщо вона в ужитку, не
    прихована і (з `type`) того самого типу. «Часто для» — категорії мерчанта за кількістю (нічия — новіша); без відомого
    мерчанта чи без його категорій — «Нещодавні» (різні категорії найновіших транзакцій). Без `amount` і `currency` разом — 400.
- `createCategorizationServices({ transactions, categories, audit, rules?, scanMax?, clock? })` → `CategorizationServices` — порти
  маршрутів (`src/api.ts` → `ctx.services`; `main.ts`): `TransactionLookup` модуля transactions, `CategoryDirectory`
  модуля categories, журнал аудиту; `rules` — `categorizationRulePorts({ accounts, merchants, inputs, tags? })` з
  `AccountDirectory`, `MerchantDirectory`, `TransactionRuleInputs` і `TransactionRuleTags` (без перших трьох маршрути
  правил — 500; без `tags` правила не додають тегів; `transfers` — `{ flagging: OneSidedFlagging, enabled }` для правила
  «категорія „Переказ“», BUD-21 п. 16: без нього чи з вимкненими прапорцями `categorization.history-rules` і
  `transactions.transfers` таке правило нічого не робить); `clock` — час запусків і 7 днів «Відмінити». Правило з
  категорією «Переказ» не «Потребує уваги» (`isTransferCategory`), але редактор правил (`POST`/`PATCH`) цієї категорії
  не приймає (`categoryId: not_found`): такі правила створює лише прийняття пропозиції «Переказ» (рядок 237). На новій
  транзакції воно вирішує атрибут «категорія» (перше правило, що його задає), тож нижче правило категорії не дає;
  позначка — `CATEGORY_RULE_EVIDENCE` (`category-rule`), запис аудиту системи модуля transactions.
- Правила з історії, головні потоки (BUD-21@main-flows, G7 ч. 2, лише сервер): навчальний масив виведення — усі придатні
  транзакції простору з категорією «з файлу» за весь період (`application/space-history.ts`, `createSpaceLearningSource`;
  ідентифікатори — `transaction_categories` з `source = 'file'`, самі транзакції — `TransactionRuleInputs`, лише читання;
  текст транзакції не показується; рядки, які таблиця позначила переказом, — `tableTransfers`, вони входять як перекази, а не як категорія; теги рядка — назви тегів тієї самої транзакції, G7 ч. 5). Запуск, як і раніше, належить партії
  (її існування — `existing`); простір без таких транзакцій лишає рядки самого файлу. Кожна пропозиція має `totals` —
  загальну суму рядків правила за валютами (десяткові рядки, `history_suggestions.totals`, `0016_suggestion_totals.sql`).
- Виведення правил з файлу історії (BUD-21@poc c; прапорець випуску і ключ функції `categorization.history-rules`, як у
  файлу історії; дозвіл читання `household.data.read`, запуску — `household.data.write`; учасник з областю — 404;
  партія чи виведення іншого простору — як неіснуючі):
  - `POST /v1/category-rule-derivations` (`startHistoryDerivation`) — `{ batchId }` підтвердженої партії файлу історії →
    201 `{ derivation, started }`: до 2 000 рядків (`DERIVATION_FOREGROUND_MAX`) виведено до відповіді, більше — у фоні
    (`background`); поки виведення цієї партії триває — воно саме, `started: false` (EC10). Партії немає, вона не
    підтверджена чи видалена — 404. Запис аудиту `categorization.history-derivation` / `create` (`batchId`, `count`,
    `status`; без вмісту файлу).
  - `GET /v1/category-rule-derivations/{derivationId}` (`getHistoryDerivation`) → `derivation` (`status` `running` /
    `completed` / `failed`, `count`, `processed` — «оброблено X з N рядків», `background`) і `suggestions` у порядку:
    `kind` (`confident` / `conflicting`), `action` (`transfer` — група «Переказ», `categoryId` — «Переказ» простору;
    `category` — інша, п. 16), `conditions` (умови редактора: `merchant` `equals`, `description` `contains`,
    `amount` `greater` / `less` з валютою, `account` `equals`), `categoryId`, `matched` (N), `agreeing`, `since` (дата
    зміни звички), `tags`, `evidence` (рядки файлу, перші 100), `mcc` (п. 32: найчастіший MCC рядків пропозиції та їх кількість — лише доказ, не умова; null — у файлі немає колонки MCC), `exceptions` (винятки у файлі — дата, сума, опис із
    замаскованими IBAN і картками, категорія; перші 100 і кількість). Партію видалено — 404 (п. 24).
  - BUD-21 п. 30: внутрішня помилка виведення (`executeDerivation`) одразу завершує його `failed` без пропозицій, з
    записом аудиту `categorization.history-derivation` / `update` (`status` `running` → `failed`) і подією логу
    `categorization.history_derivation_failed` (WARN, лише клас помилки); якщо записати й це не вдалося — помилка йде
    далі (задача повторюється). Виведення, «оброблено X» якого не змінювалось 5 хвилин (`DERIVATION_STALL_MS`,
    `derivationStalled`, `history_derivations.progress_at`), стає `failed` так само, щойно його читають (`GET …/{id}`,
    `GET /v1/category-rule-derivations`, `failIfStalled`) або запускають знову — тоді воно не тримає нового запуску;
    пізній кінець запуску нічого не змінює (EC17).
    BUD-21 e: також `check` (п. 18: `status` `ready` / `too_short`, `rows`, `covered`, `agreeing`, `minimum` 50; null —
    виведено до рядка 237), `existing` (п. 19: `imported`, `matched`, `descriptionsDiffer`, `truncated` — найновіші
    20 000 транзакцій), а в кожної пропозиції `existing` (кількість наявних), `conflict` (`ruleId`, `position`),
    `selected` (впевнена, без конфлікту, категорія не видалена) і `categoryDeleted` (п. 21, граничний випадок 8).
    Пропозиції, прийняті як правила (ті самі умови й категорія) чи відхилені, не показуються; категорію об'єднано —
    цільова.
  - `GET /v1/category-rule-derivations` (`listHistoryDerivations`, BUD-14 п. 16) → сторінка (`cursor`, `limit` як у
    кожного списку, ARC-07 п. 4; нові зверху) з останнім виведенням кожної партії й кількістю неприйнятих пропозицій
    (`pending`); `pending` разом — по всіх файлах, а не лише по сторінці.
  - Межі запусків (рішення ведучого 2026-11-30, #762, пункт 1; вимоги числа не дають): не більше 3 запусків простору
    водночас (`DERIVATIONS_RUNNING_MAX`; четвертий старт — 422 `LIMIT_REACHED`, `limit` 3; підтвердження файлу це не
    ламає) і 3 останні завершені запуски файлу (`DERIVATIONS_KEPT_PER_BATCH`; старіші з пропозиціями видаляються при
    новому старті). Задача виведення, що застала вимкнений прапор `categorization.history-rules`, нічого не виводить:
    запуск завершується невдалим (без пропозицій), задача виконана.
  - `POST /v1/category-rule-derivations/{derivationId}/matches` (`matchHistorySuggestions`, п. 22) — `{ suggestions:
[{ ordinal, rule? }] }` → `{ count, transfers, truncated }`: N діалогу «Застосувати до N наявних транзакцій, що
    підходять» (кожна транзакція раз; `transfers` — ті, яким першим підходить правило «Переказ»).
  - `POST /v1/category-rule-derivations/{derivationId}/accept` (`acceptHistorySuggestions`, п. 22, п. 20, AC24–AC26) —
    `{ suggestions: [{ ordinal, rule? }], apply }` → 201 `{ rules: [{ id, position }], tagsCreated, transfers, run }`:
    звичайні правила з `origin: history` нижче наявних у порядку п. 20 (більше умов, більше N, назва), однією
    транзакцією під замком правил; `rule` — зміна олівцем (умови, «Лише для рахунків», категорія, теги; перевірка як у
    редактора; «Переказ» — лише власна категорія пропозиції). Відсутні теги створює модуль transactions після коміту
    (`createTags`, запис аудиту `transactions.tag` / `create`). З `apply` — один запуск правил (`derivationId`; кожен
    запис бере перше прийняте правило, що підходить, для категорії і перше з тегами для тегів; ручні — пропущено;
    до 500 записів у запиті, решта — задачею `categorization.rule-run-part`), «Відмінити» 7 днів як у BUD-14 п. 7.
    Помилки: `HISTORY_SUGGESTION_CATEGORY_DELETED` (409, `suggestions.<i>.ordinal: category_deleted` — нічого не
    записано), `HISTORY_SUGGESTIONS_CHANGED` (409 — пропозицію вже прийнято іншим запитом), `HISTORY_DERIVATION_NOT_COMPLETED`
    (409), `LIMIT_REACHED` (422), `RULE_RUN_RUNNING` (409). Запис аудиту `categorization.history-derivation` / `update`
    (`accepted`, `runId`) і `categorization.rule` / `create` (`origin: history`) кожного правила.
  - `POST /v1/category-rule-derivations/{derivationId}/suggestions/{ordinal}/reject` (`rejectHistorySuggestion`, п. 23,
    AC28) → `{ rejected }`: ключ умов і категорія в `history_rejections` — пропозиція не показується ні тут, ні в
    наступних виведеннях (також після видалення файлу); запис аудиту з `rejected` і замаскованими умовами.
  - `POST /v1/category-rule-acceptances/{acceptanceId}/undo` (`undoCategoryRuleAcceptance`, BUD-21@main-flows FR 11):
    «Відмінити» прийняття «з історії» → `{ derivationId, batchId, rulesRemoved, run }`; видаляє ще наявні правила цього
    прийняття і запускає відміну запуску (категорії, не змінені після запуску, повертаються; решта лишається). Право
    `household.data.write`, обмежений доступ — 403, прапорець `categorization.rules` вимкнено — 404; 409
    `RULE_RUN_RUNNING` / `RULE_RUN_UNDO_EXPIRED` (7 днів від прийняття) / `RULE_RUN_UNDONE`. Запис аудиту
    `categorization.history-derivation` / `update` (`undone` — скільки правил видалено).
  - `/matches` має `withoutCategory`; `/accept` повертає `acceptanceId`, `summary { rules, categorized }`, `undoUntil`.
    FR 12: застосування лише до транзакцій без категорії (також у фоновій частині — запис, що отримав категорію
    після плану, пропускається).
  - Ці три маршрути — також за прапорцем `categorization.rules` (перевірка в обробнику,
    `createCategorizationServices({ …, flags })`; вимкнено — 404).
  - Рушій — `deriveSuggestions` (domain/history-derivation.ts): мерчанти, уточнення змішаного мерчанта (поріг суми,
    рахунок, слово опису — найчистіші групи), слова й фрази опису; рядки, пояснені раніше, далі не рахуються.
- `createImportMerchants(merchants: Pick<MerchantDirectory, "knownMerchants">)` → `ImportMerchants { merchantsOf(householdId, descriptions, counterparties?) }` — BUD-14@poc п. 19 (рішення власника 2026-12-01): мерчант рядка імпорту з тексту опису за правилом історії (`rowMerchants`, BUD-21 п. 9; очищення — `knownMerchants` лише читання); null — порожній текст, нічого не лишилось після очищення чи загальна фраза. Викликає `import-sessions` через `apply.merchants`.
- `createHistoryDerivations({ db, source, merchants, transfers, audit, newId, clock? })` → `{ start(householdId, actorId, batchId) }` —
  порт `HistoryServices.derivation` модуля import-sessions (`src/main.ts`): підтвердження файлу історії запускає
  виведення (AC7). `source` — `HistoryRowsSource` (`createHistoryDerivationRows` модуля import-sessions: категоризовані
  рядки й рядки-перекази підтвердженої партії і `existing`), `merchants` — `categorizationRulePorts(…).merchants`
  (`knownNames`, лише читання: мерчант не народжується, п. 9), `transfers` — `CategoryDirectory.serviceCategory` модуля
  categories (категорія рядків-переказів, п. 16; `withTransferCategory`). `createCategorizationServices({ …, history? })`
  — `{ source, newId, transfers }` (`HistoryPorts`) для маршрутів (без нього — 500).
- `createHistoryDerivationCleanup({ db, source, households })` → `{ run() }` — щоденна задача
  `categorization.history-cleanup` (п. 24): виведення партій, яких модуль import-sessions уже не зберігає, зникають з
  пропозиціями; подія логу `categorization.history_derivations_cleaned` (INFO, лише кількість).
- `createImportCategoryCarry(db, transactions?)` → `(householdId, { transactionId, duplicateId, actorAccountId, mergeVersion? })` (IMP-04@poc п. 5,
  #658): банківський рядок, у який злито ручну при застосуванні партії, бере категорію ручної (її джерело й правило),
  якщо своєї немає або її джерело не «вручну» і не сильніше; рядок ручної не змінюється («Роз'єднати»); передача в
  аудит (`categorization.hand-off`). Порт `merged` `createImportedTransactions` модуля transactions (`src/main.ts`) —
  одразу після коміту; задача `categorization.import-merged` події `transactions.import-merged` — ще раз (вдруге нічого
  не змінює). З `supersededId` (FIN-03@accounts п. 44: проведений рядок банку замінив «в обробці») категорія береться з
  попередньої версії рядка (її власна, інакше ручної), а що мав банківський рядок до злиття, переходить з нею. Що мав банківський рядок до перенесення, пам'ятається в `carried_categories`; задача
  `categorization.import-unmerged` події `transactions.import-unmerged` («Роз'єднати», FIN-03@poc п. 11, крайній
  випадок 4; рішення власника 2026-11-28) повертає це, якщо рядок не змінювали після злиття (інакше лишається вибір
  користувача); запис аудиту — від того, хто роз'єднав. Події пари застосовуються за `mergeVersion` (пізня чи повторна
  задача нічого не змінює).
- `createTransactionCategories(db)` також дає `TransactionCategorizing.queued(householdId, ids)` (IMP-08@main-flows п. 14;
  лише читання): які з `ids` мають задачу `categorization.transaction-created` у стані `queued` чи `running`.
- `createTransactionCategories(db)` також дає `TransactionsCategorizedByHand.categorizedByHand(householdId, ids)`
  (BUD-12@poc п. 17, #3025; лише читання): яким з `ids` категорію поставила людина.
- `createCategoryTransactions(db)` → `CategoryTransactions` модуля transactions (FIN-03@poc п. 22 «Категорії»; BUD-01@poc
  AC 20, BUD-02@poc AC 19 «Показати транзакції»): `withCategories(householdId, categoryIds, limit)` — транзакції простору з
  власною категорією з `categoryIds` (точно ці категорії), не більше `limit`, за індексом `transaction_categories_category`.
  Лише читання. Порт `categoryTransactions` `createTransactionsServices` (`src/main.ts`).
- `createTransactionCategoryRead(db)` → `(householdId, ids)` → категорія й джерело кожної з `ids` (IMP-16@poc п. 4, рядок 44):
  порт `categories` `createImportedTransactions` модуля transactions (`src/main.ts`) — категорія «вручну» лишає транзакцію
  відкоченої партії. Лише читання, по 1 000 за запит за первинним ключем.
- `createCategorizationCategoryUsage(db, transactions)` → `CategoryUsage` модуля categories (п. 12): які з категорій
  мають наявні транзакції простору (рядок видаленої транзакції — не вжиток). З'єднує `src/main.ts`. Його
  `transactions(householdId, categoryId)` (BUD-02@poc п. 23) — скільки наявних нерозділених транзакцій мають цю категорію
  власною; читає сторінками по 1 000 за індексом категорії (`transaction_categories_category`) і `facts` модуля transactions.
  Правила категорій не тримають категорію (рішення ведучого 2026-11-26, рядок 221: правило видаленої категорії «Потребує
  уваги», BUD-14 п. 10); `holds(householdId, categoryId)` → `{ rules }` — кількість правил з нею лише для тексту діалогу
  (BUD-01@poc AC 23; індекс `rules_category`).
- `createCategoryBulkActions({ db, transactions, categories })` → `{ targets, actions }` для `createBulkActionsServices`
  (`src/wiring.ts`): ціль `transactions` (вибір за фільтром списку «Транзакції» — `TransactionLookup.select`; поля
  `category`, `source`; версія — версія рядка, 0 без рядка; запис — правилами однієї зміни, без власного аудиту) і дія
  `transactions.set-category` (`{ categoryId }`; та сама категорія — «без змін»; переказ, розділена, злитий дубль —
  «невалідний» `transaction.in_transfer` / `transaction.split` / `transaction.merged`; категорія поза деревом —
  `category.not_found` для всіх). «Відмінити» повертає категорію і джерело.
- Відкат партії (#674): `transactions` — `TransactionLookup` модуля transactions (`src/wiring.ts`); перенесення
  (одразу після коміту і задачею `categorization.import-merged`) пишеться у власній транзакції, поки банківський рядок
  тримається (`holding`, `carryUnlessRolledBack`): рядок відкоченої партії не бере категорії, запису `carried_categories`
  і передачі в аудит. З'єднання categorization перенесення бере до того, як рядок тримається (#976): відкат партії не
  чекає, поки перенесення стоїть у черзі за з'єднанням пулу, а завдання з утриманим рядком не чекає вільного з'єднання.
  Зміна категорії користувачем (`PUT /v1/transactions/{id}/category`) і запис масової дії
  «Змінити категорію» — так само під `TransactionLookup.holding` (рішення 9): відкат чекає на зміну й залишає рядок
  «зміненим після імпорту», або зміна після відкату — 404 / «недоступно».
- `createCategorizationWorkerQueue(db, audit, categories, rules, flags?, clock?, history?, transactions?, review?)`, `categorizationSubscriptions` — черга воркера і
  підписки (`src/wiring.ts`): задачі `categorization.hand-off` (`HAND_OFF_JOB`, запис аудиту зміни),
  `categorization.rule-run-part` (`RULE_RUN_PART_JOB`, BUD-14 п. 7: наступні 100 записів запуску чи його «Відмінити»),
  `categorization.category-merged` (`CATEGORY_MERGED_JOB`, подія `categories.merged`: транзакції й правила),
  `categorization.transaction-created` (`TRANSACTION_CREATED_JOB`, подія `transactions.created`: правила нової
  транзакції), `categorization.audit` (`AUDIT_JOB`, запис аудиту правила чи категорії «за правилом») і
  `categorization.history-derivation` (`HISTORY_DERIVATION_JOB`, важка: виведення правил з файлу історії у фоні; останній
  аргумент `history` — `{ source, newId, transfers }`, без нього задача падає й чекає відновлення);
  `categorization.review-release` (`REVIEW_RELEASE_JOB`, BUD-12: задача нової транзакції з надійною категорією —
  правило, «як раніше», MCC чи відомий магазин, лише категорія витрат, лише з прапорцем `categorization.import-categories`
  — ставить її в тій самій транзакції; пачка просить `ReviewRelease` модуля transactions (`review`) прибрати рядки з «До
  розбору»; без `review` задача не ставиться).
- `createCategorizationRecovery(db, households)` → `{ run() }` — щоденна задача планувальника `categorization.recovery`
  (до очищення черги): задачі `dead` усіх назв (і `categorization.history-derivation`) повертаються в чергу; подія логу
  `categorization.jobs_requeued` (WARN).
- `createCategorizationErasure(db)` → `eraseHousehold(householdId)` → `{ transactionCategories, jobs }` — видалення
  простору (NFR-12@poc п. 3, крок `categorization.records`; правила й виведення з файлів історії теж); викликає лише `data-erasure`.
- `CATEGORY_SOURCES`, `pickCategory` (п. 4: перше джерело з категорією вирішує), `proposalApplies` (автоматична
  пропозиція не замінює ручної і вищого джерела; граничний випадок 3), типи `CategorySource`, `TransactionCategory`.

Порядок однієї зміни (ARC-04, ADR-0015): перевірки через інші модулі (транзакція, категорія) → у транзакції модуля з
рядком під блокуванням: рядок (версія + 1) і задача `categorization.hand-off` (ключ `set:<транзакція>:<версія>`) → коміт
→ запис аудиту одразу (невдача — 200 і WARN `categorization.hand_off_deferred`, запис допише воркер). Запис аудиту —
сутність `categorization.transaction-category` (ідентифікатор транзакції), дія `update`, поля `categoryId` і `source`
до й після (лише змінені), ключ `categorization.set:<транзакція>:<версія>`. Об'єднання: задача події переносить рядки
джерела на ціль (версія + 1, джерело лишається), повтор нічого не переносить; аудит об'єднання пише `categories`.
Залишковий ризик: транзакцію можна розділити чи зробити стороною переказу між перевіркою і комітом зміни категорії
(перевірка між модулями без спільного блокування); рядок видаленої транзакції лишається до видалення простору
(follow-up: подія видалення транзакції).

- `createRefundCategories(db, categories)` → `RefundCategories` (IMP-03@poc п. 10, AC8, частина «повернення»; для transfer-matching):
  `carry` — повернення бере категорію покупки (витратну), якщо мало категорію доходу або жодної, і повертає, що було (`before`,
  версія запису); `restore` — «Роз'єднати» повертає попередню категорію, якщо запис не змінено після пари. Кожна дія пише запис і
  передачу в аудит (`categorization.hand-off`) у своїй транзакції categorization. `manualAmong` — які з транзакцій мають
  категорію, поставлену людиною чи з файлу; `carry` від системи (`accountId` null, IMP-03 п. 27) під блокуванням обох
  записів повертає `"manual"` і нічого не змінює, якщо така є; аудит тоді від імені системи.

Питання про невпевнене правило під рядком «До розбору» (BUD-21@main-flows п. 13, п. 14; прапорці `transactions.review` і
`categorization.rules`; читання — `household.data.read`, відповідь — `household.data.write`; учасник з областю — 404 на
читанні, 403 на записі; нічого не зберігається, окремого лічильника немає):
- `GET /v1/transaction-review/transactions/{transactionId}/rule-question` (`getTransactionReviewRuleQuestion`) → 200
  `{ transactionId, merchant, categoryId, agreeing, matched }` («в agreeing з matched») або 404, коли питання немає: транзакція
  не в черзі, не категоризована (переказ, розбита, злита), мерчант не «невпевнений» (рушій `deriveSuggestions` з порогом 40 %
  на навчальному масиві простору, п. 5) або для мерчанта вже є ввімкнене правило «Мерчант дорівнює».
  Ціна запиту (G18 показує питання під кожним рядком): навчальний масив простору і очищені тексти його рядків пам'ятаються в
  процесі на простір (`LearningMemo`) доти, доки не зміниться ознака простору (кількість і остання зміна його категорій «з
  файлу», один агрегатний запит) і не мине 30 с (зміни самих транзакцій і назв мерчантів ознаки не міняють); запит після
  першого читає лише правила простору і два тексти самої транзакції. Відповідь пам'яті не бере: виводить питання наново.
- `POST …/rule-question/create-rule` (`createTransactionReviewQuestionRule`, тіло `{}`) → 200 `{ ruleId, created }`: правило
  «Мерчант дорівнює <назва>» → найчастіша категорія під замком правил простору; друга відповідь (і одночасна) знаходить правило,
  `created: false`; ліміт `RULES_MAX` — 422. «Закрити» — на боці екрана, сервер нічого не зберігає.
- Порти: `ReviewRulePortsOf.queue` (`createReviewQueueState` модуля transactions, лише читання), `.learning`
  (`createSpaceLearningRows`: навчальний масив рядками).

Правило мерчанта, що створюється саме (BUD-14@poc п. 20; прапорець `categorization.rules`; дозвіл
`household.data.write`):
- `PUT /v1/transactions/{transactionId}/category` приймає `merchantRule: auto | always` і повертає `autoRule`
  `{ result: created | updated | none | limit, ruleId, change }`; категорія й правило — в одній транзакції під замком
  правил. Без поля правило не чіпається.
- `POST /v1/transactions/{transactionId}/category-rule` (`makeTransactionMerchantRule`; `{}`) — те саме з категорії,
  вже поставленої транзакції вручну (група «До розбору»).
- `PATCH` і `DELETE /v1/category-rules/{ruleId}` приймають `ifVersion` (інша версія — 409): «Відмінити» повідомлення.

«Запам'ятати» з «До розбору» (BUD-12@poc п. 14, п. 6, AC8, AC12; прапорці `transactions.review` і `categorization.rules`,
ключ функції `categorization.rules`; дозвіл `household.data.write` (читання запуску — `household.data.read`); учасник з
областю — 404 на читанні, 403 на записі; ліміту плану немає):
- `POST /v1/transaction-review/merchant-groups/{groupId}/remember` (`rememberTransactionReviewGroupRule`; `{ categoryId }`)
  → 201 `{ id, status, rule: { id, created, removed }, categoryId, confirmed, categorized, restored, notRestored, createdAt,
  undo: { available, until } }`. Група — за `ReviewGroupDirectory` модуля merchants (чужа чи злита — 404); категорія не
  службова і з простору, інакше 400 `categoryId: not_found`. Усе в транзакції підтвердження `ReviewConfirmations.confirmGroup`
  модуля transactions (рядки черги заблоковано): правило «Мерчант дорівнює <назва>» → категорія (є таке саме ввімкнене без
  тегів — береться воно, `created: false`; ліміт `RULES_MAX` — 422 `LIMIT_REACHED`), категорія `rule` на рядках без ручної
  категорії (крім переказів і розділених), запуск `review_rule_runs` з рядками, задача аудиту; збій будь-якої частини
  відкочує все. Два одночасні запити: другий чекає на блокування рядків, не знаходить черги і дає `confirmed: 0`.
- `POST /v1/transaction-review/rule-runs/{runId}/undo` (`undoTransactionReviewRuleRun`) — 24 години після запуску, один раз
  (409 `RULE_RUN_UNDO_EXPIRED` / `RULE_RUN_UNDONE`); у черзі повертаються транзакції, що досі на версії підтвердження
  (категорія — лише якщо її запис не змінено після запуску); решта — `notRestored`; правило видаляється, лише якщо його
  зробив цей запуск і ніхто не змінював (версія 1).
- `GET /v1/transaction-review/rule-runs/{runId}` (`getTransactionReviewRuleRun`) → той самий запуск, `undo.available`.
Таблиці `review_rule_runs`, `review_rule_run_items` (`0013_review_rule_runs.sql`); аудит — сутність
`categorization.rule-run` (кількість, змінено, категорія, правило; один запис на запуск, ідентифікатори — в рядках запуску).
Порти: `createCategorizationServices({ reviewRule: { groups, confirmations } })` (`main.ts`).

`categoriesInUse(householdId, ids, ignoring?)` — `ignoring` (необов'язково): транзакції, що відкочуються (IMP-16@main-flows, G4), не рахуються як використання категорії.

## Залежності

Порядок зміни правила: перевірки через інші модулі (категорія, рахунки) → у транзакції модуля під консультативним
блокуванням правил простору (`categorization.rules:<простір>`): рядки і задача `categorization.audit` (ключ
`categorization.rule:<правило>:<версія>`) → коміт → запис аудиту одразу (невдача — WARN
`categorization.hand_off_deferred`, запис допише воркер). Запис — сутність `categorization.rule`, дія `create` / `update`,
поля `conditions` (замасковано: умови можуть містити опис банку), `position`, `categoryId`, `accountIds`, `enabled`.
Нова транзакція: задача події читає вхід транзакції (`TransactionRuleInputs`) і мерчанта (`MerchantDirectory`); перше
ввімкнене правило, що підходить і не потребує уваги, записує категорію `rule` з `rule_id`, якщо `proposalApplies` (ручна
категорія лишається), а перше таке правило з тегами додає теги через `TransactionRuleTags` (окрема транзакція модуля
transactions; повтор нічого не додає; запис аудиту транзакції — від системи) і `tag_rule_id`; запис аудиту — сутність `categorization.transaction-category`, автор — система (`system`), ключ
`categorization.set:<транзакція>:<версія>`. «Застосовано: N» рахує рядки категорій, що досі задані правилом (рядки
видалених транзакцій теж — до події видалення транзакції, як і вище).

## Залежності

Шар: subject. Модулі: accounts, audit, bulk-actions (типи портів), categories, merchants, transactions
(`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| `categorization.categories-changed` | 1 | у транзакції кожного запису категорії транзакції (вручну, правило, перенесення, об'єднання категорій, скасування); одна на транзакцію БД, скільки б рядків вона не змінила; без даних, крім простору. Споживач — `reports` (#2212) |

| Споживає                       | Версія | Навіщо                                                                                                                                   |
| ------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `categories.merged`            | 1      | BUD-01 п. 8: транзакції об'єднаної категорії отримують цільову (задача `categorization.category-merged`); BUD-14 п. 10: правила теж      |
| `transactions.created`         | 1      | BUD-14 п. 8: нова транзакція проходить правила категорій (задача `categorization.transaction-created`)                                   |
| `transactions.import-merged`   | 1      | IMP-04 п. 5: банківський рядок бере категорію злитої в нього ручної (задача `categorization.import-merged`)                              |
| `transactions.import-unmerged` | 1      | FIN-03 п. 11, крайній випадок 4: «Роз'єднати» знімає з банківського рядка перенесену категорію (задача `categorization.import-unmerged`) |

## Власні таблиці

Схема `categorization`; міграції — `adapters/db/migrations/NNNN_slug.sql`. Політика простору — від запуску міграцій.

| Таблиця                                      | Що                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transaction_categories`                     | Категорія транзакції: ідентифікатор транзакції (модуля transactions), категорія (дерева модуля categories) або null, джерело (`manual` · `rule` · `merchant` · `bank` · `dictionary` · `none`; null лише з `none`), версія, час зміни (`0001_transaction_categories.sql`)                                                                                                                                                                            |
| `jobs`, `outbox_events`                      | Черга модуля (ARC-04; `0002_queue.sql`, дослівно `queue-tables.sql`); подій модуль не публікує                                                                                                                                                                                                                                                                                                                                                       |
| `carried_categories`                         | FIN-03 п. 11, крайній випадок 4: пара (банківська транзакція, злита в неї ручна) — чи злита зараз, версія рядка ручної останньої застосованої події, версія рядка категорії банківської після перенесення і її категорія до нього (категорія, джерело, правило), версія після зняття при «Роз'єднати»; лише ідентифікатори й версії (`0007_carried_categories.sql`)                                                                                  |
| `rule_runs`, `rule_run_items`                | BUD-14 п. 7: запуск «Застосувати до N наявних…» (правило, автор, категорія й теги на початку, стан — один `running` / `undoing` на простір, кількість, час початку, кінця, відміни) і його записи по порядку (результат, категорія й теги до / після, версія після, результат «Відмінити») (`0004_rule_runs.sql`); `rules.tags`, `transaction_categories.tag_rule_id` — теги правила і правило, що задало теги; `rule_run_items.category_source` — джерело категорії запису без правила: `merchant`, `bank`, `dictionary` (`0018_rule_run_item_source.sql`) |
| `review_rule_runs`, `review_rule_run_items` | BUD-12 п. 14: запуск «Запам'ятати» з «До розбору» (мерчант, правило і чи його зробив запуск, категорія, стан `completed` / `undone`, кількість підтверджених, зі зміненою категорією, повернених, не повернених, автор і час) і його рядки (версія транзакції після підтвердження, категорія й джерело до, версія запису категорії після) (`0013_review_rule_runs.sql`) |
| `history_derivations`, `history_suggestions` | BUD-21 c: виведення правил з партії файлу історії модуля import-sessions (за ідентифікатором; хто, стан — одне `running` на партію, N, «оброблено X» і коли воно змінилось — `progress_at`, п. 30, `0009_derivation_progress_at.sql` —, час) і його пропозиції по порядку (вид, умови, категорія, N, скільки збігаються, дата зміни звички, теги, номери рядків файлу — доказів і винятків; самих рядків тут немає) (`0005_history_derivations.sql`) |
| `history_rejections`                         | BUD-21 e, п. 23: відхилені пропозиції простору — канонічний ключ умов і категорія, хто, коли; не залежать від файлу (`0006_history_acceptance.sql`); також `history_derivations.history_check` (п. 18), `rules.origin` (`history` — прийнята пропозиція), `rule_runs.derivation_id` і `rule_run_items.rule_id`, `category_id`, `tag_rule_id`, `tags` — запуск кількох правил прийняття                                                               |
| `history_acceptances`                        | BUD-21@main-flows FR 11: прийняття «з історії» (правила, запуск) для відміни; міграція 0017 |
| `rule_merge_dismissals`, `rule_merges`       | BUD-14@main-flows п. 5, 6: закриті групи «Можна об'єднати» (ключ групи, правила, підпис) і знімки об'єднань для «Відмінити» (JSON: правила до, порядок до і після, версія і вміст залишеного, транзакції, яким змінено «за правилом №») (`0014_rule_merge.sql`) |
| `rules`                                      | Правило категорії: позиція (пріоритет, 1…n без пропусків, унікальна — перевіряється при коміті), умови (JSON), «Лише для рахунків», категорія, «Увімкнено», канонічний ключ умов (п. 11), версія (`0003_rules.sql`); `transaction_categories.rule_id` — правило, що задало категорію                                                                                                                                                                 |

Синтетичні дані: `synthetic.ts` (4 категорії транзакцій — серед них «Без категорії», 2 виконані задачі передачі й 1
передана подія на простір).

Об'єднання правил (BUD-14@main-flows п. 2–6, G8 ч. 2, лише сервер; `domain/rule-merge.ts`, `application/rule-merge.ts`,
`adapters/http/rule-merge.ts`; той самий прапорець і ключ `categorization.rules`; читання — `household.data.read`, зміни —
`household.data.write`; учасник з областю — 404 на читанні, 403 на зміні; правило іншого простору — 404). Об'єднуються лише
правила, логіка яких не зміниться (рішення власника 2026-12-12): увімкнені, з тими самими умовами крім значень одного
поля (`дорівнює` / `одне з`), категорією, тегами і «Лише для рахунків», а правило між ними з іншою категорією чи тегами не
перетинається за значеннями. Об'єднане правило посідає місце найвищого.
  - `GET /v1/category-rules/merge-groups` (`listCategoryRuleMergeGroups`) → `count`, `items` (`id`, `kind`: `mergeable` /
    `duplicate` / `conflict` — `x-extensible-enum`, `ruleIds`, `keepRuleId`, `resultConditions`, `categoryId`,
    `transactionCount`), `truncated` (лічильник за вікном `scanMax`).
  - `POST …/merge-groups/dismiss` (`dismissCategoryRuleMergeGroup`) — «×»: група закрита, доки правила тими самими (підпис
    умов, категорії, вмикання і тегів; зміна порядку підпис не міняє); `404`, якщо групи немає.
  - `POST …/merge` (`mergeCategoryRules`) — `{ ruleIds, keepRuleId? }` → `mergedCount`, `rule`, `mergeId`; `404` — немає
    правила, `409 RULE_MERGE_CHANGED` — групу вже не пропонують, `400` — для конфлікту не вказано `keepRuleId`. Транзакції
    видалених правил «за правилом №» переносяться на залишене (категорія не змінюється).
  - `POST …/merges/{mergeId}/undo` (`undoCategoryRuleMerge`) — «Відмінити»: повертає правила з тим самим порядком, «Увімкнено»,
    «Лише для рахунків», і «за правилом №» тим транзакціям, яких перепризначено (до 5 000 на об'єднання); `409`, якщо змінено
    залишене правило або порядок правил між об'єднаними (інші правила простору не заважають; зберігається 20 останніх на простір).
  - Правила нової транзакції (задача `transactions.created`) читаються через `rulesForNew`: перелік, завантажений раніше,
    використовується, доки відбиток усіх правил простору той самий (#1619) — «одне з» згортається один раз на правило.
  - `POST …/merge-offer` (`offerCategoryRuleMerge`, п. 3) — умови нового правила → `{ offer }`: пропозиція «Додати до правила»
    лише коли правила різняться значенням одного поля; однакові умови — лишається попередження про дубль.
  - `POST …/{ruleId}/add-values` (`addValuesToCategoryRule`) — додає значення до існуючого правила.

Запуск «Застосувати до N наявних…» (BUD-14 b2, `application/runs.ts`): запуск і його записи по порядку та задача першої
частини — одна транзакція модуля під блокуванням правил; кожна частина (100 записів) — транзакція модуля з рядком запуску
під блокуванням (маршрут і воркер можуть брати частини того самого запуску — кожна бере наступні записи, що чекають) і
блокуванням правил (видалене правило, а також категорія правила, видалена чи об'єднана після початку, зупиняє запуск:
решта записів — «unavailable»). На запис: спершу теги (модуль transactions, власна транзакція), потім категорія з
записом аудиту користувача. Намір тегів (#504): для правила з тегами частина спершу комітить `rule_run_items.tags_intent`
— теги запису до запуску (`TransactionRuleTags.tagsOf`) — для записів наступної частини, і лише наступна частина додає
їм теги; перший намір лишається. Частина, що відкотилася після тегів, при повторі бачить теги правила, яких немає в
намірі (`tagKey`), — «змінено» (тег правила, якого запис не мав до запуску; власні теги й тег, що вже був, лишаються),
теж для запису, що став «unavailable» або правило якого видалено; тож «Відмінити» знімає їх. «Відмінити» так само:
частина спершу комітить `rule_run_items.undo_intent` — теги запису на початку відміни — для наступних записів, і лише
наступна частина повертає їм теги. Тож «Відмінити», що відкотилося після `restoreTags`, при повторі — «відновлено»
(теги вже `next`, а намір мав теги запуску), а тег запуску, знятий вручну до «Відмінити» (намір уже без нього), — «не
відновлено». Ключ ланцюжка частин — `<оброблено>:<наміри>` (відміна — `<повернуто>:<наміри відміни>`). «Відмінити» не
повертає запис у категорію, видалену чи об'єднану після запуску, і не створює знову тег, видалений після запуску: такий
запис — «не відновлено». Наприкінці — запис `categorization.rule-run`. Рядок 198 (#490): теги правила
й їх «Відмінити» йдуть через `changeRow` модуля transactions, що бере блокування грошей рахунку (`lockAccounts`) після
блокування рядка, як «Додати теги»: закриття рахунку йде до них (теги відхилено) або після. Очікування блокування (5 с)
— всередині відкритої транзакції частини модуля categorization; відкат частини — намір вище.
