# Джерела таблиць правил

Звідки взято й із чим звірено таблиці, які читає рушій (ENG-12 FR 6). Таблиці в `tables.ts` називають джерело його
ключем із цього переліку. Сервер цих адрес не відкриває, тому їх немає в коді.

- `six_list_one`: <https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml>
- `nfr06`: <docs/requirements/nfr/NFR-06.md>
- `unicode_digits`: <https://www.unicode.org/Public/17.0.0/ucd/extracted/DerivedNumericType.txt>
- `icu_islamic`: <https://github.com/unicode-org/icu/blob/release-78.3/icu4c/source/i18n/islamcal.cpp>
- `icu_persian`: <https://github.com/unicode-org/icu/blob/release-78.3/icu4c/source/i18n/persncal.cpp>
- `cldr_calendars`: <https://github.com/unicode-org/cldr/blob/release-48/common/supplemental/supplementalData.xml>

## Що звірено

- Валюти: усі мінорні одиниці фіатних валют дорівнюють переліку SIX від 2026-09-17. Для металів перелік дає «N.A.», наші
  4 знаки — власне правило. Чого немає з переліку й що залишено понад нього, з причинами, — у `tables.ts`.
- Криптоактиви: NFR-06 задає лише межу «до 18 знаків». Знаки кожного активу зі сторонньою сторінкою не звірено.
- Цифри: з 77 десятків десяткових цифр у файлі Unicode 17.0.0 рушій читає 19 письмен (латинські 0–9 — понад них).
- Хіджра: кожен день 1343–1500 років дорівнює `islamic-umalqura` з ICU 78.3; джалалі: кожен день 1300–1419 років —
  `persian` з ICU 78.3.
- Ери: початки японських ер і зсуви буддійського та міньґо літочислень відповідають `calendarData` з CLDR 48.

## Межа перевірки різниці

Тест читає вміст через публічні функції читачів. Японські ери він питає за латинськими літерами A–Z та відомими
назвами: нову еру з новою назвою ієрогліфами треба додати до переліку в `contents.test-helper.ts`.
