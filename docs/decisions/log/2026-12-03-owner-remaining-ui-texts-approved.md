<!-- Створено: 2026-12-03 -->

# Рішення власника 2026-12-03: схвалено решту текстів інтерфейсу з позначкою «варіант від агента, потребує погодження»

Джерело: відповідь власника в чаті 2026-12-03 на питання ведучого. Це рішення власника (схвалено), а не рішення ведучого. Зміна лише в документах і знімках канви (`change-requirement`, PRC-02); код і тексти в `uk.ts`/`en.ts` не змінюються, формулювання текстів не змінюються. Продовжує [перше схвалення того ж дня](2026-12-03-owner-ui-texts-approved.md).

## Питання і відповідь (дослівно)

> Питання ведучого 2026-12-03: «Решта текстів, що чекають погодження (≈ 180: ≈ 76 записів у docs/design/ARTIFACTS.md і ≈ 100 текстів на дошках канви — інші екрани імпорту, графік рахунку, перекази): а) погодити всі як є (раджу); б) надіслати список на перегляд.»

> Відповідь власника 2026-12-03: «по друге як є».

## Рішення

Рішення власника (2026-12-03): схвалено всі тексти з позначкою «варіант від агента, потребує погодження» станом на a996e26db28a7a4aaae23ad17280edb77017fe14. Позначку замінено на «погоджено власником 2026-12-03» у `docs/design/ARTIFACTS.md` і в знімках дошок `design/canvas/*.dc.html`. Тексти, додані після цієї відповіді, охоплює третє рішення нижче.

Про кількість: питання ведучого називало ≈ 180 (≈ 76 + ≈ 100). Фактично на цьому коміті знайдено 1104 входжень позначки в знімках дошок і 73 в `docs/design/ARTIFACTS.md` (див. нижче): позначку мають і дошки, і нотатки змін. Власник відповів про всі тексти з позначкою, тож схвалено весь знайдений набір.

## Тексти за групами

1. `docs/design/ARTIFACTS.md`, нотатки змін знімка («Зміна знімка …»), 73 позначки в 72 рядках: рядки 10, 14, 16–19, 21–41, 45–58, 60, 62–65, 67–80, 92–106 (рядок 106 — 2), 108, 109, 112–116 (номери за комітом a996e26d). Кожна позначка стоїть біля групи текстів дошки; у цьому PR замінено в тексті нотатки.
2. Дошки текстів у `design/canvas/`, 1078 позначок біля текстів (стовпчик «варіант від агента» і «звідки») і 26 згадок у вступних рядках дошок, разом 1104:

