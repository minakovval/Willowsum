# Модуль file-parsers

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Читання форматів CSV, XLS, XLSX, XML, OFX, PDF, ZIP.

Домен каталогу ARC-01: Імпорт. Реліз, з якого модуль у каталозі: PoC.

Рушій розбору, частина 1 (IMP-06@poc a, рядок 40 плану хвилі 2): читання CSV і TSV до таблиці — кодування за BOM, за суворою
перевіркою UTF-8 усього файлу (щонайменше 3 різні символи поза ASCII, немає NUL — UTF-8 з оцінкою 1 для будь-якого письма) або за
найправдоподібнішим прочитанням (UTF-8, UTF-16 LE/BE, Windows-1251, Windows-1252, CP866, KOI8-U) з альтернативами й
оцінками, роздільник з альтернативами, лапки, рядки, рядок заголовка; відбиток формату (SHA-256 нормалізованого заголовка,
кількості колонок і міток шапки) і міра схожості; безпечний діалект регулярних виразів рецепта з власним лінійним
виконавцем (Pike VM; без `RegExp`/`eval`). Чисте і детерміноване: без годинника, мережі й випадковості; файл — недовірені
дані: межі 100 МіБ, 100 000 записів, 10 млн клітинок, 512 колонок, 32 768 символів клітинки; формули не виконуються (клітинка —
текст). Застосування рецепта — наступні частини. Таблиць, маршрутів і подій немає.

