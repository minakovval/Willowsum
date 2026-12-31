# tools/places — база всіх магазинів і місць світу

**Створено:** 2026-12-31

BUD-14: по одному файлу на країну з хешами назв, клітинками 0,1° і категоріями. Застосунок читає її під час імпорту
(`categorization/adapters/places.ts`) і шукає лише там, де покупку ймовірно зроблено (`domain/purchase-place.ts`).

```bash
node tools/places/index.mjs build --duckdb <duckdb> --work <тека> --out <тека>   # увесь світ
node tools/places/index.mjs build --duckdb <duckdb> --work <тека> --out <тека> --countries UA,MC
node tools/places/index.mjs check <тека>                # контрольні суми, порядок, кількості
node tools/places/index.mjs find <тека> UA "Сільпо"     # записи однієї назви (двійковий пошук з диска)
node --test 'tools/places/**/*.test.mjs'
```

Ключі `build`: `--memory 5GB` і `--threads 16` (DuckDB), `--workers 4` (процеси Node), `--label` (типово — випуск
Overture), `--skip-extract` (сирі рядки вже в `<work>/raw`).

- Потрібні Node ≥ 22.18 (імпорт `.ts`) і **DuckDB CLI 1.5.6**, не залежність робочого простору. SHA-256 архіву
  `duckdb_cli-linux-amd64.zip`: `6e89deac1ebbc36eed0291caf8b567b030c7b86ac35998f71854e22b3c5d5e2f` (два окремі завантаження дали
  той самий хеш). Розширення `httpfs` DuckDB ставить сам: підписане, але не закріплене.
- DuckDB лише копіює сирі рядки (назва, тип, широта, довгота), поділені за країною. Назву згортає тільки `shopKey`
  API; керувальні символи замінюються пробілом, бо `shopKey` читає їх так само.
- Не беруться записи Overture з `confidence < 0.5` і заклади Foursquare з `date_closed` (закриті). Тип Overture —
  `basic_category`, а для пекарень та інших із `FINE_TYPES` (`lib/sources.mjs`) — точніший `taxonomy.primary`.
- Пропускаються: назви, довші за 300 символів, назви без літер і цифр після згортання, точки без координат. Рядок без
  країни або з не дволітерним кодом — у `ZZ`.
- Типи → категорії: [`lib/categories.json`](lib/categories.json). Ключі — ті самі, що в `CATEGORY_OF_TYPE` довідника
  відомих крамниць; `other` — місце, покупки якого не названо (воно однаково робить назву неоднозначною). `A > B > *`
  — піддерево Foursquare. Нові типи джерела стають `other`; збірка друкує найчастіші невідомі.
- `build` лише будує файли на диску; назовні їх віддає тільки `publish`.

## Міста

```bash
node tools/places/cities.mjs <cities15000.txt> <дата дампа YYYY-MM-DD>
```

Пише `apps/api/src/modules/categorization/adapters/cities.json`: по рядку на країну, місто — згорнуті `shopKey` назви,
клітинка 0,1° і населення в тисячах. Дані — **GeoNames** `cities15000` (https://download.geonames.org/export/dump/),
дамп від 2026-12-31, ліцензія CC BY 4.0, атрибуція «GeoNames»; зміни: відібрані поля й назви, згорнуті, населення
заокруглене, райони міст (PPLX, PPLH, PPLQ, PPLW) прибрані. Альтернативні назви (латиницею й кирилицею, від 4 літер, без
кодів аеропортів) — для міст від 100 тис. і для всіх українських.

## Випуск і завантаження

`release.json` закріплює репозиторій, `label` і SHA-256 `index.json` випуску.

```bash
node tools/places/index.mjs publish <тека>             # власник чи ведучий; потрібен увійдений `gh`
node tools/places/index.mjs download --dir <тека>      # відкритий реліз, без облікових даних
```

- `publish` перевіряє теку й збіг із `release.json`, створює чернетку релізу `places-<label>` з файлами країн,
  `index.json`, NOTICE і Apache-2.0, звіряє розмір і digest кожного та лише тоді публікує (не «latest»). Повторний
  запуск продовжує чернетку; опублікований label не чіпає. Новий випуск — спершу новий `release.json`.
- `download` перевіряє `index.json` за закріпленим SHA-256, пише кожен файл у `.part` з межею розміру, звіряє SHA-256 і
  перейменовує; перевірені пропускає. Порядок: UA, ЄС і ЄЕП з Британією, CH, інші країни з євро, решта. Після трьох
  невдач поспіль зупиняється. Увесь світ — близько 1,9 ГБ; перед завантаженням потрібне вільне місце під відсутні файли
  і ще 2 ГБ, інакше нічого не завантажується.
- `pnpm local:dev` запускає `download` у фоні в `infra/local/.state/places` і дає ролям `WS_PLACES_DIR`;
  `WS_PLACES_DOWNLOAD=off` вимикає. У контейнері хмарного агента (`CLAUDE_CODE_REMOTE=true`) завантаження немає, доки
  не задано `WS_PLACES_DOWNLOAD=on`.

## Міста

```bash
node tools/places/cities.mjs <cities15000.txt> <дата дампа YYYY-MM-DD>
```

Пише `apps/api/src/modules/categorization/adapters/cities.json`: по рядку на країну, місто — згорнуті `shopKey` назви,
клітинка 0,1° і населення в тисячах. Дані — **GeoNames** `cities15000` (https://download.geonames.org/export/dump/),
дамп від 2026-12-31, ліцензія CC BY 4.0, атрибуція «GeoNames»; зміни: відібрані поля й назви, згорнуті, населення
заокруглене, райони міст (PPLX, PPLH, PPLQ, PPLW) прибрані. Альтернативні назви (латиницею й кирилицею, від 4 літер, без
кодів аеропортів і без слова «soon», якого не пускає перевірка DAT-05 AC6) — для міст від 100 тис. і для всіх
українських.

## Формат

`index.json`: `format`, `label`, джерела з версіями й ліцензіями, `categories` (код = номер у списку) і по країнах —
`file`, `rows`, `bytes`, `sha256`.

`<CC>.places`, усі числа big endian:

| Частина | Байти |
| --- | --- |
| Заголовок (26) | `WSPL` (4), версія формату uint16, `label` ASCII з нулями (16), кількість записів uint32 |
| Запис (13) | перші 8 байтів SHA-256 згорнутої назви, клітинка uint32 (`ряд * 3600 + стовпець`), категорія uint8 |

Записи впорядковані за байтами, тобто за (хеш, клітинка, категорія), без повторів. Різні категорії тих самих (хеш,
клітинка) лишаються окремими записами: читач бачить неоднозначність.

## Ліцензії

[`docs/legal/third-party-licences.md`](../../docs/legal/third-party-licences.md); разом із файлами бази поширюється
[`places-base-NOTICE.txt`](../../docs/legal/places-base-NOTICE.txt).
