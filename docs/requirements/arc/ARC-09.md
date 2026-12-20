# ARC-09 · Спостережуваність

**Реліз:** poc (структуровані логи на сервері без експорту телеметрії; без щотижневого сканування логів на персональні дані, зовнішньої перевірки доступності, SLO, алертів і чергового); cloud (експорт телеметрії в сервіс із даними в ЄС, щотижневе сканування логів на персональні дані, SLO і алерти, без зовнішнього монітора доступності, Q-046 «а»); admin (зовнішній монітор доступності адмін-панелі, чекає питання власнику); beta (зовнішній монітор доступності вебу, API і адмін-панелі — реліз для перших зовнішніх користувачів, рішення власника 2026-12-20) · **Пріоритет:** M

**Зв'язки**
- Зрізи: ARC-09@poc, ARC-09@cloud, ARC-09@admin, ARC-09@beta
- Модуль: —

**Релізні зрізи.** Кожен зріз повний для свого релізу: функціональні вимоги, правила, права, стани і критерії приймання, що діють у ньому, без посилань на інші зрізи. Зріз діє до релізу наступного зрізу.

| Реліз | Зріз | Що змінюється порівняно з попереднім зрізом |
| --- | --- | --- |
| poc | [ARC-09.poc.md](ARC-09.poc.md) | OpenTelemetry без експорту: структуровані логи на сервері, телеметрія без персональних даних, ідентифікатор траси, без щотижневого сканування логів і зовнішньої перевірки доступності; SLO і алерти описані в коді, але не діють |
| cloud | [ARC-09.cloud.md](ARC-09.cloud.md) | Експорт телеметрії в сервіс із даними в ЄС, щотижневе сканування логів на персональні дані з листом власнику від застосунку, SLO і алерти; зовнішнього монітора доступності немає (Q-046 «а»; монітор — у зрізі beta, рішення власника 2026-12-20) |
| admin | [ARC-09.admin.md](ARC-09.admin.md) | Зовнішній монітор доступності перевіряє і адмін-панель (рішення власника 2026-12-19: адмін-панель — реліз admin); пункт чекає питання власнику: Q-046 «а» виключає зовнішню перевірку до перших зовнішніх користувачів |
| beta | [ARC-09.beta.md](ARC-09.beta.md) | Зовнішній монітор доступності вебу, API і адмін-панелі щохвилини з двох точок у ЄС — у релізі для перших зовнішніх користувачів (рішення власника 2026-12-20: монітор перенесено з cloud; [журнал](../../decisions/log/2026-12-20-owner-arc09-external-monitor.md)) |

Рішення власника (2026-12-04): утримані пункти PoC перенести у відповідні релізи зараз, не чекаючи тегу release-poc. Тут: щотижневе сканування логів на персональні дані — у зріз MVP (реліз cloud) ([журнал](../../decisions/log/2026-12-04-owner-poc-hold-move.md)).

## Джерело зрізів

[лише poc] **Реліз:** poc · **Пріоритет:** M
[лише cloud] **Реліз:** cloud · **Пріоритет:** M
[лише admin] **Реліз:** admin · **Пріоритет:** M
[beta] **Реліз:** beta · **Пріоритет:** M

