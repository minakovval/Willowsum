# INS — module requirements

Scope: Insurance policies, coverage analysis and insurance schedule. Source: tab 5 of the Willowsum product specification.

## Module intro (from the specification tab)

Модуль охоплює сховище документів і їх типи, страхові поліси й аналіз покриття, сповіщення і тригери, універсальний список, глобальний пошук, масові дії, єдиний імпорт даних, стани екранів, підтримку, стандартні й заплановані звіти, а також імпорт банківських виписок: рушій розпізнавання, рецепти й шаблони, мультивалютність, парування, контрольні суми, PDF і OCR.

Shared text of this tab (title, intro, common sections) is kept in [../doc/README.md](../doc/README.md).

## Requirements

| ID | Title | Release | Priority |
| --- | --- | --- | --- |
| [INS-01](INS-01.md) | Страхові поліси | capital-4 | M |
| [INS-02](INS-02.md) | Аналіз покриття і страховий розклад | capital-4 (страховий розклад: формується як звіт «Страховий розклад» у розділі «Звіти»; кнопка на картці поліса відкриває цей звіт; без фото предметів); capital-6 (аналіз покриття, пункти 1–8; фото предметів; застосування ліміту плану) | S |
