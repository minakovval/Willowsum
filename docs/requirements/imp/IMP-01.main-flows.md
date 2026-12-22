# IMP-01@main-flows · Завантаження файлів, партії та оригінали у сховищі
> Згенеровано з [IMP-01.md](IMP-01.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** main-flows · **Пріоритет:** M

**Зв'язки**
- Розширює: IMP-01@poc
- Залежить від: FIN-01@main-flows, FIN-03@main-flows
- Дизайн: Files, Accounts, Unfinished
- Спільні правила: П-8, П-10, П-21, П-24, ARC-06, NFR-01, NFR-12, NFR-15, CMP-74
- Сценарії: UC-IMP-01, UC-IMP-02, UC-IMP-10, UC-IMP-17, UC-IMP-18, UC-IMP-21, UC-IMP-24
- Модуль: import-sessions, file-parsers, file-storage, transactions
- Перевіряється: apps/api/src/modules/file-storage/adapters/inspection/inspect.test.ts, apps/api/src/modules/file-storage/adapters/isolation/run.test.ts, apps/api/src/modules/file-storage/application/upload-budget.test.ts, apps/api/src/modules/import-sessions/domain/imp01-batch-states.test.ts, apps/api/test/imp01-import-batches.it.test.ts, apps/api/test/imp01-import-batch-lifecycle.it.test.ts, apps/api/test/sec599-import-batch-lifecycle.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-parse-step.test.ts, apps/api/test/imp01-parse-step.it.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-apply.test.ts, apps/api/test/imp01-apply.it.test.ts, apps/api/test/sec647-apply.it.test.ts, apps/api/src/modules/import-sessions/application/sec647-apply.test.ts, apps/api/test/imp01-apply-b.it.test.ts, apps/api/test/sec655-apply-b.it.test.ts, apps/api/test/imp04-rollback.it.test.ts, apps/api/src/modules/file-parsers/application/imp01-bank-status.test.ts, apps/api/src/modules/import-sessions/application/imp01-bank-status.test.ts, apps/api/src/modules/file-parsers/application/imp01-excel-table.test.ts, apps/api/src/modules/import-sessions/application/imp01-no-plan-limits.test.ts, apps/api/src/modules/categorization/domain/bud01-dictionary.test.ts, apps/api/test/bud01-import-categories.it.test.ts, apps/api/src/modules/import-sessions/application/imp01-history-record.test.ts, apps/web/src/importHistory/imp01-history.test.tsx, apps/web/e2e/imp01-history.spec.ts, apps/api/src/modules/file-storage/adapters/isolation/inspect-concurrency.test.ts, apps/api/src/modules/file-storage/adapters/isolation/sec917-inspect-turns.test.ts, apps/api/src/modules/file-parsers/application/imp01-shared-strings-cap.test.ts, apps/api/src/modules/file-parsers/application/imp01-revolut-states.test.ts, apps/api/src/modules/import-sessions/application/imp01-revolut-template.test.ts, apps/api/src/modules/import-sessions/application/sec1143-revolut-pending.test.ts, apps/api/test/imp04-apply-c.it.test.ts, apps/web/src/import/imp08c-result.test.tsx, apps/api/src/modules/import-sessions/domain/imp01-draft-policy.test.ts, apps/api/test/imp01-draft.it.test.ts, apps/web/src/import/imp08a-files.test.tsx, apps/web/src/import/g13-draft.test.tsx, apps/web/e2e/acc-main-flows-06-unfinished-import.spec.ts, apps/api/test/imp01-main-flows-record.it.test.ts, apps/web/src/importHistory/mf11-history.test.tsx, apps/web/src/import/imp01-draft-cancel.test.tsx, apps/web/e2e/imp01-draft-cancel.spec.ts

**Мета.** Як користувач без підключеного банку, я хочу масово завантажувати виписки й експорти транзакцій з банків та інших сервісів у будь-якому поширеному форматі, щоб отримати свої транзакції в продукті без ручного введення, а оригінали файлів зберігалися як докази.

**Функціональні вимоги**
1. Система повинна імпортувати файли партіями. Одна партія — це один імпорт: усі його файли, а також рахунки й категорії, створені з них, застосовуються і скасовуються разом. Рахунки визначаються з файлів. Файл може мати один рахунок, кілька (колонка рахунку в рядку, аркуш або блок на рахунок) або жодного. Загального вибору рахунку для партії немає. Партію створює Owner; назва необов'язкова.
2. Рахунок з файлу зіставляється з активними грошовими рахунками простору: поточними, кредитними картками (позначка «кредитна картка») і рахунками типу «Кредит» (позначка «кредит»). Закриті рахунки не пропонуються. Якщо рахунків у просторі немає, кожен рахунок з файлу типово створюється.
3. До партії можна завантажити один або багато файлів за раз. Підтримувані формати — CSV, TSV, XLSX і XLS (Excel 97–2003). Формат визначається за вмістом, а не за розширенням. Система визначає й тип даних файлу: виписка банку (рахунок банку і його операції, категорії банку, якщо є) або таблиця користувача з розбором (колонка категорій, колонка чи аркуші рахунків, кілька років). Тип показано на картці файлу як факт. Користувача питають лише тоді, коли від відповіді залежить результат: колонка категорій у виписці — «ваш розбір чи категорії банку».
4. Партія зберігає версії рушія, набору профілів банків і рецепта розбору, застосованих до кожного файлу. Запис партії в історії імпортів містить: дату, автора, рахунки кожного файлу і створені імпортом рахунки й категорії, профіль або рецепт із версією, версію рушія, кількості імпортованих, пропущених рядків, дублів і помилок, стан звірки залишку, посилання на оригінал і на файл помилок.
5. Перелік станів партії не змінюється. Незастосована партія — чернетка імпорту. Стан «відкочено» в інтерфейсі зветься «Імпорт скасовано».
6. Нічого не записується в облік до явної дії «Застосувати», зокрема рахунки й категорії, створені з файлу. До неї вони існують лише як рішення чернетки й ніде, крім майстра, не видні. Застосування записує рахунки, категорії і транзакції однією операцією під блокуванням журналу простору. Повторне застосування вже застосованої партії повертає збережений результат.
7. «Почати заново» на кроці «Файли» закриває чернетку без запису: партія переходить у стан «скасовано». «Видалити чернетку» прибирає незастосовану партію разом з оригіналами (застосовану спершу потрібно відкотити). «Скасувати імпорт» на банері чернетки на «Транзакціях» після підтвердження так само прибирає незастосовану партію разом з оригіналами і зробленими виборами; у транзакції нічого не записано, повернути видалене не можна. Якщо чернетку вже застосовано чи видалено в іншому вікні, сторінка читає стан заново і не каже, що імпорт скасовано. Закриту, але не видалену чернетку видаляють за правилом чернетки: через 30 днів.
8. Розбір кожного файлу виконується в окремому процесі чи воркері з обмеженням пам'яті й часу; перевищення відхиляє лише цей файл. Технічні стелі — за другою функціональною вимогою зрізу main-flows про швидкодію імпорту, «Технічні стелі»; тут їхні числа не повторюються.
9. Незастосований імпорт — чернетка, одна на простір. Чернетка зберігає файли, рішення всіх кроків і поточний крок; «×» у майстрі зберігає її без діалогу. На «Транзакціях» показано банер «Продовжити імпорт». Після «Застосувати» банер чернетки зникає; доки список «Лишилось вирішити» не виконано, на «Транзакціях» — банер «Продовжити розбір». Повторне завантаження того самого файлу відкриває чернетку. Чернетку, яку не відкривали 30 днів, видалено разом з оригіналами файлів; за 3 дні до цього банер каже, коли саме. Застосовані й відкочені партії так не видаляються.

**Бізнес-правила**

**Права доступу**
Простір має одного користувача — Owner; усі дії цього зрізу доступні йому. Ролі й спільний доступ до простору з'являються в MVP.

Партії іншого простору відповідають «не знайдено».

**Ліміти плану**

**Стани інтерфейсу**

**Критерії приймання**
1. **Given** простір без рахунків **When** Owner завантажує таблицю з трьома рахунками в колонці «Рахунок» і виписку картки ··4417 **Then** створено одну партію з двома файлами, а на кроці «Рахунки» для кожного рахунку з файлів обрано «Створити рахунок». (FR 1, 2)
2. **Given** CSV банку з колонкою «Категорія» і XLSX з колонками «Рахунок» і «Категорія» за 3 роки **When** файли розібрано **Then** перший має тип «Виписка банку» і питання про колонку «Категорія», а другий — тип «Ваша таблиця з розбором» без питання. (FR 3)
3. **Given** чернетка з рішенням «Створити рахунок» для «Revolut EUR» і новою категорією «Діти › Садок» **When** користувач відкриває «Рахунки» і «Категорії» до «Застосувати» **Then** ні рахунку, ні категорії там немає. (FR 6)
4. **Given** чернетка імпорту, яку не відкривали 27 днів **When** Owner відкриває «Транзакції» **Then** банер каже, що чернетку буде видалено 14 січ. 2027 р. (FR 9)

**Граничні випадки**
