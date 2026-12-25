# IMP-02@poc · Мультивалютні рахунки та модель події з ногами
> Згенеровано з [IMP-02.md](IMP-02.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** poc · **Пріоритет:** M

**Зв'язки**
- Розширює: —
- Залежить від: FIN-01@poc, FIN-04@poc, VAL-04@poc
- Дизайн: S-054
- Спільні правила: П-10, П-24, П-25, П-26, ARC-11
- Сценарії: UC-IMP-07, UC-IMP-08, UC-IMP-09, UC-IMP-11
- Модуль: accounts, import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/application/imp02-pair-sums.test.ts, apps/api/src/modules/import-sessions/application/sec2451-shared-sign.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sides.test.ts, apps/api/src/modules/file-parsers/application/imp02-cheque-operation-format.test.ts, apps/api/src/modules/file-parsers/application/imp02-side-stand-in.test.ts, apps/api/src/modules/ledger/domain/imp02-legs.test.ts, apps/api/src/modules/ledger/imp02-legs.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallets.test.ts, apps/api/test/imp02-currencies.it.test.ts, apps/api/test/sec284-wallet-usage.it.test.ts, apps/api/src/modules/ledger/domain/sec284-legs.test.ts, apps/api/test/sec292-wallet-usage-wiring.test.ts, apps/api/test/fin01-ec4-account-lock.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-events.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp02-parse-events.test.ts, apps/api/src/modules/file-parsers/application/sec627-events.test.ts, apps/api/src/modules/file-parsers/application/imp02-card-currency.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-mcc.test.ts, apps/api/src/modules/file-parsers/application/sec698-guards.test.ts, apps/api/src/modules/file-parsers/application/imp02-bank-text.test.ts, apps/api/src/modules/import-sessions/application/imp02-bank-fields.test.ts, apps/api/test/imp02-bank-fields.it.test.ts, apps/api/test/sec696-probe.test.ts, apps/api/test/sec696-probe.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-mono-fee.test.ts, apps/api/src/modules/ledger/domain/imp02-transaction-fee.test.ts, apps/api/src/modules/import-sessions/application/imp02-fee-rows.test.ts, apps/api/test/imp02-mono-fee.it.test.ts, apps/web/src/transactions/imp02-bank-fields.test.tsx, apps/api/test/sec703-fee-guards.it.test.ts, apps/web/src/import/imp08b-review.test.tsx, apps/api/src/modules/file-parsers/application/imp02-chain-same-day.test.ts, apps/api/test/imp02-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-currency-series.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-currencies.test.ts, apps/api/src/modules/file-parsers/application/imp02-legacy-followups.test.ts, apps/api/test/imp02-legacy-flag.it.test.ts, apps/api/test/sec828-apply-wallets.it.test.ts, apps/api/src/modules/file-parsers/application/sec828-chain.test.ts, apps/api/src/modules/import-sessions/application/imp08-review-rows.test.ts, apps/api/test/imp08-review-api.it.test.ts, apps/web/src/import/imp02g14-currencies.test.tsx, apps/api/src/modules/import-sessions/application/imp02-g14-currencies.test.ts, apps/api/src/modules/import-sessions/application/imp02-g14b-add-currencies.test.ts, apps/api/test/imp02-g14b-add-currency.it.test.ts, apps/api/test/sec1781-add-currency.it.test.ts, apps/api/src/modules/import-sessions/application/sec1781-add-currencies.test.ts, apps/api/test/imp02-wallet-moves.it.test.ts, apps/api/src/modules/accounts/domain/imp02-wallet-moves.test.ts, apps/web/src/import/imp02-wallet-moves.test.tsx, apps/api/src/modules/file-parsers/application/imp02-net-fee.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sum.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-currency.test.ts, apps/api/src/modules/file-parsers/application/imp02-header-signs.test.ts, apps/api/src/modules/file-parsers/application/sec2451-header-names.test.ts, apps/api/src/modules/import-sessions/application/sec2451-operation-sum.test.ts, apps/api/src/modules/import-sessions/application/imp02-named-currency-choice.test.ts

**Мета.** Як користувач мультивалютного рахунку (наприклад, картки з гаманцями в EUR, UAH і PLN), я хочу імпортувати виписки з кількома валютами, щоб кожна операція потрапила у правильний валютний гаманець із початковою сумою і курсом банку.

**Функціональні вимоги**
1. Система повинна підтримувати мультивалютний рахунок як рахунок-контейнер із субрахунком (гаманцем) на кожну валюту. Та сама модель використовується для ручних рахунків та імпорту.
2. Рядок імпорту прив'язується до пари «рахунок, валюта». Гаманець для нової валюти створюється автоматично під час застосування партії.
3. Однавалютний рахунок приймає лише рядки у своїй валюті; рядок в іншій валюті стає помилкою «валюта не належить рахунку».
4. Для кожної операції зберігаються: валюта рахунку, валюта операції та початкова сума, валюта і сума розрахунку, курс банку, дата валютування, оригінальний опис банку (як надруковано у виписці; окреме поле, яке не можна змінити; з нього визначається мерчант транзакції). Транзакція показує ці дані як «початкова сума, курс, сума розрахунку, дата валютування».
5. Операція (подія) має одну або кілька ніг (актив або валюта, кількість, рахунок) і окрему ногу комісії.
6. Суми зберігаються як точні десяткові значення з точністю до 18 знаків після коми (криптовалюти зберігають 18 знаків); обчислення ніколи не використовують числа з плаваючою комою.
7. Перевірка балансу за ланцюжком «попередній залишок + сума = наступний залишок» і звірка з початковим і кінцевим залишком виконуються окремо для кожної валюти. Початковий і кінцевий залишок виписки враховуються лише для валюти виписки.
8. Один файл із кількома валютами і окремий файл на кожну валюту дають однаковий набір нормалізованих операцій.
9. Розпізнавання валюти: коди ISO; символи (неоднозначні — знак долара, «kr» — лишаються позначеними, доки їх не вирішить підказка, країна IBAN або правило рецепта); числові коди ISO в колонці валюти (980 = UAH). Локальних назв валют («гривня», «Schweizer Franken») рушій не розпізнає: така валюта позначається як невідома і потребує рішення користувача.
10. Застарілих кодів валют (HRK, BGN, RUR) рушій особливо не обробляє: рядок із кодом, якого немає серед чинних кодів ISO, позначається «невідома валюта» і потребує рішення користувача; рушій ніколи не конвертує суми сам.
11. Кількість знаків після коми залежить від валюти: JPY — 0, KWD — 3, криптовалюти — ≤ 18 знаків. Сума з більшою кількістю знаків, ніж дозволяє фіатна валюта, позначається, і лише в такому разі ланцюжок балансу допускає похибку в пів мінімальної одиниці.
12. Перевірка курсу: початкова сума × курс порівнюється із сумою розрахунку з допуском 0,5 % або одна мінімальна одиниця валюти; розбіжність або перевернутий курс позначаються.
13. Наявні рахунки переводяться на нову модель без втрати даних: кожен стає контейнером з одним гаманцем у своїй валюті; залишки, транзакції та історія не змінюються.
14. Перегляд гаманців показує всі валюти кожного рахунку із залишками.
15. Наявний рахунок стає мультивалютним у його налаштуваннях: розділ «Основне» показує список валют рахунку з кнопкою «+ додати ще валюту» (той самий елемент, що й у формі нового рахунку; відкриває вибір валюти, початкового залишку і дати). Валюту, у гаманці якої немає транзакцій, можна прибрати зі списку; валюту з транзакціями прибрати не можна.

**Бізнес-правила**
- Мультивалютний рахунок = рахунок-контейнер із субрахунком на кожну валюту (одна модель для ручних рахунків та імпорту).
- Суми зберігаються в оригінальній валюті; конвертація лише за явним датованим курсом; округлення лише під час показу.
- Курс конвертації транзакцій — за курсом дати транзакції.
- Колонка чисел, назва якої не називає суму («Разом», «Бали», «Total»), не стає сумою, коли назва іншої колонки упізнає її як витрати чи надходження і в тій є суми, а колонки з назвою суми немає: сума береться з упізнаної сторони, а коли рушій не читає її однозначно (одна сторона без пари), рядок лишається непрочитаним із позначкою. Виняток: колонка з власними знаками «мінус», яка не є наростаючим підсумком, і колонка з кодом валюти в назві.
- Курси — щоденні офіційні курси з фіду курсів валют, із джерелом і датою.

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**
- Рахунок без операцій: гаманець у валюті рахунку із залишком 0.
- Помилка рядка: «Валюта не належить рахунку» з пропозицією обрати мультивалютний рахунок.

**Критерії приймання**
1. **Given** мультивалютний рахунок і файл з операціями в EUR, UAH і PLN **When** партію застосовано **Then** операції розподілено по трьох гаманцях, а гаманець PLN створено автоматично.
2. **Given** той самий набір операцій як один файл і як три файли (по валюті) **When** обидва варіанти розібрано **Then** нормалізовані операції однакові.
3. **Given** файл із двома валютами, ланцюжок балансу в EUR коректний, а в UAH має розрив **When** виконується перевірка **Then** розрив позначено лише для серії UAH.
4. **Given** однавалютний рахунок у EUR і рядок у PLN **When** партію розібрано **Then** рядок має помилку «валюта не належить рахунку».
5. **Given** рядок: 1 000 UAH, курс 0,0225, розрахунок 22,50 EUR **When** рядок розібрано **Then** збережено початкову суму 1 000 UAH, курс 0,0225 і суму розрахунку 22,50 EUR без позначки розбіжності.
6. **Given** рядок: 1 000 UAH, курс 0,0225, розрахунок 25,00 EUR **When** рядок розібрано **Then** рядок позначено «розбіжність курсу».
7. **Given** колонка валюти з кодом «980» **When** файл розібрано **Then** валюта рядків — UAH.
8. **Given** операції з кодом валюти RUR **When** файл розібрано **Then** рядки позначено «невідома валюта» і вони потребують рішення користувача, а сума не конвертується.
9. **Given** сума «1500,5» у JPY **When** файл розібрано **Then** рядок позначено «точність перевищує валюту».
10. **Given** операція з криптовалютою на 0,000000000000000001 **When** вона збережена **Then** сума збережена точно з 18 знаками.
11. **Given** операція з комісією банку 1,50 EUR **When** вона збережена **Then** подія має основну ногу і окрему ногу комісії.
12. **Given** символ «kr» без підказки й без IBAN **When** файл розібрано **Then** валюта позначена як неоднозначна і потребує рішення.
13. **Given** наявний ручний рахунок у UAH з історією **When** виконано перехід на нову модель **Then** рахунок має один гаманець UAH, залишок і всі транзакції без змін.
14. **Given** рахунок з гаманцями EUR і PLN, у гаманці PLN немає транзакцій **When** користувач відкриває налаштування рахунку → «Основне» **Then** він може додати валюту кнопкою «+ додати ще валюту» і прибрати PLN, а прибрати EUR з транзакціями не може.

**Граничні випадки**
- Знак долара або «kr» без контексту → валюта неоднозначна, рядок на перегляд.
- Округлення в банківських виписках ±0,01 → ланцюжок допускає пів мінімальної одиниці лише для сум із надлишковою точністю.
- Валюта рядка відсутня, але колонка валюти має одну валюту → клітинка заповнюється цією валютою без зниження впевненості.
