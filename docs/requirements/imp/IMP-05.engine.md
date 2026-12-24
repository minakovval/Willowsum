# IMP-05@engine · Контрольні суми, розриви історії та захист від чужого рахунку
> Згенеровано з [IMP-05.md](IMP-05.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** engine · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-05@main-flows
- Залежить від: ENG-03@engine, ENG-04@engine, ENG-05@engine, ENG-07@engine, ENG-08@engine
- Дизайн: Review
- Спільні правила: П-8, П-17, П-24
- Сценарії: UC-IMP-11, UC-IMP-13, UC-IMP-14, UC-IMP-17
- Модуль: import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/application/imp02-pair-sums.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sides.test.ts, apps/api/src/modules/file-parsers/application/imp05-fill-amount.test.ts, apps/api/src/modules/import-sessions/application/imp05-fill-amount.test.ts, apps/api/test/imp05-fill-amount.it.test.ts, apps/api/src/modules/file-parsers/application/imp05-checks.test.ts, apps/api/src/modules/file-parsers/application/imp05-three-decimals.test.ts, apps/api/src/modules/file-parsers/application/imp05-card-debt.test.ts, apps/api/src/modules/file-parsers/application/imp05-word-signs.test.ts, apps/api/src/modules/file-parsers/application/sec643-card-debt.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp05-parse-checks.test.ts, apps/api/src/modules/file-parsers/application/sec632-checks.test.ts, apps/api/src/modules/import-sessions/application/imp05-readiness.test.ts, apps/api/test/imp05-batch-decisions.it.test.ts, apps/api/src/modules/import-sessions/application/sec636-readiness.test.ts, apps/api/test/sec636-decisions.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-parse-step.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/import-sessions/adapters/http/sec639-mask.test.ts, apps/api/test/imp01-apply.it.test.ts, apps/api/test/sec647-apply.it.test.ts, apps/api/test/imp01-apply-b.it.test.ts, apps/api/test/sec655-apply-b.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-card-currency.test.ts, apps/web/src/import/imp08a-files.test.tsx, apps/web/src/import/imp08b-review.test.tsx, apps/api/src/modules/file-parsers/application/imp02-mono-fee.test.ts, apps/api/src/modules/file-parsers/application/imp05-chain-one-day.test.ts, apps/api/src/modules/file-parsers/application/imp02-chain-same-day.test.ts, apps/api/src/modules/file-parsers/application/sec704-chain-adversarial.test.ts, apps/api/src/modules/file-parsers/application/imp05-turnover-row.test.ts, apps/web/src/import/imp05-card-facts.test.tsx, apps/web/src/import/g16-questions.test.tsx, apps/api/src/modules/file-parsers/application/imp05-user-table.test.ts, apps/api/test/imp08-created-accounts.it.test.ts, apps/api/src/modules/file-parsers/application/imp05-operation-amount.test.ts, apps/api/src/modules/import-sessions/application/imp05-group-questions.test.ts, apps/api/src/modules/import-sessions/application/imp05-typed-fields.test.ts, apps/api/test/imp05-typed-fields.it.test.ts, apps/api/src/modules/file-parsers/application/imp05-statement-charge.test.ts, apps/api/src/modules/file-parsers/application/rev2496-chosen-purchase.test.ts, apps/api/src/modules/file-parsers/application/rev2496-payment-text.test.ts, apps/api/src/modules/file-parsers/application/sec2496-charge-currency.test.ts, apps/api/src/modules/file-parsers/application/fix2496-charge-roles.test.ts, apps/web/src/import/imp05-fill-amount-screen.test.tsx, apps/web/e2e/imp05-fill-amount.spec.ts

**Мета.** Як користувач, я хочу, щоб система перевіряла виписку її власними підсумками, помічала пропущені періоди і не давала імпортувати файл іншого рахунку, щоб помилки розпізнавання не потрапили в облік непомітно.

**Функціональні вимоги**
1. Позначки «клітинки з формулами» і «приховані аркуші» показано на картці файлу як факт. Там само для кожного рахунку й кожної валюти показано стан звірки: «Перевірено», «Не сходиться» або «Не перевірено» з причиною; для таблиці користувача так само. Непорожній файл, у якому не знайдено ні операцій, ні залишків, — помилка файлу «Немає транзакцій».
2. Застосування блокують лише питання без відповіді: чужий рахунок («Підтвердіть рахунок»), розбіжність контрольних сум («Розбіжність підсумків»), відкрите поле картки підтвердження, що змінює суму, дату, знак, валюту, рахунок або кількість операцій («Підтвердьте, як читати файл»), і обов'язковий перегляд, якого ще не було («Я переглянув рядки»). Доки на них немає відповіді, «Застосувати» недоступне з цим поясненням.
3. Сумнів, що змінює лише текст опису (кодування назв), застосування не блокує: система обирає прочитання сама й ставить позначку на картці файлу, а людина може його змінити. В історії партії записано, що відповідь дала система. Жодного іншого поля система за людину не заповнює.
4. Знак суми доводять лише три підстави: доказовий ланцюжок залишків; початковий і кінцевий залишки, якщо рівність виконується лише в одному прочитанні й зміст залишку («гроші чи борг») відомий; відповідь людини. Надрукований мінус, слова CR/DR і «Списання/Зарахування», назви колонок дебету й кредиту, профіль банку, ознаки картки й більшість рядків знака не доводять: вони лише впорядковують варіанти картки підтвердження. Знак без доказу — одне відкрите поле на таблицю, а не позначка на рядках; впевненості у відсотках чи балах не показано і не враховано.
5. Для рахунку з боргом зміст залишку відповідає людина одним дотиком на рядку з ненульовим залишком: «залишок 154,20 — це ваш борг» чи «залишок 154,20 — це ваші гроші на картці». Назва залишку, кредитний ліміт і тип рахунку лише ставлять варіант першим. До відповіді ланцюжок залишків знака не доводить. Система не перевертає ні знака сум, ні знака залишків сама; після відповіді покупка збільшує борг і записується від'ємною сумою.
6. Числа, що читаються двома способами («1.234», «12,345»), без доказу у файлі ніколи не приймаються мовчки. На колонку ставиться одне питання картки підтвердження з рядком-прикладом в обох прочитаннях (1,234 і 1 234); відповідь діє для всієї колонки. Кількість знаків після коми, звична для валюти, лише впорядковує варіанти; лише у валюті без дробової частини, доведеній із файлу, прочитання з дробом неможливе. Знаки понад дозволені валютою не відкидаються й мають позначку.
7. Порядок дня й місяця, якого файл не доводить, — одне питання картки підтвердження на колонку дат. Мова файлу й країна банку лише впорядковують варіанти.

**Бізнес-правила**
- Рушій не вирішує мовчки й не обирає варіант за людину. Невизначене поле показано на картці підтвердження кроку «Перевірка» з готовими варіантами й підставою їхнього порядку. З пам'яті рахунку картка заповнена заздалегідь, але людина все одно натискає «Підтвердити».

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**
- Невизначені поля стоять на одній картці підтвердження кроку «Перевірка», а не низкою питань. Банерів над переглядом немає. Якщо стан звірки «Перевірено», картка файлу показує «Підсумки виписки збігаються».

**Критерії приймання**
1. **Given** партія з рядком «1.234» без доказів формату **When** людина не відповіла на картці підтвердження **Then** «Застосувати» недоступне з поясненням «Підтвердьте, як читати файл», жоден варіант не обрано. (FR 2)
2. **Given** файл, у якому два кодування дають різні літери лише в описах **When** його розібрано **Then** система обрала прочитання, на картці файлу є позначка, «Застосувати» доступне, а в історії партії записано, що відповідь дала система. (FR 3)
3. **Given** таблиця користувача без жодного залишку **When** її розібрано **Then** картка файлу показує «Не перевірено» з причиною «у файлі немає залишків». (FR 1)
4. **Given** карткова виписка без колонки залишку, у якій усі суми з мінусом **When** партію розібрано **Then** знак є одним відкритим полем картки підтвердження з рядком-прикладом, варіант «витрата» стоїть першим, але не обраний; рядки не мають впевненості. (FR 4)
5. **Given** рахунок з боргом і виписка з додатними залишками, назва колонки «Outstanding balance» **When** партію розібрано **Then** картка питає, борг це чи гроші, варіант «борг» стоїть першим, але не обраний; до відповіді жодного знака не перевернуто. (FR 5)
6. **Given** колонка суми, у якій кожне число має вигляд «1.234», без доказів формату **When** партію розібрано **Then** картка ставить одне питання з рядком в обох прочитаннях; після вибору «1 234» уся колонка читається так само. (FR 6)
7. **Given** валюта EUR, вибрана разом із рахунком, і вибір прочитання 1,234 **When** відповідь надіслано **Then** її прийнято, суму збережено з трьома знаками після коми і з позначкою. (FR 6)
8. **Given** колонка дат, у якій жоден день не більший за 12 **When** партію розібрано **Then** картка ставить одне питання про порядок дня й місяця на прикладі одного рядка. (FR 7)

**Граничні випадки**