- `PocBulkTexts` — 0 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocBulkTexts.dc.html`)
- `PocImportHistoryTexts` — 47 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocImportHistoryTexts.dc.html`)
- `PocMoneyAccountTexts` — 9 позначок біля текстів (`design/canvas/PocMoneyAccountTexts.dc.html`)
- `PocMoneyAccountsTexts` — 3 позначок біля текстів (`design/canvas/PocMoneyAccountsTexts.dc.html`)
- `PocMoneyHistoryReviewFailedTexts` — 9 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyHistoryReviewFailedTexts.dc.html`)
- `PocMoneyHistoryReviewQuestionsTexts` — 23 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyHistoryReviewQuestionsTexts.dc.html`)
- `PocMoneyHistoryReviewTexts` — 78 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyHistoryReviewTexts.dc.html`)
- `PocMoneyHistoryUploadTexts` — 14 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyHistoryUploadTexts.dc.html`)
- `PocMoneyImport1HistoryTexts` — 10 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyImport1HistoryTexts.dc.html`)
- `PocMoneyImport1Texts` — 41 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyImport1Texts.dc.html`)
- `PocMoneyImport2Texts` — 80 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyImport2Texts.dc.html`)
- `PocMoneyImport3Texts` — 55 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyImport3Texts.dc.html`)
- `PocMoneyImportRulesTexts` — 131 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyImportRulesTexts.dc.html`)
- `PocMoneyMergeAccTexts` — 22 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyMergeAccTexts.dc.html`)
- `PocMoneyNewTxTexts` — 18 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyNewTxTexts.dc.html`)
- `PocMoneyPairsTexts` — 18 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyPairsTexts.dc.html`)
- `PocMoneyReviewTexts` — 18 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyReviewTexts.dc.html`)
- `PocMoneyRulesHistoryTexts` — 7 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyRulesHistoryTexts.dc.html`)
- `PocMoneyRulesTexts` — 3 позначок біля текстів (`design/canvas/PocMoneyRulesTexts.dc.html`)
- `PocMoneySuggestionAcceptTexts` — 19 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneySuggestionAcceptTexts.dc.html`)
- `PocMoneySuggestionsTexts` — 29 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneySuggestionsTexts.dc.html`)
- `PocMoneyTxDetailTexts` — 40 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocMoneyTxDetailTexts.dc.html`)
- `PocMoneyTxTexts` — 6 позначок біля текстів (`design/canvas/PocMoneyTxTexts.dc.html`)
- `PocPlanBudgetPlanTexts` — 4 позначок біля текстів (`design/canvas/PocPlanBudgetPlanTexts.dc.html`)
- `PocPlanBudgetTexts` — 171 позначок біля текстів (`design/canvas/PocPlanBudgetTexts.dc.html`)
- `PocPlanCompareTexts` — 13 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanCompareTexts.dc.html`)
- `PocPlanDebtsTexts` — 31 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanDebtsTexts.dc.html`)
- `PocPlanFlowTexts` — 17 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanFlowTexts.dc.html`)
- `PocPlanGoalsTexts` — 124 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanGoalsTexts.dc.html`)
- `PocPlanPeriodTexts` — 11 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanPeriodTexts.dc.html`)
- `PocPlanRecurringTexts` — 15 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocPlanRecurringTexts.dc.html`)
- `PocSettingsCategoriesTexts` — 12 позначок біля текстів + 1 у вступі дошки (`design/canvas/PocSettingsCategoriesTexts.dc.html`)

Те саме слово «погоджено власником 2026-12-03» замінило позначку в тексті вимоги `docs/requirements/fin/FIN-12.md` (тексти варіантів у діалозі злиття; тексти не змінено, відбиток FR 12 оновлено), у `docs/plans/poc-wave-2.md` і в коментарі тесту `apps/web/src/debts/debts.test.tsx` (тексти «Гасити щомісяця: …»).

## Що не змінено

- Нотатки, що описують зняття позначки раніше (`docs/design/ARTIFACTS.md`, рядки 9, 24, 36, 41, 56, 62, 67, 71, 80, 115, 116) — історія, не позначка на тексті.
- Правило 6 «Тексти інтерфейсу»: було збережене цим рішенням; третім рішенням нижче його змінено (позначки і погодження більше нема).

# Рішення власника 2026-12-03: IMP-18@PoC FR 1 (дубль за ідентифікатором операції) перенесено в MVP

Джерело: відповідь власника в чаті 2026-12-03 на питання ведучого. Це рішення власника (схвалено). Зміна лише в документах (`change-requirement --move`, PRC-02).

## Питання і відповідь (дослівно)

> Питання ведучого 2026-12-03: «**1. Повторне завантаження: шукати дублі за ідентифікатором операції (IMP-18 FR 1)?**
> За вимогою дубль шукають за парою «рахунок + ідентифікатор операції». Тут два конфлікти:
> - ваше рішення від 01.12 каже, що два однакові рядки в одному файлі — це дві транзакції, а пошук за ідентифікатором зробив би другий рядок дублем;
> - у файлах CSV і Excel надійного ідентифікатора немає: «номер документа» та подібні колонки часто повторюються.
> Варіанти:
> - а) Рахувати збіги за ідентифікатором так само, як зараз рахуються однакові рядки: повтори всередині файлу лишаються, з бази віднімається лише те, що там уже є. Ідентифікатором вважати тільки колонку, яку шаблон банку позначає як надійну. Це окрема робота на сервері і зміна бази.
> - б) Один ідентифікатор — одна транзакція, навіть усередині файлу. Тоді треба змінити ваше рішення від 01.12.
> - в) Перенести цей пункт у MVP, де з'являться формати з надійними ідентифікаторами (OFX, CAMT, MT940). Зараз дублі й так ловить порівняння самих рядків. Раджу цей варіант: зараз ідентифікатор нічого не додає, а ризик хибних дублів реальний.»

> Відповідь власника 2026-12-03: «ок, як радиш» = в).

## Рішення

Рішення власника (2026-12-03): варіант в). У PoC дублі шукають лише за ключем рядка (IMP-18@PoC FR 2 стає FR 1; підрахунок перекриття, рішення від 01.12, не змінено); пошук за парою «рахунок + ідентифікатор» — у MVP (IMP-18@MVP FR 1, нумерація там не змінилася). Нумерація в зрізі PoC зсунулася: FR 2–5 стали FR 1–4; цитати в 7 тестах оновлено, зміст тестів і коду не змінено. Залежних зрізів немає (`--impact`); сценарії UC-IMP-12 і UC-IMP-17 описують MVP, їхні посилання на пункти IMP-18 лишаються вірними.

## Третє рішення: на майбутнє тексти не погоджують

Джерело: повідомлення власника в чаті 2026-12-03. Це рішення власника, а не ведучого.

> Повідомлення власника 2026-12-03: «на майбутнє не треба погоджувати зі мною тексти».

Рішення власника (2026-12-03): «на майбутнє не треба погоджувати зі мною тексти». Тексти інтерфейсу, які пишуть агенти, погодження власника не потребують; позначка «варіант від агента, потребує погодження» і процес погодження скасовані. Власник може змінити будь-який текст пізніше (правило 7 «Тексти інтерфейсу»).

Що змінено (цей PR):

- `newTx.similarSaved` («Транзакцію додано. Перевірте, чи це не повтор.») охоплено цим рішенням: позначку знято в дошці `PocMoneyNewTxTexts` і в нотатці `docs/design/ARTIFACTS.md` (рядок 11).
- Правила: `docs/design/ARTIFACTS.md` («Тексти інтерфейсу», правило 6 і формат блоку), `.claude/skills/screen-from-canvas/SKILL.md`, `.claude/skills/review-pr/SKILL.md`, `.claude/skills/pr-pipeline/SKILL.md` («Мовчання в чаті», пункт (e): перелік текстів із позначкою прибрано). Правило тримається в одному місці: `docs/design/ARTIFACTS.md`, правило 6.
- Історичні нотатки (журнали, нотатки змін знімка) не змінено.
