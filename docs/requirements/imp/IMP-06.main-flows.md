# IMP-06@main-flows · Рецепт розбору: схема, відбиток формату, альтернативи й пояснення
> Згенеровано з [IMP-06.md](IMP-06.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-06@poc
- Залежить від: IMP-01@main-flows
- Дизайн: Files
- Спільні правила: П-24
- Сценарії: UC-IMP-10, UC-IMP-11, UC-IMP-25, UC-IMP-27, UC-IMP-44
- Модуль: import-recipes, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/domain/imp06-safe-pattern.test.ts, apps/api/src/modules/file-parsers/domain/imp06-encoding.test.ts, apps/api/src/modules/file-parsers/domain/imp06-table.test.ts, apps/api/src/modules/file-parsers/domain/imp06-format.test.ts, apps/api/src/modules/file-parsers/application/imp06-read-file.test.ts, apps/api/src/modules/file-parsers/application/imp06-xlsx-limits.test.ts, apps/api/src/modules/import-recipes/domain/imp06-recipe-schema.test.ts, apps/api/src/modules/import-recipes/application/imp06-validate-recipe.test.ts, apps/api/src/modules/file-parsers/domain/sec602-safe-pattern.test.ts, apps/api/src/modules/file-parsers/domain/sec602-table.test.ts, apps/api/src/modules/file-parsers/domain/sec602-format.test.ts, apps/api/src/modules/import-recipes/application/sec602-validate-recipe.test.ts, apps/api/src/modules/import-recipes/domain/imp06-recipe-text.test.ts, apps/api/test/imp06-import-recipes.it.test.ts, apps/api/test/sec608-import-recipes.it.test.ts, apps/api/src/modules/file-parsers/domain/imp06-alternatives.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/imp06-parse-worker.test.ts, apps/api/src/modules/file-parsers/sec607-parse-worker-only.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec619-parse-result-bound.test.ts, apps/api/src/modules/file-parsers/sec619-reader-parts-guard.test.ts, apps/api/src/modules/file-parsers/domain/imp06-followups.test.ts, apps/api/src/modules/file-parsers/domain/sec619-header-bound.test.ts, apps/api/src/modules/file-parsers/domain/imp06-account-binding.test.ts, apps/api/test/imp06-account-binding.it.test.ts, apps/api/src/modules/file-parsers/application/imp06-account-skipped-rows.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec630-opener-paths.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec624-parse-concurrency.test.ts, apps/api/src/modules/file-parsers/application/imp06-recipe-rules.test.ts, apps/api/src/modules/import-recipes/application/imp06-recipe-rules.test.ts, apps/api/src/modules/import-recipes/application/imp06-quality-gate.test.ts, apps/api/src/modules/file-parsers/domain/imp06-calendars.test.ts, apps/api/src/modules/file-parsers/application/imp06-v2-tails.test.ts, apps/api/src/modules/import-recipes/domain/imp06-account-role.test.ts, apps/api/src/modules/file-parsers/application/imp15-file-accounts.test.ts, apps/api/src/modules/file-parsers/application/imp06-main-flows-xlsx-columns.test.ts, apps/api/src/modules/file-parsers/application/imp06-main-flows-user-table.test.ts, apps/api/src/modules/file-parsers/domain/date-parts.test.ts, apps/api/src/modules/file-parsers/application/imp06-date-shapes.test.ts, apps/api/src/modules/file-parsers/application/imp02-main-flows-card-amount.test.ts

**Мета.** Як користувач, чий файл розпізнано неправильно, я хочу, щоб усі рішення рушія можна було описати і виправити зрозумілими правилами (рецептом), щоб наступні файли того самого формату читались правильно.

**Функціональні вимоги**
1. Рецепт розбору має ролі колонок: дата, дата валютування, сума, дебет, кредит, залишок, валюта, опис, контрагент, референс, статус, комісія, оригінальна сума (сума у валюті операції), оригінальна валюта (валюта операції), курс обміну, категорія банку, MCC (код категорії продавця), рахунок, категорія, підкатегорія, позначка переказу, нотатка, теги, ігнорувати. Значення колонок рахунку, категорії, нотатки й тегів читаються з файлу. Для виписки з відповіддю «Категорії банку» колонку категорії прочитано, але не перенесено. Ролі колонок визначаються за заголовком і за вмістом колонки. Колонка суми, перерахованої банком в одну валюту (на кшталт «SUM in EUR»), ніколи не читається ні як сума, ні як перерахована сума — її роль «ігнорувати»; курс бере система. Коли у виписці є сума в валюті картки чи рахунку і поруч сума та валюта операції, сумою рядка є перша, а друга пара — оригінальна сума й валюта, хоч би скільки клітинок першої були порожні. Валюта рахунку не береться з валют операцій: вона з назви колонки суми, з колонки валюти рахунку або з рядків, де обидві суми однакові (щонайменше три, без суперечностей), — в останньому випадку це припущення, яке людина бачить і може змінити; інакше вона невідома і її питають. Рядок без суми картки читається за сумою операції лише у валюті рахунку, а порожня клітинка валюти не дає рядку з сумою операції валюту рахунку.
2. Рецепт описує, як читати кожен аркуш книги: аркуш на рахунок; аркуші за роками чи місяцями з однаковими колонками — одна таблиця; аркуш без транзакцій (зведення з формулами, порожній) пропускається. Що пропущено і чому, сказано на картці файлу; пропущений аркуш не створює рядка на кроці «Рахунки» (те саме правило аркушів — у вимозі до кроку «Рахунки» майстра імпорту).

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** XLSX з колонками «Дата», «Сума», «Рахунок», «Категорія», «Нотатка» **When** файл розібрано **Then** ролі колонок — дата, сума, рахунок, категорія, нотатка. Рядок «Сільпо, −1 284,60 ₴, 2 лист. 2025 р.» має рахунок, категорію і нотатку з файлу. (FR 1)
2. **Given** XLSX з аркушами «2023», «2024», «2025» з однаковими колонками і аркушем «Зведення» з формулами **When** файл розібрано **Then** рядки трьох аркушів прочитано як одну таблицю, а «Зведення» пропущено з причиною. (FR 2)

**Граничні випадки**
- Рецепт описує, як читати кожен аркуш книги: аркуш на рахунок; аркуші за роками чи місяцями з однаковими колонками — одна таблиця; аркуш без транзакцій (зведення з формулами, порожній) пропускається. Що пропущено і чому, сказано на картці файлу. Часовий пояс фіксується, але не застосовується: дати не зсуваються. (FR 2)