**Зв'язки**
- [лише poc] Розширює: —
- [лише cloud] Розширює: ARC-09@poc
- [лише admin] Розширює: ARC-09@cloud
- [beta] Розширює: ARC-09@admin
- Залежить від: —
- Дизайн: —
- Спільні правила: П-8, П-24
- Сценарії: —
- Модуль: —
- [лише poc] Перевіряється: apps/api/src/platform/telemetry/telemetry.test.ts, apps/api/src/platform/telemetry/server-logs.test.ts, apps/api/src/platform/telemetry/otlp.test.ts, apps/api/src/platform/telemetry/redaction.test.ts, apps/api/src/platform/telemetry/jobs.test.ts, apps/api/src/platform/config/config.test.ts, apps/api/test/telemetry-http.test.ts, apps/api/test/telemetry-db.it.test.ts, apps/api/src/platform/adapters/telemetry-arc09.test.ts, apps/api/test/observability-catalogue.test.ts, packages/api-contract/src/index.test.ts, tools/observability/test/observability.test.mjs, apps/api/src/platform/telemetry/redaction-sec85.test.ts, apps/api/src/platform/telemetry/exporters-sec85.test.ts, apps/api/src/platform/config/config-sec85.test.ts, apps/api/test/telemetry-http-sec85.test.ts, apps/api/test/telemetry-http-r2.test.ts, apps/api/test/process.it.test.ts, apps/api/test/telemetry-flags-r3.test.ts, apps/api/src/platform/telemetry/redaction-sec85r2.test.ts, apps/api/test/telemetry-http-sec85r2.test.ts
- [cloud] Перевіряється: apps/api/src/platform/telemetry/telemetry.test.ts, apps/api/src/platform/telemetry/otlp.test.ts, apps/api/src/platform/telemetry/redaction.test.ts, apps/api/src/platform/telemetry/jobs.test.ts, apps/api/src/platform/config/config.test.ts, apps/api/test/telemetry-http.test.ts, apps/api/test/telemetry-db.it.test.ts, apps/api/src/platform/adapters/telemetry-arc09.test.ts, apps/api/test/observability-catalogue.test.ts, packages/api-contract/src/index.test.ts, tools/observability/test/observability.test.mjs, apps/api/src/platform/telemetry/redaction-sec85.test.ts, apps/api/src/platform/telemetry/exporters-sec85.test.ts, apps/api/src/platform/config/config-sec85.test.ts, apps/api/test/telemetry-http-sec85.test.ts, apps/api/test/telemetry-http-r2.test.ts, apps/api/test/process.it.test.ts, apps/api/test/telemetry-flags-r3.test.ts, apps/api/src/platform/telemetry/redaction-sec85r2.test.ts, apps/api/test/telemetry-http-sec85r2.test.ts, apps/api/scripts/lib/log-scan.test.ts, tools/infra-check/test/server-logs.test.mjs

#. [лише poc] Логи, метрики і траси збираються через OpenTelemetry. У цьому релізі телеметрія не надсилається в жоден зовнішній сервіс: кожен запис логу після фільтра з п. 2 пишеться одним структурованим рядком JSON у журнал сервера (час, рівень, назва події, ідентифікатор траси, технічні атрибути); траси й метрики не зберігаються. Увімкнення експорту в сервіс із даними в ЄС — лише зміна конфігурації експортера, без змін коду.
#. [лише poc] У логах, трасах і звітах про помилки немає персональних і фінансових даних: фільтр на рівні експортера маскує email, суми, IBAN, токени та тіла запитів. Той самий фільтр діє для логів на сервері.
#. [cloud] Логи, метрики і траси збираються через OpenTelemetry і надсилаються в сервіс із даними в ЄС. Заміна сервісу — лише зміна конфігурації експортера.
#. [cloud] У логах, трасах і звітах про помилки немає персональних і фінансових даних: фільтр на рівні експортера маскує email, суми, IBAN, токени та тіла запитів.
#. [poc] Кожен запит має ідентифікатор траси, який передається у фонові задачі та показується користувачу як код помилки.
#. [лише poc] Цілі рівня сервісу (SLO) і правила алертів описані в коді, але в цьому релізі не завантажуються в жоден сервіс: алертів, дашбордів і чергового немає.
#. [лише poc] Зовнішньої перевірки доступності («живий») у цьому релізі немає: про збій власник продукту дізнається, відкривши застосунок.
#. [cloud] Сканування логів на персональні дані: щотижнева запланована задача на сервері перевіряє рядки JSON журналу сервера тими самими детекторами, що й фільтр експортера (email, IBAN, номери карток, суми, токени, координати, параметри URL); знахідка — лист власнику продукту, який надсилає сам застосунок через свій адаптер пошти, з назвою поля і детектора, але ніколи зі значенням. Задача будується разом із розгортанням production.
#. [cloud] Ключові SLO: доступність API 99,9 % на місяць; читання p95 ≤ 300 мс, запис p95 ≤ 500 мс; частка 5xx ≤ 1 %. Порушення бюджету помилок генерує алерт.
#. [лише admin] Зовнішній монітор перевіряє доступність вебу, API і адмін-панелі щохвилини з двох точок у ЄС.
#. [beta] Зовнішній монітор перевіряє доступність вебу, API і адмін-панелі щохвилини з двох точок у ЄС.

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| [лише poc] Персональні дані в телеметрії і логах сервера | 0 | Тест фільтра (щотижневе сканування логів — з MVP) |
| [cloud] Персональні дані в телеметрії | 0 | Тест фільтра + щотижневе автоматичне сканування вибірки логів |
| [cloud] Час від збою до алерту | ≤ 5 хв | Щоквартальна перевірка алертів |
[cloud]
[cloud] **Права доступу**
[cloud] не стосується — архітектурна вимога спостережуваності без власного екрана і без дій користувача: у телеметрії немає персональних і фінансових даних, а лист про знахідку сканування логів отримує лише власник продукту.
