# ARC-06@beta · Ключі, секрети, файли
> Згенеровано з [ARC-06.md](ARC-06.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** beta · **Пріоритет:** M

**Зв'язки**
- Розширює: ARC-06@family
- Залежить від: ARC-05@poc
- Дизайн: —
- Спільні правила: П-24, NFR-01
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/src/platform/adapters/kms/kms.test.ts, apps/api/src/platform/adapters/kms/sec141-deployed.test.ts, apps/api/src/modules/household/space-keys.it.test.ts, apps/api/src/modules/household/sec141-space-keys.it.test.ts, tools/infra-check/test/start.test.mjs, apps/api/src/modules/file-storage/adapters/inspection/inspect.test.ts, apps/api/src/modules/file-storage/adapters/isolation/run.test.ts, apps/api/src/modules/file-storage/application/upload-budget.test.ts, apps/api/src/modules/file-storage/file-storage.it.test.ts, apps/api/src/modules/file-storage/file-storage.s3.test.ts, apps/api/src/platform/http/upload.test.ts, apps/api/test/imp01-import-batches.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec619-parse-result-bound.test.ts, apps/api/src/platform/process/sec619-isolated-message.test.ts, apps/api/src/modules/household/arc06-field-opener.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec630-opener-paths.test.ts, apps/api/test/sec639-parse-step.it.test.ts, apps/api/src/modules/file-parsers/adapters/isolation/sec639-opener-wipe.test.ts, apps/api/src/modules/file-storage/adapters/isolation/inspect-concurrency.test.ts, apps/api/src/modules/file-storage/adapters/isolation/sec917-inspect-turns.test.ts, apps/api/src/platform/adapters/kms/oci-vault.test.ts, apps/api/src/platform/config/config-vault.test.ts, apps/api/src/modules/household/arc06-vault-rotation.it.test.ts, tools/infra-check/test/start-security.test.mjs, apps/api/src/modules/file-parsers/adapters/isolation/arc06-parse-budget.test.ts, apps/api/src/modules/import-sessions/application/arc06-parse-budget.test.ts, apps/api/src/modules/import-sessions/application/eng06-debited-by-rate.test.ts, apps/api/src/modules/import-sessions/application/eng08-engine-apply.test.ts, apps/api/src/modules/import-sessions/application/eng09-account-memory.test.ts, apps/api/src/modules/file-parsers/domain/engine/search/long-text.test.ts, apps/api/src/modules/import-sessions/application/eng09-account-memory-growth.test.ts

1. Конвертне шифрування: кожен простір має власний ключ даних (AES-256-GCM), обгорнутий головним ключем. Доступ до головного ключа — лише через адаптер KMS, що викликає керований KMS. Хостинг і резервні копії працюють за профілем «Старт», а головний ключ живе в керованому KMS хмари хостингу (OCI Vault в Oracle Cloud Infrastructure): значення ключа не залишає KMS, копій поза KMS немає.
2. Поля з особливо чутливими даними (IBAN, номери полісів) шифруються окремо ключем простору. Токен провайдера зберігається в БД, зашифрований окремим ключем підключення (AES-256-GCM), обгорнутим ключем простору; головний ключ — лише через порт KMS. Токен лише записується: API його не повертає, у формі видно тільки останні 4 символи. Заміна токена і відключення одразу знищують ключ підключення (крипто-видалення, включно з копіями). Для monobank діалог відключення пояснює, як відкликати токен у кабінеті monobank.
3. Секрети не зберігаються в репозиторії, образах, логах і документації. Ротація головного ключа — щонайменше раз на рік, без простою (переобгортання ключів просторів у фоні). Перша ротація головного ключа в production — лише після репетиції з хмарним KMS на тимчасовому середовищі форми production.
4. Файли користувачів зберігаються в S3-сумісному сховищі зашифрованими ключем простору; доступ — лише через підписані посилання із коротким строком. Перед доступністю файл перевіряє антивірус.
5. Видалення простору знищує його ключ; дані зникають із резервних копій із їхньою ротацією (≤ 35 днів).
6. Кожен обгорнутий ключ простору і ключ підключення зберігається з ідентифікатором алгоритму поруч із версією ключа; адаптер KMS приймає й повертає ключі разом з ідентифікатором, щоб алгоритм шифрування можна було замінити перешифруванням без зміни схеми (рішення власника 2026-12-06, «а», пункт 3: [журнал](../../decisions/log/2026-12-06-supply-chain-pq.md)).

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Секрети в історії git і образах | 0 | Сканер секретів на кожному PR і щотижня по всій історії |
| Файл, доступний без підписаного посилання | 0 | Тест на тимчасовому середовищі форми production і перевірка після кожного розгортання: анонімний запит до бакета production (список і об'єкт) отримує відмову |
| Ротація головного ключа | Без простою, раз на рік | Репетиція на тимчасовому середовищі форми production |
