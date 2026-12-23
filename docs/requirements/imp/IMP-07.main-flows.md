# IMP-07@main-flows · API шаблонів, автопідбір і повторний розбір з різницею
> Згенеровано з [IMP-07.md](IMP-07.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-07@poc
- Залежить від: IMP-01@main-flows, IMP-06@main-flows
- Дизайн: Files
- Спільні правила: П-10, П-11, П-12, П-24
- Сценарії: UC-IMP-25, UC-IMP-26, UC-IMP-27, UC-IMP-28, UC-IMP-29
- Модуль: import-recipes, import-sessions
- Перевіряється: apps/api/test/imp07-templates.it.test.ts, apps/api/src/modules/import-recipes/domain/imp07-template-schema.test.ts, apps/api/test/sec724-templates.it.test.ts, apps/api/test/imp07-reparse.it.test.ts, apps/api/src/modules/import-sessions/application/imp07-reparse.test.ts, apps/api/src/modules/import-sessions/domain/imp07-row-identity.test.ts, apps/api/src/modules/import-sessions/application/sec803-reparse-gate.test.ts, apps/web/src/importTemplates/imp07-templates.test.tsx, apps/web/src/importTemplates/imp07-reparse.test.tsx, apps/api/test/imp15-file-accounts-apply.it.test.ts

**Мета.** Як користувач, що виправив розпізнавання файлу свого банку, я хочу зберегти виправлення як шаблон, щоб наступні файли цього формату розпізнавались правильно автоматично, а зміна формату банком не проходила непомітно.

**Функціональні вимоги**
1. Автопідбір під час розбору файлу без явного рецепта бере шаблони користувача з тим самим відбитком у такому порядку: (1) з областю «рахунок» — якщо ідентифікатор рахунку у файлі (маска картки, IBAN) збігається з рахунком простору; (2) з областю «простір», від нещодавно оновленого. Файл, рахунків якого в просторі ще немає, отримує лише шаблони з областю «простір» і бібліотечні. Шаблон з областю «рахунок» зберігають для наявного рахунку; для рахунку, створеного імпортом, — лише після «Застосувати».

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

**Ліміти плану**

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** шаблон з областю «простір» для формату банку і простір без рахунків **When** завантажено файл цього формату **Then** шаблон застосовано, а картка файлу каже «Застосовано шаблон «<назва>»». (FR 1)

**Граничні випадки**
