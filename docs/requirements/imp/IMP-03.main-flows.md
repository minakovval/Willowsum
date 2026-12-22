# IMP-03@main-flows · Парування: обміни валют і внутрішні перекази
> Згенеровано з [IMP-03.md](IMP-03.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-03@poc
- Залежить від: FIN-03@main-flows, FIN-04@poc, IMP-01@main-flows, IMP-02@main-flows
- Дизайн: Review, Result
- Спільні правила: П-10, П-17, П-24
- Сценарії: UC-IMP-30, UC-IMP-31, UC-IMP-32, UC-IMP-33, UC-IMP-34, UC-IMP-35
- Модуль: transfer-matching, transactions, ledger
- Перевіряється: `apps/api/test/imp03-pair-dismissals.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-exchange-matching.test.ts`, `apps/api/src/modules/transactions/domain/imp03-exchange-pair.test.ts`, `apps/api/test/imp03-exchanges.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/sec688-exchange-matching.test.ts`, `apps/api/test/bud08b-cashflow-flows.it.test.ts`, `apps/api/test/fin03-transfer-difference.it.test.ts`, `apps/web/src/transactions/fin03-transfer-difference.test.tsx`, `apps/api/src/modules/transfer-matching/domain/imp03-transfer-scoring.test.ts`, `apps/api/test/imp03-transfers.it.test.ts`, `apps/api/test/sec725-not-transfer.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/sec725-scoring.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-counterparts.test.ts`, `apps/api/test/imp03-manual-pairing.it.test.ts`, `apps/web/src/transactions/imp03-pairs.test.tsx`, `apps/api/src/modules/transfer-matching/domain/imp03-one-sided.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-own-mask.test.ts`, `apps/api/test/imp03-one-sided.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-refunds.test.ts`, `apps/api/test/imp03-refunds.it.test.ts`, `apps/api/test/sec802-refund-pairs.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-holds.test.ts`, `apps/api/test/imp03-holds.it.test.ts`, `apps/api/test/sec804-hold-pairs.it.test.ts`, `apps/api/test/imp16-rollback-pairs.it.test.ts`, `apps/api/src/modules/transfer-matching/application/imp16-pair-release.test.ts`, `apps/api/test/imp03-card-payment-own-iban.it.test.ts`, `apps/api/src/modules/transfer-matching/imp03-own-source-keys.test.ts`, `apps/api/src/modules/import-sessions/application/imp03-own-sources.test.ts`, `apps/api/src/modules/transfer-matching/domain/sec830-own-number.test.ts`, `apps/api/src/modules/transfer-matching/sec830-own-source-keys.test.ts`, `apps/api/test/imp03-pairing-failure.it.test.ts`, `apps/api/src/modules/import-sessions/application/imp03-pairing-failure.test.ts`, `apps/web/src/import/imp03-pairing-failed.test.tsx`, `apps/web/e2e/imp03-pairing-failed.spec.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-amount-date-pairs.test.ts`, `apps/api/src/modules/transactions/domain/imp03-manual-pair-limits.test.ts`, `apps/api/test/imp03-v2-manual-pair-server.it.test.ts`, `apps/api/test/imp03-g6c-table-transfers.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/imp03-main-flows-table-transfers.test.ts`, `apps/web/src/import/imp08-done.test.tsx`, `apps/api/src/modules/import-sessions/application/imp03-category-transfer.test.ts`, `apps/api/test/imp03-obvious-pairs.it.test.ts`, `apps/api/src/modules/transfer-matching/domain/obvious.test.ts`, `apps/api/test/imp03-pair-sides.it.test.ts`, `apps/web/e2e/imp03-pair-recognise.spec.ts`

**Мета.** Як користувач з кількома рахунками, я хочу, щоб система знаходила дві сторони одного переказу чи обміну валют і пропонувала їх поєднати, щоб перекази між власними рахунками не рахувалися як дохід чи витрата.

**Функціональні вимоги**
1. Парування після застосування йде після злиття з випискою: злита транзакція — одна вільна транзакція. Перекази, які таблиця користувача позначила і обидві сторони яких є в цьому імпорті, вже записані як переказ і в парування не входять (FR 2).
2. Нічого не застосовується без підтвердження користувача: «Підтвердити» або «Не пара». Винятки: очевидна пара за правилом «Очевидна пара» парування переказів, яку система поєднує сама; платіж на кредитну картку з відомим власним рахунком-джерелом; переказ, позначений у таблиці користувача, обидві сторони якого є в цьому імпорті, — його записують як підтверджений переказ одразу. Рядок таблиці позначено переказом двома способами: колонка типу має значення «переказ» або категорію рядка з файлу на кроці «Категорії» зіставлено з «⇄ Перекази між рахунками». Якщо в імпорті є лише одна сторона переказу з таблиці, система шукає їй пару серед транзакцій простору і пропонує її на вкладці «Пари». Без кандидата діє позначка «односторонній переказ» (FR 3). Користувач може також поєднати дві операції вручну.
3. Односторонній переказ: вільна операція, що каже «переказ» і вказує на власний рахунок або позначена переказом у таблиці користувача, без пари протягом 4 днів від дати операції отримує позначку «односторонній переказ». Позначка не змінює суму і зникає після парування. Користувач може натиснути «Це не переказ» — позначка знімається і більше не ставиться, крім «Відмінити» масової дії (рішення ведучого (2026-12-22; власник не схвалював; вага: дані)).
4. Запропоновані пари переказів цього імпорту — пункт списку «Лишилось вирішити» на «Готово», з кількістю і переходом на вкладку «Пари». Окремого посилання «Пари · N» на «Готово» немає. Перекази, позначені в таблиці з обома сторонами, уже записано, і в цей пункт вони не входять. Пропозиції й дії «Підтвердити» та «Не пара» — на вкладці «Пари».
5. Картка пари показує, яка операція стоїть з кожного боку: у «Пропозиціях» (усі види пар) і в «Підтверджених» кожна сторона несе контрагента (продавця; без нього — опис, без обох — «Без контрагента»), первісний опис (разом із текстом банку імпортованої операції), якщо він відрізняється від контрагента, і категорію, якщо вона є. Кожна сторона має доступне з клавіатури посилання на деталь своєї операції з назвою, що відрізняє сторони; «Назад» повертає на вкладку «Пари». Прохання власника (2026-12-22) — видно, чи це той самий продавець, вигляд картки він затвердив; опис, категорія, посилання і той самий склад у «Підтверджених» — рішення ведучого (2026-12-22; власник не схвалював; вага: дрібне).

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** таблиця з рахунками «Монобанк ··4417» і «ПриватБанк ··8812», де є рядки «На ПриватБанк» −5 000,00 ₴ і «З Монобанку» +5 000,00 ₴ від 3 лист. 2025 р., обидва позначені переказом **When** імпорт застосовано **Then** переказ записано як підтверджений: він на вкладці «Підтверджені», а на вкладці «Пари» пропозиції немає. (FR 2)
2. **Given** у таблиці лише рахунок «Монобанк ··4417» з рядком-переказом −5 000,00 ₴ від 3 лист. 2025 р., а в просторі є транзакція з виписки ПриватБанку +5 000,00 ₴ від 4 лист. 2025 р. **When** імпорт застосовано **Then** на вкладці «Пари» — пропозиція переказу з цих двох транзакцій. (FR 2)
3. **Given** таблиця без колонки типу, де рядки «На ПриватБанк» −5 000,00 ₴ і «З Монобанку» +5 000,00 ₴ від 3 лист. 2025 р. мають категорію «Переказ», зіставлену на кроці «Категорії» з «⇄ Перекази між рахунками» **When** імпорт застосовано **Then** переказ записано як підтверджений, як і за колонкою типу. (FR 2)
4. **Given** рядок таблиці «На депозит» −10 000,00 ₴ від 14 лист. 2025 р., позначений переказом, кандидата в пару немає **When** імпорт застосовано 11 груд. 2025 р. **Then** транзакція має позначку «односторонній переказ». (FR 3)
5. **Given** імпорт таблиці з 3 переказами, де є обидві сторони, і 2 односторонніми, для яких знайдено кандидатів **When** показано «Готово» **Then** у «Лишилось вирішити» пункт пар переказів має кількість 2 і веде на вкладку «Пари». (FR 4)

**Граничні випадки**

Припущення: вікно 5 днів для переказу з ідентифікатором рахунку — це базові 3 дні плюс 2.
