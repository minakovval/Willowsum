# ARC-06@PoC · Ключі, секрети, файли
> Згенеровано з [ARC-06.md](ARC-06.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** PoC · **Пріоритет:** M

**Зв'язки**
- Розширює: —
- Залежить від: ARC-05@PoC
- Дизайн: —
- Спільні правила: П-24, NFR-01
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/src/platform/adapters/kms/kms.test.ts, apps/api/src/platform/adapters/kms/sec141-deployed.test.ts, apps/api/src/modules/household/space-keys.it.test.ts, apps/api/src/modules/household/sec141-space-keys.it.test.ts, tools/infra-check/test/start.test.mjs, apps/api/src/modules/file-storage/adapters/inspection/inspect.test.ts, apps/api/src/modules/file-storage/adapters/isolation/run.test.ts, apps/api/src/modules/file-storage/application/upload-budget.test.ts, apps/api/src/modules/file-storage/file-storage.it.test.ts, apps/api/src/modules/file-storage/file-storage.s3.test.ts, apps/api/src/platform/http/upload.test.ts, apps/api/test/imp01-import-batches.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec619-parse-result-bound.test.ts, apps/api/src/platform/process/sec619-isolated-message.test.ts, apps/api/src/modules/household/arc06-field-opener.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec630-opener-paths.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec639-opener-wipe.test.ts, apps/api/src/modules/file-storage/adapters/isolation/inspect-concurrency.test.ts, apps/api/src/modules/file-storage/adapters/isolation/sec917-inspect-turns.test.ts

1. Конвертне шифрування: кожен простір має власний ключ даних (AES-256-GCM), обгорнутий головним ключем. Доступ до головного ключа — лише через порт KMS (адаптер `key-management`). PoC і PoC v2 розгортаються лише локально (рішення власника 2026-11-16): головний ключ дає локальний адаптер KMS, а справжній адаптер керованого KMS хмари хостингу (OCI Vault) — з MVP.
2. Поля з особливо чутливими даними (IBAN, номери полісів) шифруються окремо ключем простору; головний ключ — лише через порт KMS. Автоматичних підключень банків у цьому релізі немає, тож токенів банківських провайдерів і ключів підключень продукт не зберігає.
3. Секрети не зберігаються в репозиторії, образах, логах і документації. Ротація головного ключа — щонайменше раз на рік, без простою (переобгортання ключів просторів у фоні). Перша ротація головного ключа в production — лише після репетиції з хмарним KMS (з MVP).
4. Файли користувачів зберігаються в S3-сумісному сховищі зашифрованими ключем простору; доступ — лише через підписані посилання із коротким строком, і файл віддається лише як завантаження: з типом, визначеним за вмістом, заголовками `Content-Disposition: attachment` і `X-Content-Type-Options: nosniff`, ніколи не вбудовано в сторінку. Антивірусної перевірки в цьому релізі немає, тому сервер приймає лише файли, тип яких за вмістом — CSV (зокрема TSV — CSV з табуляцією як роздільником), XLSX або XLS; файл іншого типу, зокрема з дозволеним розширенням, але іншим вмістом, відхиляється до збереження і не потрапляє у сховище. XLSX — ZIP-пакет, у якому `[Content_Types].xml` задає основну частину типу `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml` і немає `vbaProject.bin`; книги з макросами (XLSM, XLTM, XLAM), зокрема з розширенням .xlsx, відхиляються. XLS — книга Excel 97–2003 без потоку VBA чи макросів; XLS у форматі Excel 5/95 і старших і зашифровані книги відхиляються. ZIP-пакет перевіряється під час потокового розпакування як частина перевірки типу: сумарний розмір після розпакування — до 200 МБ, стиснення кожного елемента — до 100:1, елементів — до 1 000; перевищення будь-якої межі відхиляє файл. Межі розміру — файл до 25 МБ, запит до 150 МБ — діють для будь-якого шляху завантаження і перевіряються на потоці запиту до буферизації і перевірки типу. Розбір будь-якого завантаженого файлу (CSV, XLSX, XLS) виконується в окремому процесі чи воркері з обмеженням пам'яті (до 512 МБ) і часу (до 60 с), тож збій чи перевищення межі під час розбору не зупиняє API.
5. Видалення простору знищує його ключ; дані зникають із резервних копій із їхньою ротацією (≤ 35 днів).

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Секрети в історії git і образах | 0 | Сканер секретів на кожному PR і щотижня по всій історії |
| Файл, доступний без підписаного посилання | 0 | Інтеграційний тест у CI на локальному S3-сумісному сховищі: анонімний запит (список і об'єкт) отримує відмову |
| Файл недозволеного типу у сховищі | 0 | Інтеграційний тест у CI на локальному S3-сумісному сховищі: файли з вмістом ZIP, DOCX, PDF, HTML і виконуваного файлу, XLSM з розширенням .xlsx, XLS із потоком VBA, XLS у форматі Excel 5/95, зашифрована книга, ZIP-пакет понад 200 МБ після розпакування, зі стисненням елемента понад 100:1 або понад 1 000 елементів, і запит понад 150 МБ, зокрема з розширенням .csv, .xlsx або .xls, відхиляються, і у сховищі та базі не з'являється жодного об'єкта; файли CSV, TSV, XLSX і XLS без макросів приймаються |
| Віддача файлу | Лише як завантаження | Інтеграційний тест: відповідь на підписане посилання має тип за вмістом, `Content-Disposition: attachment` і `X-Content-Type-Options: nosniff` |
| Розбір в окремому процесі | Збій розбору не зупиняє API | Тест: розбір, що перевищує межу пам'яті або 60 с, завершує лише процес розбору, файл відхиляється, а API відповідає на інші запити |
| Ротація головного ключа | Без простою, раз на рік | Тест переобгортання ключів просторів із тестовим адаптером KMS у CI |
