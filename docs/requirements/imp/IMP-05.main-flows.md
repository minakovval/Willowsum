# IMP-05@main-flows · Контрольні суми, розриви історії та захист від чужого рахунку
> Згенеровано з [IMP-05.md](IMP-05.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-05@poc
- Залежить від: IMP-01@main-flows, IMP-02@main-flows
- Дизайн: Review
- Спільні правила: П-8, П-17, П-24
- Сценарії: UC-IMP-11, UC-IMP-13, UC-IMP-14, UC-IMP-17
- Модуль: import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/application/imp02-pair-sums.test.ts, apps/api/src/modules/file-parsers/application/imp02-unread-sides.test.ts, apps/api/src/modules/file-parsers/application/imp05-checks.test.ts, apps/api/src/modules/file-parsers/application/imp05-three-decimals.test.ts, apps/api/src/modules/file-parsers/application/imp05-card-debt.test.ts, apps/api/src/modules/file-parsers/application/imp05-word-signs.test.ts, apps/api/src/modules/file-parsers/application/sec643-card-debt.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp05-parse-checks.test.ts, apps/api/src/modules/file-parsers/application/sec632-checks.test.ts, apps/api/src/modules/import-sessions/application/imp05-readiness.test.ts, apps/api/test/imp05-batch-decisions.it.test.ts, apps/api/src/modules/import-sessions/application/sec636-readiness.test.ts, apps/api/test/sec636-decisions.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-parse-step.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/import-sessions/adapters/http/sec639-mask.test.ts, apps/api/test/imp01-apply.it.test.ts, apps/api/test/sec647-apply.it.test.ts, apps/api/test/imp01-apply-b.it.test.ts, apps/api/test/sec655-apply-b.it.test.ts, apps/api/src/modules/file-parsers/application/imp02-card-currency.test.ts, apps/web/src/import/imp08a-files.test.tsx, apps/web/src/import/imp08b-review.test.tsx, apps/api/src/modules/file-parsers/application/imp02-mono-fee.test.ts, apps/api/src/modules/file-parsers/application/imp05-chain-one-day.test.ts, apps/api/src/modules/file-parsers/application/imp02-chain-same-day.test.ts, apps/api/src/modules/file-parsers/application/sec704-chain-adversarial.test.ts, apps/api/src/modules/file-parsers/application/imp05-turnover-row.test.ts, apps/web/src/import/imp05-card-facts.test.tsx, apps/web/src/import/g16-questions.test.tsx, apps/api/src/modules/file-parsers/application/imp05-user-table.test.ts, apps/api/test/imp08-created-accounts.it.test.ts, apps/api/src/modules/file-parsers/application/imp05-operation-amount.test.ts, apps/api/src/modules/import-sessions/application/imp05-group-questions.test.ts

**Мета.** Як користувач, я хочу, щоб система перевіряла виписку її власними підсумками, помічала пропущені періоди і не давала імпортувати файл іншого рахунку, щоб помилки розпізнавання не потрапили в облік непомітно.

**Функціональні вимоги**
1. Розбіжність контрольних сум → питання кроку «Перевірка» без обраного варіанта з різницею; воно має два варіанти: «Застосувати й оновити залишок до виписки» і «Застосувати без оновлення залишку».
2. Для рахунку, що створюється імпортом, розриву не шукають: попередньої виписки немає. Для наявного рахунку розрив — питання кроку «Перевірка» з обраним варіантом «Записати так» і другим варіантом «Додати пропущений файл», який повертає на «Файли».
3. Порівняння діє для рахунку з рішенням «Це мій наявний». Для рахунку, що створюється з файлу, чужого рахунку не буває. Невідповідність — блокувальне питання кроку «Перевірка» з варіантами «Так, це правильний рахунок» і рахунком, що підходить.
4. Позначки «клітинки з формулами» і «приховані аркуші» показано на картці файлу як факт. Для таблиці користувача «залишок не перевірявся» не показується. «Немає транзакцій» — помилка файлу.
5. Застосування блокують лише два питання без обраного варіанта: чужий рахунок («Підтвердіть рахунок») і розбіжність контрольних сум («Розбіжність підсумків»). Доки на них немає відповіді, «Застосувати» недоступне з цим поясненням.
6. Решта невизначеного — неоднозначні суми, порядок дня й місяця, непідтверджений знак, знак картки, інші позначки — стає питанням з обраним варіантом системи. Застосування воно не блокує. Якщо відповідь дала система, а не людина, це записано в історії партії.

**Бізнес-правила**
- Рушій не вирішує мовчки. Невизначене стає питанням з обраним варіантом і підставою, і його видно на кроці «Перевірка». Блокувальні питання обраного варіанта не мають.

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**
- Позначки — питання кроку «Перевірка». Блокувальне не має обраного варіанта, решта — мають. Банерів над переглядом немає. Якщо всі перевірки пройдено, картка файлу показує «Підсумки виписки збігаються».

**Критерії приймання**
1. **Given** партія з рядком «1.234» без доказів формату **When** користувач натискає «Застосувати», не відкривши питання **Then** застосовано прочитання системи, а в історії партії записано, що відповідь дала система. (FR 6)
2. **Given** виписка з розбіжністю контрольних сум 10,00 € **When** відкрито «Перевірка» **Then** питання розбіжності без обраного варіанта, а «Застосувати» недоступне з поясненням «Розбіжність підсумків». (FR 1, 5)
3. **Given** таблиця користувача без жодного залишку **When** її розібрано **Then** ні картка файлу, ні «Перевірка» не показують «залишок не перевірявся». (FR 4)
4. **Given** виписка картки ··5678, для якої на кроці «Рахунки» обрано «Створити рахунок» **When** відкрито «Перевірка» **Then** питання про чужий рахунок немає. (FR 3)

**Граничні випадки**
- Виписка без підсумків → перевірки «не перевірялося»: для виписки — рядок картки файлу «залишок не перевірявся», для таблиці — нічого. (FR 4)
