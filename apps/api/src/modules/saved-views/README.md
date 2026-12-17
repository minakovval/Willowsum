# Модуль saved-views

**Створено:** 2026-12-04 · **Оновлено:** 2026-12-04

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Збережені вигляди списків (фільтри, сортування, колонки з ширинами і режим «Картки / Таблиця» під назвою; «типовий»,
перейменування, видалення) і власні колонки списку користувача з їх ширинами. Обидва належать одному користувачеві в
просторі: інший користувач того самого простору їх не бачить і не змінює, інший простір — тим паче.

Стан вигляду — непрозорий для сервера JSON, перевірений лише за формою (ключі, значення фільтрів — рядки, прапорці,
списки рядків або діапазон; суми — рядками, не числами). Що означає фільтр і чи існує ще атрибут, вирішує клієнт списку
(граничний випадок 2 DAT-01: видалений атрибут — клієнт показує вигляд без нього).

## Вимоги

DAT-01@accounts (хвиля 5, рядок 8 — серверна частина): п. 7 (збережений вигляд з назвою, зокрема режим показу; меню,
«типовий», перейменування, видалення), п. 9 (колонки і ширина — користувача, не простору). Технічна межа — 50 виглядів
на користувача і список (NFR-15 п. 17, `TECHNICAL_LIMITS.savedViewsPerList`). Далі: UI меню «Збережені вигляди» і
«Незбережені зміни», п. 11 (налаштування колонок у списку) і AC1 у цілому — UI-рядок хвилі.

## Публічний інтерфейс

`index.ts`:

- `savedViewsModule` — маршрути (прапорець випуску і ключ функції `data.saved_views`, вимкнений; простір і користувач —
  лише сесії; читання — `household.data.read`, зміни — `household.data.write`, тож переглядач і учасник з областю лише
  читають свій порожній список; вигляд іншого користувача чи іншого простору — 404, як неіснуючий):
  - `GET /v1/saved-views?list=` (`listSavedViews`) — `views`: вигляди користувача для списку, від найстаріших: `id`,
    `list`, `name`, `state` (`filters`, `sort` або null, `columns` — `key`, `width` 40–1200 px або null, `mode` —
    `cards` / `table`), `isDefault`, `version`, `createdAt`, `updatedAt`.
  - `POST /v1/saved-views` (`createSavedView`, Idempotency-Key у межах акаунта) — `list`, `name` (1–60 символів після
    обрізання), `state`, `isDefault?`; 201. Та сама назва (без огляду на регістр) у списку — 409
    `SAVED_VIEW_NAME_TAKEN`; 51-й вигляд — 422 `LIMIT_REACHED`. «Типовий» знімає ознаку з іншого вигляду списку.
  - `PATCH /v1/saved-views/{viewId}` (`updateSavedView`) — `version` і будь-що з `name`, `state`, `isDefault`; застаріла
    версія — 409 `VERSION_CONFLICT` з `currentVersion`.
  - `DELETE /v1/saved-views/{viewId}` (`deleteSavedView`) — `{ deleted: true }`.
  - `GET /v1/list-columns/{list}` (`getListColumns`) — `columns` (null, поки користувач не обрав) і `version` (0 до
    першого збереження).
  - `PUT /v1/list-columns/{list}` (`saveListColumns`) — `columns`, `version`; застаріла — 409 `VERSION_CONFLICT`.
- `createSavedViewsServices({ audit, newId })`, тип `SavedViewsServices` — те, що процес API передає маршрутам.
- `createSavedViewsErasure(db)`, тип `SavedViewsErasure` — видалення всіх виглядів, колонок і збережених відповідей
  простору (NFR-12; викликає `data-erasure`).
- `LIST_KEYS` (transactions, accounts, assets, liabilities, documents, contacts, policies), `VIEW_MODES`, типи
  `ListKey`, `ViewMode`, `ViewState`, `Column`.

Кожна зміна пише запис у журнал аудиту простору (`saved-views.view`, `saved-views.list-columns`): хто, поля до і після
(при зміні — лише змінені; значення довші за 1000 символів обрізано «…»).

## Залежності

Шар: platform. Модулі: audit (`apps/api/module-rules.json`) — лише тип журналу; запис іде через сервіси процесу API.

## Події

| Публікує | Версія | Коли |
| --- | --- | --- |
| — | | |

| Споживає | Версія | Навіщо |
| --- | --- | --- |
| — | | |

## Власні таблиці

Схема `saved_views`, кожна таблиця під політикою рядків простору (`household_id`):

- `views` — вигляд користувача (`account_id`) для списку (`list_key`): `name`, `name_key` (нижній регістр, унікальний
  на користувача і список), `state` (jsonb, ≤ 64 KiB), `is_default` (не більше одного на користувача і список),
  `version`.
- `list_columns` — колонки користувача для списку (один рядок на простір, акаунт і список), `columns` (jsonb),
  `version`.
- `idempotency_keys` — збережені відповіді `POST /v1/saved-views`.

Міграції — `adapters/db/migrations/0001_saved_views.sql`, `0002_idempotency_keys.sql`.

## Рішення

[2026-12-04 — збережені вигляди, сервер](../../../../../docs/decisions/log/2026-12-04-dat01-saved-views-server.md).
