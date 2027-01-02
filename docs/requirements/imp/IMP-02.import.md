# IMP-02@import · Мультивалютні рахунки та модель події з ногами
> Згенеровано з [IMP-02.md](IMP-02.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** import · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-02@main-flows
- Залежить від: FIN-01@accounts, FIN-04@poc, VAL-04@poc
- Дизайн: S-054, Accounts
- Спільні правила: П-10, П-13, П-24, П-25, П-26, ARC-11
- Сценарії: UC-IMP-07, UC-IMP-08, UC-IMP-09, UC-IMP-11
- Модуль: accounts, import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/application/imp01-short-utf8.test.ts, apps/api/src/modules/file-parsers/application/imp02-pair-sums.test.ts, apps/api/src/modules/import-sessions/application/sec2451-shared-sign.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sides.test.ts, apps/api/src/modules/file-parsers/application/imp02-cheque-operation-format.test.ts, apps/api/src/modules/file-parsers/application/imp02-side-stand-in.test.ts, apps/api/src/modules/file-parsers/application/sec2540-side-stand-in.test.ts, apps/api/src/modules/ledger/domain/imp02-legs.test.ts, apps/api/src/modules/ledger/imp02-legs.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallets.test.ts, apps/api/test/imp02-currencies.it.test.ts, apps/api/test/sec284-wallet-usage.it.test.ts, apps/api/src/modules/ledger/domain/sec284-legs.test.ts, apps/api/test/sec292-wallet-usage-wiring.test.ts, apps/api/test/fin01-ec4-account-lock.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-events.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp02-parse-events.test.ts, apps/api/src/modules/file-parsers/application/sec627-events.test.ts, apps/api/src/modules/file-parsers/application/imp02-card-currency.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-mcc.test.ts, apps/api/src/modules/file-parsers/application/sec698-guards.test.ts, apps/api/src/modules/file-parsers/application/imp02-bank-text.test.ts, apps/api/src/modules/import-sessions/application/imp02-bank-fields.test.ts, apps/api/test/imp02-bank-fields.it.test.ts, apps/api/test/sec696-probe.test.ts, apps/api/test/sec696-probe.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-fee.test.ts, apps/api/src/modules/ledger/domain/imp02-transaction-fee.test.ts, apps/api/src/modules/import-sessions/application/imp02-fee-rows.test.ts, apps/api/test/imp02-mono-fee.it.test.ts, apps/web/src/transactions/imp02-bank-fields.test.tsx, apps/api/test/sec703-fee-guards.it.test.ts, apps/web/src/import/imp08b-review.test.tsx, apps/api/src/modules/file-parsers/application/imp02-chain-same-day.test.ts, apps/api/test/imp02-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-currency-series.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-currencies.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-followups.test.ts, apps/api/test/imp02-legacy-flag.it.test.ts, apps/api/test/sec828-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/sec828-chain.test.ts, apps/api/src/modules/import-sessions/application/imp08-review-rows.test.ts, apps/api/test/imp08-review-api.it.test.ts, apps/web/src/import/imp02g14-currencies.test.tsx, apps/api/src/modules/import-sessions/application/imp02-g14-currencies.test.ts, apps/api/src/modules/import-sessions/application/imp02-g14b-add-currencies.test.ts, apps/api/test/imp02-g14b-add-currency.it.test.ts, apps/api/test/sec1781-add-currency.it.test.ts, apps/api/src/modules/import-sessions/application/sec1781-add-currencies.test.ts, apps/api/test/imp02-wallet-moves.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallet-moves.test.ts, apps/web/src/import/imp02-wallet-moves.test.tsx, apps/api/src/modules/file-parsers/application/imp02-net-fee.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sum.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-currency.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-signs.test.ts, apps/api/src/modules/file-parsers/application/sec2451-header-names.test.ts, apps/api/src/modules/import-sessions/application/sec2451-operation-sum.test.ts, apps/api/src/modules/import-sessions/application/imp02-named-currency-choice.test.ts, apps/api/src/modules/file-parsers/application/sec2535-cheque-format.test.ts, apps/api/src/modules/import-sessions/application/sec2525-shared-sign.test.ts

**Мета.** Як користувач мультивалютного рахунку (наприклад, картки з гаманцями в EUR, UAH і PLN), я хочу імпортувати виписки з кількома валютами, щоб кожна операція потрапила у правильний валютний гаманець із початковою сумою і курсом банку.

**Функціональні вимоги**
1. Рахунок, створений з файлу, система сама читає як мультивалютний лише тоді, коли в його рядках більше однієї валюти рахунку; валюта покупки, поруч з якою є списана сума у валюті рахунку, не рахується. Людина може змінити це на кроці «Рахунки», і тоді чинний її вибір; якщо вказано «у кількох валютах», а в рядках одна валюта, створюється рахунок з одним гаманцем. Для рахунку в кількох валютах крок показує його валюти і каже «Один рахунок з гаманцями»; вибір окремого рахунку на кожну валюту з’являється лише тоді, коли продукт уміє його виконати.
2. Рахунок з однією валютою і рахунок з кількома — той самий рахунок: мультивалютним його робить друга валюта («+ додати ще валюту» в налаштуваннях рахунку), одновалютним — коли лишається одна. Валюту без транзакцій прибирають зі списку. Для валюти з транзакціями є дія «Винести в окремий рахунок»: гаманець з його транзакціями і залишком стає новим одновалютним рахунком з назвою «<рахунок> · <валюта>»; перекази між гаманцями цієї валюти й іншими стають переказами між рахунками. Дію «Винести в окремий рахунок» можна скасувати протягом 7 днів. Злиття навпаки — «Приєднати рахунок як гаманець» — для двох рахунків з різними валютами.
3. Якщо на кроці «Рахунки» для рахунку з файлу обрано «Це мій наявний», рахунок однавалютний, а у файлі є рядки в другій валюті без суми у валюті рахунку, рядок рахунку показує нову валюту і пропонує зробити рахунок мультивалютним — тією самою дією, що й «+ додати ще валюту» в налаштуваннях рахунку. Рядки іншої валюти помилками не стають. До «Застосувати» рахунок не змінюється.
4. Система повинна підтримувати мультивалютний рахунок як рахунок-контейнер із субрахунком (гаманцем) на кожну валюту. Та сама модель використовується для ручних рахунків та імпорту.
5. Рядок імпорту прив'язується до пари «рахунок, валюта». Гаманець для нової валюти створюється автоматично під час застосування партії.
6. Для кожної операції зберігаються: валюта рахунку, валюта операції та початкова сума, валюта і сума розрахунку, курс банку, дата валютування, оригінальний опис банку (як надруковано у виписці; окреме поле, яке не можна змінити; з нього визначається мерчант транзакції). Транзакція показує ці дані як «початкова сума, курс, сума розрахунку, дата валютування».
7. Операція (подія) має одну або кілька ніг (актив або валюта, кількість, рахунок) і окрему ногу комісії.
8. Суми зберігаються як точні десяткові значення з точністю до 18 знаків після коми (криптовалюти зберігають 18 знаків); обчислення ніколи не використовують числа з плаваючою комою.
9. Розпізнавання валюти: коди ISO; символи (неоднозначні — знак долара, «kr» — лишаються позначеними, доки їх не вирішить підказка, країна IBAN або правило рецепта); числові коди ISO в колонці валюти (980 = UAH); локальні назви («гривня», «Schweizer Franken»).
10. Застарілі коди валют зберігаються як надруковано і позначаються з урахуванням дати (HRK — з 2023 року замінено на EUR, BGN — з 2026 року); RUR читається як RUB; рушій ніколи не конвертує суми сам.
11. Перевірка балансу за ланцюжком «попередній залишок + сума = наступний залишок» і звірка з початковим і кінцевим залишком виконуються окремо для кожної валюти. Початковий і кінцевий залишок виписки враховуються лише для валюти виписки.
12. Один файл із кількома валютами і окремий файл на кожну валюту дають однаковий набір нормалізованих операцій.
13. Кількість знаків після коми залежить від валюти: JPY — 0, KWD — 3, криптовалюти — ≤ 18 знаків. Сума з більшою кількістю знаків, ніж дозволяє фіатна валюта, позначається, і лише в такому разі ланцюжок балансу допускає похибку в пів мінімальної одиниці.
14. Перевірка курсу: початкова сума × курс порівнюється із сумою розрахунку з допуском 0,5 % або одна мінімальна одиниця валюти; розбіжність або перевернутий курс позначаються.
15. Наявні рахунки переводяться на нову модель без втрати даних: кожен стає контейнером з одним гаманцем у своїй валюті; залишки, транзакції та історія не змінюються.
16. Перегляд гаманців показує всі валюти кожного рахунку із залишками.
17. Наявний рахунок стає мультивалютним у його налаштуваннях: розділ «Основне» показує список валют рахунку з кнопкою «+ додати ще валюту» (той самий елемент, що й у формі нового рахунку; відкриває вибір валюти, початкового залишку і дати). Валюту, у гаманці якої немає транзакцій, можна прибрати зі списку; валюту з транзакціями прибрати не можна.

**Бізнес-правила**
- Мультивалютний рахунок = рахунок-контейнер із субрахунком на кожну валюту (одна модель для ручних рахунків та імпорту).
- Суми зберігаються в оригінальній валюті; конвертація лише за явним датованим курсом; округлення лише під час показу.
- Курс конвертації транзакцій — за курсом дати транзакції.
- Курси — щоденні офіційні курси з фіду курсів валют, із джерелом і датою.

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**
- Рахунок без операцій: гаманець у валюті рахунку із залишком 0.

**Критерії приймання**
1. **Given** у файлі рахунок «Wise» з рядками в EUR і PLN **When** відкрито крок «Рахунки» **Then** рядок рахунку показує «EUR, PLN» і «Один рахунок з гаманцями», без вибору. (FR 1)
2. **Given** мультивалютний рахунок «Wise» з гаманцем PLN з 12 транзакціями **When** користувач обирає «Винести в окремий рахунок» для PLN **Then** створено рахунок «Wise · PLN» з 12 транзакціями і тим самим залишком, а «Wise» лишається з однією валютою. (FR 2)
3. **Given** наявний рахунок «Revolut» в EUR, а у файлі в ньому рядки в EUR і 9 рядків у GBP без суми в EUR **When** на кроці «Рахунки» обрано «Це мій наявний: Revolut» **Then** рядок показує «EUR + GBP» і пропозицію «+ додати ще валюту»; після «Застосувати» «Revolut» має гаманці EUR і GBP, а 9 рядків у GBP імпортовано. (FR 3)
4. **Given** мультивалютний рахунок і файл з операціями в EUR, UAH і PLN **When** партію застосовано **Then** операції розподілено по трьох гаманцях, а гаманець PLN створено автоматично. (FR 4, 5)
5. **Given** той самий набір операцій як один файл і як три файли (по валюті) **When** обидва варіанти розібрано **Then** нормалізовані операції однакові. (FR 12)
6. **Given** файл із двома валютами, ланцюжок балансу в EUR коректний, а в UAH має розрив **When** виконується перевірка **Then** розрив позначено лише для серії UAH. (FR 11)
7. **Given** колонка валюти з кодом «980» **When** файл розібрано **Then** валюта рядків — UAH. (FR 9)
8. **Given** операції в HRK від 2024 року **When** файл розібрано **Then** валюта лишається HRK з позначкою «застарілий код, наступник EUR», а сума не конвертується. (FR 10)
9. **Given** рядок: 1 000 UAH, курс 0,0225, розрахунок 22,50 EUR **When** рядок розібрано **Then** збережено початкову суму 1 000 UAH, курс 0,0225 і суму розрахунку 22,50 EUR без позначки розбіжності. (FR 6, 14)
10. **Given** рядок: 1 000 UAH, курс 0,0225, розрахунок 25,00 EUR **When** рядок розібрано **Then** рядок позначено «розбіжність курсу». (FR 14)
11. **Given** сума «1500,5» у JPY **When** файл розібрано **Then** рядок позначено «точність перевищує валюту». (FR 13)
12. **Given** операція з криптовалютою на 0,000000000000000001 **When** вона збережена **Then** сума збережена точно з 18 знаками. (FR 8)
13. **Given** операція з комісією банку 1,50 EUR **When** вона збережена **Then** подія має основну ногу і окрему ногу комісії. (FR 7)
14. **Given** символ «kr» без підказки й без IBAN **When** файл розібрано **Then** валюта позначена як неоднозначна і потребує рішення. (FR 9)
15. **Given** наявний ручний рахунок у UAH з історією **When** виконано перехід на нову модель **Then** рахунок має один гаманець UAH, залишок і всі транзакції без змін. (FR 15)
16. **Given** рахунок з гаманцями EUR і PLN, у гаманці PLN немає транзакцій **When** користувач відкриває налаштування рахунку → «Основне» **Then** він може додати валюту кнопкою «+ додати ще валюту» і прибрати PLN, а прибрати EUR з транзакціями не може. (FR 17)

**Граничні випадки**
- Знак долара або «kr» без контексту → валюта неоднозначна, рядок на перегляд. (FR 9)
- Округлення в банківських виписках ±0,01 → ланцюжок допускає пів мінімальної одиниці лише для сум із надлишковою точністю. (FR 13)
- Валюта рядка відсутня, але колонка валюти має одну валюту → клітинка заповнюється цією валютою без зниження впевненості. (FR 9)
