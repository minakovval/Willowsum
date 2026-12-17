# ADM — module requirements

Scope: Platform admin panel: feature catalogue, plan x feature matrix, versions, staff. Source: tab 1 of the Willowsum product specification.

## Module intro (from the specification tab)

Модуль охоплює обліковий запис користувача (реєстрація, вхід, двофакторна автентифікація, сесії, профіль, валюта звітності, експорт і закриття акаунта), робочий простір родини з ролями, обмеженням доступу і журналом аудиту, а також плани, підписки, оплату й адмін-панель, через яку персонал керує складом планів без релізу.

Shared text of this tab (title, intro, common sections) is kept in [../acc/README.md](../acc/README.md).

## Requirements

| ID | Title | Release | Priority |
| --- | --- | --- | --- |
| [ADM-01](ADM-01.md) | Каталог функцій | cloud | M |
| [ADM-02](ADM-02.md) | Матриця «план × функція» | cloud; billing-2 (сервіс прав застосовує ліміти матриці); mobile-apps (прив'язка до продуктів App Store і Google Play, кілька каналів оплати) | M |
| [ADM-03](ADM-03.md) | Версії й публікація | cloud | M |
| [ADM-04](ADM-04.md) | Захист існуючих користувачів | cloud (правило захисту в панелі, п. 1); billing (закріплення умов і повідомлення користувачам, п. 2–5) | M |
| [ADM-05](ADM-05.md) | Ролі та безпека адмін-панелі | cloud | M |
| [ADM-06](ADM-06.md) | Індивідуальні перевизначення | billing | S |
| [ADM-07](ADM-07.md) | Ринки і регіони | billing | S |
| [ADM-08](ADM-08.md) | Попередній перегляд | billing | S |
| [ADM-09](ADM-09.md) | Звіти про плани і використання функцій | billing | S |
