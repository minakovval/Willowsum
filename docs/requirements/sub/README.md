# SUB — module requirements

Scope: Plans, entitlements, subscription lifecycle, billing and payments. Source: tab 1 of the Willowsum product specification.

## Module intro (from the specification tab)

Модуль охоплює обліковий запис користувача (реєстрація, вхід, двофакторна автентифікація, сесії, профіль, валюта звітності, експорт і закриття акаунта), робочий простір родини з ролями, обмеженням доступу і журналом аудиту, а також плани, підписки, оплату й адмін-панель, через яку персонал керує складом планів без релізу.

Shared text of this tab (title, intro, common sections) is kept in [../acc/README.md](../acc/README.md).

## Requirements

| ID | Title | Release | Priority |
| --- | --- | --- | --- |
| [SUB-01](SUB-01.md) | Плани та права плану (entitlements) | family; основа в архітектурі й моделі даних — poc (функції вмикаються лише через механізм прав плану; у PoC усе ввімкнено, тарифів і оплати немає); billing-2 (застосування лімітів планів); mobile-apps (події й продукти App Store і Google Play); vault-2 (аварійний доступ до простору в матриці) | M |
| [SUB-02](SUB-02.md) | Життєвий цикл підписки | family; billing-2 (об'єкти понад ліміт стають лише для читання після пониження); mobile-apps (події App Store і Google Play) | M |
| [SUB-03](SUB-03.md) | Самообслуговування підписки | billing; mobile-apps (керування підпискою, купленою через App Store або Google Play) | M |
| [SUB-04](SUB-04.md) | План радника | advisors | C |
| [SUB-05](SUB-05.md) | Back office | beta (доступ підтримки до даних простору); billing (решта back office: пошук користувачів, дії над підпискою, довідники) | S |
| [SUB-06](SUB-06.md) | Промо-механіки | billing | C |
| [SUB-07](SUB-07.md) | Пропозиція апгрейду в продукті (upsell) | family (механізм прав плану без застосування лімітів); billing (ліміти, попередження і пропозиції апгрейду) | M |
| [SUB-08](SUB-08.md) | Подарунки, спеціальні програми і канали оплати | billing | C |
