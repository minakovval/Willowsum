# IMP-02@main-flows · Мультивалютні рахунки та модель події з ногами
> Згенеровано з [IMP-02.md](IMP-02.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-02@poc
- Залежить від: FIN-01@main-flows, FIN-04@poc, VAL-04@poc
- Дизайн: Accounts
- Спільні правила: П-10, П-13, П-24, ARC-11
- Сценарії: UC-IMP-07, UC-IMP-08, UC-IMP-09, UC-IMP-11
- Модуль: accounts, import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/application/imp02-pair-sums.test.ts, apps/api/src/modules/import-sessions/application/sec2451-shared-sign.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sides.test.ts, apps/api/src/modules/ledger/domain/imp02-legs.test.ts, apps/api/src/modules/ledger/imp02-legs.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallets.test.ts, apps/api/test/imp02-currencies.it.test.ts, apps/api/test/sec284-wallet-usage.it.test.ts, apps/api/src/modules/ledger/domain/sec284-legs.test.ts, apps/api/test/sec292-wallet-usage-wiring.test.ts, apps/api/test/fin01-ec4-account-lock.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-events.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp02-parse-events.test.ts, apps/api/src/modules/file-parsers/application/sec627-events.test.ts, apps/api/src/modules/file-parsers/application/imp02-card-currency.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-mcc.test.ts, apps/api/src/modules/file-parsers/application/sec698-guards.test.ts, apps/api/src/modules/file-parsers/application/imp02-bank-text.test.ts, apps/api/src/modules/import-sessions/application/imp02-bank-fields.test.ts, apps/api/test/imp02-bank-fields.it.test.ts, apps/api/test/sec696-probe.test.ts, apps/api/test/sec696-probe.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-fee.test.ts, apps/api/src/modules/ledger/domain/imp02-transaction-fee.test.ts, apps/api/src/modules/import-sessions/application/imp02-fee-rows.test.ts, apps/api/test/imp02-mono-fee.it.test.ts, apps/web/src/transactions/imp02-bank-fields.test.tsx, apps/api/test/sec703-fee-guards.it.test.ts, apps/web/src/import/imp08b-review.test.tsx, apps/api/src/modules/file-parsers/application/imp02-chain-same-day.test.ts, apps/api/test/imp02-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-currency-series.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-currencies.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-followups.test.ts, apps/api/test/imp02-legacy-flag.it.test.ts, apps/api/test/sec828-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/sec828-chain.test.ts, apps/api/src/modules/import-sessions/application/imp08-review-rows.test.ts, apps/api/test/imp08-review-api.it.test.ts, apps/web/src/import/imp02g14-currencies.test.tsx, apps/api/src/modules/import-sessions/application/imp02-g14-currencies.test.ts, apps/api/src/modules/import-sessions/application/imp02-g14b-add-currencies.test.ts, apps/api/test/imp02-g14b-add-currency.it.test.ts, apps/api/test/sec1781-add-currency.it.test.ts, apps/api/src/modules/import-sessions/application/sec1781-add-currencies.test.ts, apps/api/test/imp02-wallet-moves.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallet-moves.test.ts, apps/web/src/import/imp02-wallet-moves.test.tsx, apps/api/src/modules/file-parsers/application/imp02-net-fee.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sum.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-currency.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-signs.test.ts, apps/api/src/modules/file-parsers/application/sec2451-header-names.test.ts, apps/api/src/modules/import-sessions/application/sec2451-operation-sum.test.ts

**Мета.** Як користувач мультивалютного рахунку (наприклад, картки з гаманцями в EUR, UAH і PLN), я хочу імпортувати виписки з кількома валютами, щоб кожна операція потрапила у правильний валютний гаманець із початковою сумою і курсом банку.

**Функціональні вимоги**
1. Рахунок, створений з файлу, система сама читає як мультивалютний лише тоді, коли в його рядках більше однієї валюти рахунку; валюта покупки, поруч з якою є списана сума у валюті рахунку, не рахується. Людина може змінити це на кроці «Рахунки», і тоді чинний її вибір; якщо вказано «у кількох валютах», а в рядках одна валюта, створюється рахунок з одним гаманцем. Для рахунку в кількох валютах крок показує його валюти і дає вибір «Один рахунок з гаманцями» (типово) або «Окремий рахунок на кожну валюту».
2. Рахунок з однією валютою і рахунок з кількома — той самий рахунок: мультивалютним його робить друга валюта («+ додати ще валюту» в налаштуваннях рахунку), одновалютним — коли лишається одна. Валюту без транзакцій прибирають зі списку. Для валюти з транзакціями є дія «Винести в окремий рахунок»: гаманець з його транзакціями і залишком стає новим одновалютним рахунком з назвою «<рахунок> · <валюта>»; перекази між гаманцями цієї валюти й іншими стають переказами між рахунками. Дію «Винести в окремий рахунок» можна скасувати протягом 7 днів. Злиття навпаки — «Приєднати рахунок як гаманець» — для двох рахунків з різними валютами.
3. Якщо на кроці «Рахунки» для рахунку з файлу обрано «Це мій наявний», рахунок однавалютний, а у файлі є рядки в другій валюті без суми у валюті рахунку, рядок рахунку показує нову валюту і пропонує зробити рахунок мультивалютним — тією самою дією, що й «+ додати ще валюту» в налаштуваннях рахунку. Рядки іншої валюти помилками не стають. До «Застосувати» рахунок не змінюється.

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** у файлі рахунок «Wise» з рядками в EUR і PLN **When** відкрито крок «Рахунки» **Then** рядок рахунку показує «EUR, PLN» і вибір «Один рахунок з гаманцями» обрано. (FR 1)
2. **Given** мультивалютний рахунок «Wise» з гаманцем PLN з 12 транзакціями **When** користувач обирає «Винести в окремий рахунок» для PLN **Then** створено рахунок «Wise · PLN» з 12 транзакціями і тим самим залишком, а «Wise» лишається з однією валютою. (FR 2)
3. **Given** наявний рахунок «Revolut» в EUR, а у файлі в ньому рядки в EUR і 9 рядків у GBP без суми в EUR **When** на кроці «Рахунки» обрано «Це мій наявний: Revolut» **Then** рядок показує «EUR + GBP» і пропозицію «+ додати ще валюту»; після «Застосувати» «Revolut» має гаманці EUR і GBP, а 9 рядків у GBP імпортовано. (FR 3)

**Граничні випадки**