Частина 2 (IMP-06@poc b, рядок 41, частина 1): рішення рушія щодо таблиці — роль кожної колонки, формат дат, формат чисел і
знак — з альтернативами (оцінка 0–1, підпис у термінах рецепта, живі приклади з файлу) і доказами «чому так» (код і числа,
текст — на клієнті); пояснення таблиці (рядок заголовка, рядки до нього, рядки даних) і валюти (колонка, код у заголовку).
Читання файлу до рядків і шаблони рецепта виконуються лише в ізольованому воркері розбору (#607 п. 3): публічний інтерфейс
не експортує `readDelimitedFile` і `compilePattern`, лише `checkPattern` (перевірка без виконання) і
`isolatedStatementParser`.

Частина 3 (IMP-02@poc b, рядок 41, частина 2): рядки виписки як події — основна нога (сума зі знаком у валюті рядка,
гаманець рахунку) і окрема нога комісії (стягнута комісія, додатна; як подія `legs` журналу), початкова сума й валюта,
курс банку, дата валютування, опис банку як надруковано (до 2 000 символів; IMP-02 п. 4, S-047: кілька колонок опису й колонка приміток — «Concepto · Movimiento · Observaciones» — разом через « · », без порожніх і повторів; одна колонка — клітинка як є). Валюта: коди ISO, числові коди, символи;
неоднозначний символ («$», «kr», «¥») вирішує символ рецепта або країна IBAN (з параметрів або з шапки файлу — назовні лише
дві літери); локальні назви й нечинні коди — «невідома валюта»; рушій суми не конвертує. Позначки: валюта не належить
однавалютному рахунку, точність перевищує валюту, розбіжність або перевернутий курс (0,5 % або одна мінімальна одиниця).
Виписка картки: якщо заголовок суми називає валюту («Сума в валюті картки (UAH)»), а поруч є початкова сума без власної
колонки валюти, колонка «Валюта» — валюта операції, а не рядка (IMP-02 п. 4; покупка за кордоном не робить файл чужим, IMP-05 EC3).
Частина 4 (IMP-06@poc п. 1 «прив'язка до рахунку», рядок 41, частина 3): воркер розбору розпечатує
`importRecipes.accountValue` відкривачем поля з household (ключ простору переноситься у воркер і витирається до читання
файлу) і шукає IBAN, номер рахунку чи маску картки в рядках до таблиці. Назовні — лише `account: { by, status }`
(`match` / `mismatch` / `not-found`; для номера рахунку — лише `match` / `not-found`), ніколи значення. Відкритого значення
в потоці API немає. Прив'язки шаблоном у шапці й колонкою — із застосуванням рецепта (п. 4). Маршрут розбору з лімітом
одночасних воркерів — наступна частина.

Частина 5 (IMP-05@poc частина 1, рядок 42): перевірка виписки її власними підсумками — чистий домен, результат у
`StatementParse.checks` (`StatementChecks`). Контрольні числа з підписаних рядків до, всередині й після таблиці
(«Вхідний залишок:», «Кінцевий залишок:», «Разом» у колонках дебету й кредиту, «Сума списань», «Кількість операцій»,
«Період»; `readFigures`) — такі рядки не є операціями й не входять в аналіз таблиці. Перевірки `controls` (`CHECK_KINDS`:
початковий і кінцевий залишок, «початковий + рядки = кінцевий», суми списань і надходжень, кількість, період, ланцюжок
залишків у будь-якому порядку рядків) зі станом `verified` / `mismatch` / `not-checked`, оголошеним і обчисленим значенням і
різницею — точні десяткові у масштабі валюти без округлення. IMP-02@poc п. 7, п. 11: виписка в кількох валютах дає
ланцюжок залишків окремо для кожної валюти (`balance-chain` з полем `currency`, розрив лише в серії своєї валюти;
вхідний залишок виписки — лише для її валюти); ланцюжок допускає пів мінімальної одиниці валюти лише на ланці, чия сума
має більше знаків, ніж валюта, а залишок округлено до знаків валюти. `bounds` — дати й залишки на кінцях для розриву історії;
`historyGap(previous, next)` → `continuous` / `gap` / `overlap` / `unknown` з діапазоном і різницею (попередню виписку
шукає import-sessions). `account` — докази чужого рахунку: IBAN або маска картки з прив'язки (`maskedMismatch`, лише
останні 4 символи) і валюта, якої рахунок не тримає. `signs` — підстава знака кожного рядка (`SIGN_BASES`, від сильнішої)
з упевненістю; слабкі (профіль, картка, більшість, ≤ 0,6) — група `unconfirmed`; `card` — «знак картки». `clarifications`
— неоднозначні суми з обома прочитаннями (`readingFits` відхиляє прочитання з більшою кількістю знаків, ніж у валюті) і
порядок дня й місяця. `flags` (`BatchFlag` з `severity`: `block` — лише `foreign-account`; решта `review`). Рішення й
відмови застосування — import-sessions (IMP-05 частина 2).

Борг кредитної картки (IMP-05@poc FR 6, Рішення власника (2026-11-20), п. 6; `readCardDebt`): для рахунку виду
`credit-card`, коли надруковані залишки (вхідний, кінцевий, залишки рядків) не від'ємні й один додатний, додатний залишок —
борг. Залишки, вхідний і кінцевий перевертаються (суми рядків ніколи) лише тоді, коли ланцюжок залишків підтверджує
перевернуте прочитання, а надрукований ланцюжок не сходиться (`checks.cardDebt` = `inverted`, залишки подій розбору вже
перевернуті); прочитання «перевернуто й суми рядків» — це надрукований ланцюжок з протилежним знаком, тож він його не
підтверджує (рішення ведучого, #643). Інакше нічого не перевертається, ланцюжок і підсумки знака не підтверджують, і партія має «знак картки»
(`cardDebt` = `unconfirmed`).

Що виписка каже про свій рахунок (IMP-08@poc п. 2, «Створити рахунок»; рядок 230; `detectAccount`): `checks.detected`
`{ bank?, bankInDirectory?, currency?, mask? }`. `mask` — єдина маскована картка в рядках до таблиці, інакше єдиний IBAN там, лише як «…» і 4
останні символи (`maskLast4`); дві різні — нічого; латинська «x» після іншої літери («Box 2024», «Fax 044…») — частина слова, не знак маски (і для `hasCardMask`, #711). `currency` — одна валюта рядків і підсумків файлу. `bank` — назва банку
довідника, який передає викликач (`StatementOptions.institutions`, accounts `bankDirectory`; межі `INSTITUTION_LIMITS`:
1000 банків, назва до 300 символів, псевдонім від 3): клітинка до таблиці, що є назвою, юридичною назвою чи частиною
назви з дужками («Універсал Банк (monobank)» → «Універсал Банк», «monobank») цілими словами після згортання регістру,
лапок, розділових знаків і пробілів — лише точний чи нормалізований збіг (Рішення ведучого (2026-11-26; власник не
схвалював; row 230)); два різні банки довідника — нічого. Немає банку довідника — назва, яку файл друкує
(`printedBank`; Рішення власника (2026-11-26, чат), рядок 230b): значення після мітки «Банк» / «Bank» / «Назва банку» /
«Bank name», інакше коротка клітинка зі словом «Bank» чи «Банк» («Revolut Bank UAB»); одна назва, інакше нічого.
`bankName` — одна перевірка назви для воркера і межі імпорту: NFKC, без керівних символів і знаків напрямку, до 100
символів, не більше 4 цифр (`PRINTED_BANK_LIMITS`). `bankInDirectory` — чи `bank` з довідника.

IMP-01@poc п. 4 (XLSX): `readDelimitedFile` приймає й книгу XLSX (за підписом ZIP): `application/xlsx.ts` читає перший аркуш —
спільні й вбудовані рядки, числа як надруковано (до 15 значущих цифр), дати й час за форматом клітинки (вбудовані коди й
користувацькі `numFmt`, система 1900 або 1904) — і віддає його як текст із роздільником `;`, далі те саме читання, що для
CSV. Формули не обчислюються. Частина спільних рядків (`xl/sharedStrings.xml`) має власну межу
`READ_LIMITS.sharedStringsBytes`: заявлений розмір перевіряється до розпакування, розпакування зупиняється на межі;
перевищення — `FileTooLargeError` (у воркері `FILE_TOO_LARGE`). XLS (BIFF) — наступна частина. IMP-01 п. 16: подія рядка має `bankStatus` (`processing` /
`failed`) зі стовпця «Статус» («В обробці», «Невдала» та їхні відповідники); без статусу поля немає (відповідь воркера
обмежена в символах); позначка нічого не блокує. `PARSE_PROFILE_SET_VERSION` — версія набору банківських читань рушія
(п. 9), як `PARSE_ENGINE_VERSION`.

## Вимоги

Зрізи PoC, що називають модуль: FLW-10@poc, IMP-01@poc, IMP-02@poc, IMP-05@poc, IMP-06@poc, IMP-09@poc, IMP-19@poc; BUD-21@poc (читання файлу історії, частина a). Функції додають PR цих зрізів.

BUD-01@poc (імпорт, AC1, AC9–AC11): ролі стовпців `mcc` (заголовок «MCC»; код з 1–4 цифр, подія `mcc` — рівно 4 цифри або null) і `bank-category` (заголовки «Категорія банку», «Bank category» і подібні; проста «Категорія» — не категорія банку, бо в файлі історії BUD-21 це власний стовпець користувача); рядок події `StatementEvent` має `mcc` і `bankCategory`. Стовпець «Код» лишається `ignore`.

## Публічний інтерфейс

`index.ts`:

- `fileParsersModule`.
- `StatementOptions.legacyCurrencies` (IMP-02@import FR 9, FR 10; прапор функції `import.legacy-currencies`, типово вимкнено): локальні назви валют («гривня», «Schweizer Franken») читаються, застарілий код (HRK з 2023-01-01, BGN з 2026-01-01) лишається як надруковано з позначкою `currency-withdrawn` і `currencyMark.candidates = [наступник]`, RUR читається як RUB; суми не конвертуються. Заголовок суми з кодом («Сума (RUR)») читається так само (#1257): RUR — RUB, HRK/BGN — за датою рядка; невідомий код лишається «невідома валюта». Код колонки валюти перечитується лише з прапором. Без прапора — поведінка PoC («невідома валюта»). Прапор у воркер розбору передає `import-sessions` (порт `ParsePorts.legacyCurrencies`).
- `isolatedStatementParser(options?)` → `StatementParser.parse(bytes, readOptions?, statement?, binding?)` → `StatementParse`: у свіжому воркері
  (`platform/process/isolated.ts`, 2 ГіБ, 10 хв — `PARSE_LIMITS`, як у file-storage) читання файлу (`reading`: кодування
  з альтернативами й причиною `bom` / `content` / `recipe`, роздільник, `unclosedQuote`, `replacementChars`, `format` з
  `fingerprint` «fp1:…»), `events` (`StatementEvents`: `events[]` — `StatementEvent` з `legs`, `fee`, `feeIncluded` (є лише з комісією: `true` — сума рядка містить комісію, як у monobank; `false` — сума без неї), `original`, `rate`,
  `valueDate`, `description`, `currencyMark`, `flags` (`EventFlag`); `currencies` — гаманці партії; `country`) і `analysis` (`StatementAnalysis`: `table`, `columns[].role`, `dates`, `numbers`, `sign` —
  кожне `Decision` з `chosen`, `alternatives`, `evidence`, `flags`; `currency`). Рядки й колонки аналізу — з 1. Відмова —
  `StatementParseError` (`FILE_TOO_LARGE`, `TABLE_LIMIT` з `ceiling`, `PARSE_MEMORY`, `PARSE_TIMEOUT`, `CORRUPTED`,
  `ACCOUNT_BINDING`). `statement.institutions` — довідник банків для `checks.detected.bank` (IMP-08 п. 2). `binding` — `SealedAccountBinding` `{ by, sealedValue, opener }` (`ACCOUNT_BINDINGS`: `iban`,
  `account-number`, `mask`; `opener` — household `SpaceKeys.fieldOpener` простору рецепта для `ACCOUNT_VALUE_FIELD`):
  ключ відкривача переноситься у воркер (у потоці API від'єднаний, а якщо воркер не стартував — витертий); значення, яке
  відкривач не відкриває (чужий простір чи поле, неправильний чи вже використаний ключ), — відмова `ACCOUNT_BINDING`,
  розбору без прив'язки не буває. Результат: `account` (`AccountMatch`) або null без прив'язки; `checks`
  (`StatementChecks`, IMP-05: `figures`, `controls`, `bounds`, `account`, `signs`, `clarifications`, `flags`, `cardDebt`).
- Не більше `PARSE_LIMITS.concurrent` (1: один воркер на процес, API і черга окремо; параметр `concurrent`) воркерів розбору одного парсера водночас, решта чекає черги
  (#624); `binding` може бути функцією, що повертає прив'язку: відкривач поля береться лише тоді, коли настала черга воркера.
  `PARSE_ENGINE_VERSION` — версія рушія, яку партія зберігає з кожним файлом (IMP-01 п. 9).
- `HistoryParser.parseHistory(bytes, options?, corrections?)` → `HistoryParse` (BUD-21@poc п. 4–6; той самий ізольований
  воркер, стелі й черга, що в `parse`; `isolatedStatementParser()` реалізує обидва): ролі виписки й ролі колонок
  користувача (`HISTORY_ROLES`: `category`, `subcategory`, `transfer-flag`, `tags`, `account`, `note` — остання лише за вибором людини) з причинами (`header-word`,
  `transfer-values`, `user-choice`) і альтернативами, формати дат, чисел і знака, рядки (`HistoryRow`), значення колонки
  переказу з лічильниками й підказкою, `missing` (`HISTORY_MISSING`: `date`, `amount`, `description`, `categories`).
  `HistoryReadOptions` — виправлення користувача (ролі колонок, порядок дати, десятковий роздільник, знак, `dateSource` —
  джерело дати, `amountColumn` — колонка суми). BUD-21 п. 27–29, 31: порожні позначки (`isEmptyMark`: без літер і цифр
  або «N/A», «NA», «н/д», «null», «none», «TBD») читаються як порожні клітинки; `dateSource` — усі джерела дати (колонка
  або день, місяць, рік) з рядками й прикладами, вибір рушія (більше рядків → менше колонок → лівіше) і обраний;
  `amountColumn` — кандидати на суму (більше рядків → назва суми → лівіше) з кодом валюти з назви; валюта з назви колонки
  суми — лише без колонки валюти й позначки в клітинці (`HistoryRow.currencyFromHeader`: зіставлений рахунок має перевагу);
  `operationTypes` — значення колонки виду операції з видом (`OPERATION_KINDS`), `signed`; без знака суми витрата
  читається від'ємною (`directedAmount`). Результат містить клітинки файлу: не логувати.
- Файл історії в майстрі виписок (BUD-21@poc п. 2, IMP-08@poc п. 17, рядок 243): `StatementChecks.userColumns` — колонки
  розбору користувача (`USER_ANALYSIS_ROLES`: `category`, `subcategory`, `transfer-flag`, `tags`) номерами й ролями, без
  значень, тим самим розпізнаванням, що й у файлі історії (поля немає — таких колонок немає); `looksLikeHistory(columns)` —
  чи питати майстру (категорія, підкатегорія чи позначка переказу). `StatementOptions.userColumns: "ignore"` —
  «імпортувати як виписку»: ці колонки мають роль «ігнорувати» і не читаються.
- `historyGap(previous, next)` → `HistoryGap`; `readingFits(value, currency)`; `CHECK_KINDS`, `SIGN_BASES`,
  `FLAG_SEVERITY`; типи `ControlCheck`, `StatementBounds`, `BatchFlag`, `Clarification`, `SignReview` та інші з `index.ts`.
  `ReadOptions` — файлові правила рецепта (рядки з 0); `StatementOptions` — рахунок (`currencies`, `multiCurrency`,
  `kind` з `ACCOUNT_KINDS` для ознак картки), символи валют рецепта, країна IBAN; `EVENT_LIMITS`. Результат містить клітинки файлу: не логувати й не аудитувати; `READ_LIMITS`, `TABLE_LIMITS`, `ANALYSIS_LIMITS`, `ROLES`,
  `DATE_ORDERS`.
- `OriginalReader.readOriginal(load, readOptions?, page)` → `OriginalPage` (IMP-08@poc FR 4, AC2, AC15; `isolatedStatementParser()`
  реалізує й його; той самий воркер, стелі й черга): сторінка оригіналу файлу як сітка текстових клітинок — рядки з тих самих
  `readDelimitedFile` (номери з 1, як у подіях), 50 рядків на сторінку, до 40 колонок, клітинка до 120 символів, керівні й
  напрямкові й інші символи формату (нульової ширини, м'який перенос) замінено пробілом, комбінівні знаки після цифри прибрано, а цифри, які обрізка клітинки залишає в кінці, відкинуто — щоб номер не обходив маску (`ORIGINAL_LIMITS`; `originalPage` лише у воркері). Байти файлу беруться завантажувачем (`load`) лише тоді, коли настала черга воркера. Читач оригіналу — окремий екземпляр `isolatedStatementParser()` у main.ts зі своїми 2 чергами воркерів (512 МіБ) поверх задач розбору. Результат містить клітинки файлу:
  не логувати й не аудитувати.
- `OriginalReader.readTable(load, { sheet?, from, rows })` → `TableWindow` (IMP-09@poc FR 2 (server window), EC1, EC2; той самий воркер, стелі й
  черга): вікно клітинок одного аркуша збереженої книги XLSX — до 500 рядків (`TABLE_WINDOW_LIMITS`: 200 за замовчуванням), до 64
  колонок, клітинка до 200 символів, керівні й напрямкові символи — пробіли; номери рядків з 1, як в аркуші; `sheets`, `sheet`,
  `totalRows`, `width`. Текстовий файл — відмова `NOT_A_SHEET`, невідомий аркуш — `UNKNOWN_SHEET`. XLS не читається. Містить клітинки
  файлу: не логувати й не аудитувати.
- `fingerprintOf(signature)`, `compareSignatures(expected, actual)` → `match` / `changed` (зі схожістю) / `unknown`,
  `signatureSimilarity`; тип `FormatSignature`.
- `checkPattern(source)` → `{ ok, groups }` або причина відмови (`PatternIssue`); `PATTERN_LIMITS`. Сам збіг — лише у
  воркері.
- `ENCODINGS`, `DELIMITERS`; типи `Encoding`, `Delimiter`, `Quote`.

Рецепт у розборі (IMP-06@poc FR 4–6, FR 10): `StatementOptions.rules` (`ParseRules`; рядки й колонки з 1) — перевизначення після
стадії рушія, лише де відрізняються (збіг з невпевненою здогадкою знімає позначки); `StatementParse.recipe` (`RecipeReport`):
`format` (`match` / `changed` / `unknown` за `expectedFingerprint`), `changed` (`RULE_GROUPS`), `warnings` (`RULE_WARNINGS` з шляхом
поля) і `notes` (рядки «пропущено рецептом» / «відфільтровано рецептом»). `StatementOptions.today` — дата сервера: двозначний рік у вікні
до «базовий рік + 2», подія з роком понад поточний + 2 — `year-implausible`, `dateConfidence` 0,5.

IMP-06@import FR 10, FR 11, FR 13: `StatementOptions.locale` (BCP 47) — підказка файлу. Календарі (`calendars.ts`): хіджра за таблицею Умм
аль-Кура (1343–1500) і табличним календарем поза нею, перський 1300–1419, буддійський рік 2400–2700, Мінго, японська ера, CJK, корейські й
в'єтнамські слова; подія має `calendar-hijri` (і `dateConfidence` 0,5) або `calendar-converted`; рік обох календарів без локалі (`fa` —
перський, `ar` — хіджра) не конвертується: `calendar-ambiguous`, `date-unreadable`. Нелатинські цифри й арабські роздільники читають лише
`dateCell` і `numberCell` (`latinDigits`); текстові клітинки не змінюються. `zeroDecimalSource` (`zero-decimal.ts`): для JPY, KRW, VND «1,234» —
тисячі; порядок: підказка (`fixedCurrency`, валюта рахунку) → заголовок → шапка → письмо → локаль; письмо й локаль не називають валюту.
`isTradeJournal` (`detect.ts`): журнал ордерів і таблиці угод — подія `not-cash-movement`, `confidence` 0,45. `analyzeTable` має 4-й
аргумент `AnalysisContext` (`locale`, `currencyHint`).

## Залежності

Шар: subject. Модулі: household — відкривач запечатаного поля у воркері (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Схема `file_parsers`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

Кілька рахунків у файлі, частина 1 (IMP-15@main-flows FR 1, FR 6, FR 8; рядок G2 плану ГФ): шар розпізнавання, чисте й без
побічних дій (`domain/multi-account.ts`). Чотири способи: колонка рахунку (за заголовком і значеннями; написання, що
різняться регістром і пробілами, — один рахунок; рядок без значення лишається в `unassigned`), блок із ідентифікатором у шапці
(IBAN, маска, «Рахунок: …»; два і більше блоки), широкий формат (колонка дати і дві та більше колонки сум, кожна — пропозиція
рахунку з валютою із заголовка й періодом; нічого не створює, підтвердження — наступна частина) і аркуші (`planSheets`: аркуші
років і місяців з однаковими колонками — одна таблиця, аркуш без операцій пропускається з причиною). Значення сум —
десятковий текст (`normalizeAmount`), без чисел з плаваючою комою. `application/workbook-accounts.ts` читає аркуші книги
(лише у воркері).

Кілька рахунків у файлі, частина 2 (IMP-15@main-flows FR 2, FR 3; IMP-06@main-flows FR 1): `readFileAccounts` (`domain/file-accounts.ts`)
перетворює розпізнавання на підсумок `StatementChecks.accounts` (`FileAccounts`: ключ `a0`…, ім'я — число IBAN чи картки маскується
(`accountDisplayName`), джерело, валюта, період, рядків) і мітку `StatementEvent.account` для кожного рядка; без другого рахунку
підсумку немає. Широкий формат лише перелічується, рядки не позначаються. Роль колонки `account` (рецепт, `ParseRules.columns`)
називає колонку рахунку; без неї шукає рушій. Публічне: `ACCOUNT_SOURCES`, `accountDisplayName`, типи `FileAccount`, `FileAccounts`.

Текстовий шар PDF (IMP-12@import FR 2, FR 7, FR 8, FR 12, FR 13; IMP-01@import FR 16): `isolatedPdfReader().readPdf(bytes)` →
`PdfText`: сторінки (`PdfPage`: розмір, вирок `text` / `scan` з причиною `empty` / `garbage`) зі словами (`PdfWord`: текст, рамка в пунктах
від лівого верхнього кута показаної сторінки, кут) у логічному порядку й попередження `active-content-ignored`,
`mixed-pages`, `visual-order-script`. Таблиць, колонок і грошей тут немає: це наступна частина, і до неї завантаження PDF закрите
(file-storage відповідає `UNSUPPORTED_FORMAT`), а `readPdf` ніхто не викликає. Бібліотека pdf.js (`pdfjs-dist`) — лише в
`adapters/pdf/read-pdf.ts`, лише у воркері `adapters/isolation/pdf-worker.ts`; скрипти, вкладення, дії й посилання файлу не
виконуються і не завантажуються. Стелі `PDF_LIMITS`: 25 МіБ (до воркера), 60 сторінок (до читання тексту), 180 с, 512 МіБ купи
і 768 МіБ разом із буферами поза купою, 200 000 об'єктів, 4 млн символів, 500 000 слів. Відмова — `PdfReadError` з кодом
(`FILE_TOO_LARGE`, `TOO_MANY_PAGES`, `TOO_COMPLEX`, `MEMORY`, `TIMEOUT`, `ENCRYPTED`, `CORRUPTED`), частини документа не буває:
менше оголошених сторінок, ніж є, обрізаний файл, пошкоджений потік чи команда малювання, відсутня частина сторінки й
недоступний шрифт — `CORRUPTED`. Мінус, який шрифт відображає в U+00AD, лишається мінусом; перенос між двома літерами
зникає; інший намальований символ форматування біля числа — `CORRUPTED`. `apps/api/patches/pdfjs-dist@….patch` змінює два місця
бібліотеки, де текст зникав мовчки: під час оновлення версії патч переносять, інакше тести падають. Результат містить
текст файлу: не журналювати.

## Тести

`domain/imp12-pdf-text.test.ts`, `adapters/isolation/imp12-pdf-worker.test.ts` (ворожі файли зібрано в коді:
`test/fixtures/file-parsers/pdf.ts`), `adapters/isolation/imp12-pdf-lost-signs.test.ts`, `imp12-review-2289.test.ts`,
`sec2289-pdf-lost-text.test.ts`, `sec2289-pdf-guards.test.ts`, `imp12-pdf-worker-only.test.ts` (pdf.js — лише у воркері).
`domain/imp06-safe-pattern.test.ts`, `domain/imp06-encoding.test.ts`, `domain/imp06-table.test.ts`,
`domain/imp06-format.test.ts`, `application/imp06-read-file.test.ts`, `domain/imp06-alternatives.test.ts`,
`adapters/isolation/imp06-parse-worker.test.ts`, `sec607-parse-worker-only.test.ts` (читання й збіг — лише у воркері),
`application/imp02-events.test.ts`, `adapters/isolation/imp02-parse-events.test.ts`, `domain/imp06-followups.test.ts`, `application/imp06-recipe-rules.test.ts`,
`domain/sec619-header-bound.test.ts`, `application/imp05-checks.test.ts`,
`adapters/isolation/imp05-parse-checks.test.ts`, `application/sec632-checks.test.ts`,
`adapters/isolation/sec624-parse-concurrency.test.ts`, `adapters/isolation/sec639-opener-wipe.test.ts`,
`application/bud21-history-parse.test.ts`, `adapters/isolation/bud21-history-worker.test.ts` (файл історії),
`application/bud21-history-sources.test.ts` (джерело дати, колонка суми, порожні позначки, вид операції),
`application/bud21-statement-history.test.ts` (файл історії в майстрі виписок),
`application/imp08-original-page.test.ts`, `adapters/isolation/imp08-original-worker.test.ts` (оригінал для панелі кроку перевірки).
`domain/imp15-multi-account.test.ts`, `application/imp15-workbook-accounts.test.ts` (IMP-15 частина 1: колонка, блок, широкий формат, аркуші).
`application/imp15-file-accounts.test.ts` (IMP-15 частина 2: мітка рядка, роль «рахунок», широкий формат, маска).
`application/imp15-sheets-per-account.test.ts` (IMP-15 FR 1, дефекти #1723, #1730: книга «аркуш на рахунок» читається вся; `application/workbook-delimited.ts` додає колонку «Рахунок» з назвою аркуша; таблиці з різними колонками з’єднуються за назвами заголовків, клітинка без колонки в аркуші порожня).

- IMP-09@main-flows FR 2: рецепт приймає ролі `category`, `subcategory`, `transfer-flag`, `note`, `tags` (`RECIPE_USER_ROLES`); `applyRules` ігнорує такі колонки для цифр і дає `RuleStatement.userCells`, `parseStatement` читає їх у `StatementEvent` як надруковано (також для файлу «як виписка»). Тест: `application/imp09-main-flows-roles.test.ts`.
