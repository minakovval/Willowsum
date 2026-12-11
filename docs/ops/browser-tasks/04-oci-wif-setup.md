# Завдання для локальної сесії Claude з браузером: Oracle Cloud для розгортання з GitHub Actions (обмін токенів)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

**Рішення власника (2026-12-10):** схвалено — Q-066 = а′: обмін токенів між GitHub і доменом ідентичності OCI плюс рівно два вузькі секрети в середовищі GitHub `production` із схваленням власника (`client_secret` застосунку обміну і customer secret key лише до відра стану); compartment — новий `willowsum-production` під коренем; Q-064 = в: ручний сервер `willowsum` лишається ручним, IaC знає його за OCID.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора та сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся і проси власника лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Орендатор OCI: регіон `eu-madrid-3`, кореневий compartment, Pay As You Go, домен ідентичності Default. Інструкція створення: [`infra/start/owner-setup.md`](../../../infra/start/owner-setup.md).
- Ручний сервер `willowsum` (A1) у кореневому compartment: **не чіпати**, він лишається ручним (Q-064 = в).
- Відра стану `willowsum-tofu-state` **ще немає**: його створює крок 6. Раніше в `infra/start/README.md` («Bootstrap» п. 2) воно описане як таке, що створюється власником; ключа до нього також ще немає.
- Перевірка 03 ([browser-task-03](03-oci-github-token-exchange.md)) показала (дані її звіту): обмін токенів безкоштовний у домені типу Free; потрібен конфіденційний застосунок OAuth (`client_id` і `client_secret`); довіру (Identity Propagation Trust) можна створити лише через REST API (`POST <домен>/admin/v1/IdentityPropagationTrusts`) або ресурс провайдера `identity_domains_identity_propagation_trust`; на одного емітента — одна довіра; правило підміни за `sub` (API знає `eq` і `co`; тут — **лише `eq`**) відображає токен на службового користувача з `allowImpersonation`; токен-кінцева точка `POST <домен>/oauth2/v1/token`, `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, `requested_token_type=urn:oci:token-type:oci-upst`; UPST живе близько 60 хв; провайдер `oci` ≥ 8.22.0 вміє `auth = "WorkloadIdentityFederation"`. Стан OpenTofu використовує бекенд `s3` (бекенда `oci` немає), тому потрібен customer secret key.
- **Не підтверджено** (перевір і внеси у звіт): (а) чи можна в правилі довіри додатково обмежити `repository` і `job_workflow_ref`; (б) чи підтримує `eu-madrid-3` усе це; (в) чи рахується конфіденційний застосунок до ліміту «2 застосунки сторонніх розробників» домену Free.
- Джерело токенів: емітент `https://token.actions.githubusercontent.com`, репозиторій `minakovval/Willowsum`, середовище GitHub `production`. Значення `sub` (незмінний формат GitHub OIDC з числовими ID власника й репозиторію, які переживають перейменування): `repo:minakovval@228886988/Willowsum@1442070009:environment:production`. Не покладайся на поле `sub_claim_prefix` відповіді `gh api repos/minakovval/Willowsum/actions/oidc/customization/sub`: репозиторний ендпоінт може його не повертати (там `use_default` і `include_claim_keys`). Значення вище — еталон; звір його з наявним правилом довіри або з полем `sub` справжнього токена, коли C2 його отримає.
- Вимога [CICD-12](../../requirements/cicd/CICD-12.md); картка [`release-cloud.md`](../../plans/release-cloud.md), рядок C2; скіл `deploy`; перелік інтеграцій [`docs/ops/integrations.md`](../integrations.md).

## Мета

Наприкінці існують: compartment `willowsum-production`; службовий користувач і група для CI; конфіденційний застосунок обміну; довіра до GitHub; політики найменших прав; приватне версіоноване відро `willowsum-tofu-state`; окремий користувач і група з доступом лише до цього відра. У середовищі GitHub `production` лежать **рівно два секрети** (`client_secret` застосунку обміну і секретна частина customer secret key); власнику повернуто звіт з OCID-ами (не секретами) і відповідями на три непідтверджені питання.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів чи секретів у чаті, звіті, файлах, GitHub-коментарях чи будь-де ще. Ти **не бачиш** `client_secret` і customer secret key: не натискай «Show secret», не роби знімків екрана і не читай текст сторінки, поки секрет відкритий, і не працюй з буфером обміну. Їх копіює і вставляє у поле секрету GitHub лише власник (кроки 3 і 6, «ЗУПИНКА»). OCID-и — не секрети, їх у звіт можна.
- Без платежів, без зміни тарифу і типу/ліцензії домену; лише безкоштовні можливості. Якщо щось вимагає оплати — ЗУПИНКА.
- Юридичні умови приймає власник, не ти — ЗУПИНКА.
- Не купуй домен.
- Не змінюй і не видаляй нічого іншого: ручний сервер `willowsum`, його мережу, наявні політики, користувачів, інші секрети GitHub.
- Секретів у GitHub має бути **рівно два** (кроки 3 і 6). Не додавай інших.
- Не давай жодному принципалу більше прав, ніж записано в кроці 5. Не додавай пароль консолі й API-ключі службовим користувачам.
- Якщо інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід і середовище GitHub

1. Відкрий консоль OCI (https://cloud.oracle.com). Не увійшов, просить MFA — **ЗУПИНКА**: хай власник увійде сам. Переконайся, що регіон `eu-madrid-3`.
2. Відкрий https://github.com/minakovval/Willowsum/settings/environments. Якщо середовища `production` немає, створи його: **Required reviewers** — `minakovval`, **Deployment branches** — лише `main`. Якщо є, лише перевір ці два налаштування і не змінюй секрети. Не входиш у GitHub — **ЗУПИНКА**.
3. Перевірка: середовище `production` вимагає схвалення власника.
4. Скасування: нічого не створено, окрім середовища; його можна видалити там же (Delete environment), якщо воно було створене тобою.

### Крок 1. Compartment `willowsum-production`

1. Identity & Security → Compartments → Create Compartment. Name: `willowsum-production`. Description: `Willowsum production (CICD-07)`. Parent: кореневий (tenancy). Create.
2. Перевірка: compartment у стані Active; запиши його OCID для звіту.
3. Скасування: на сторінці compartment → Delete (можливо лише порожній; видалення йде до 30 днів). Не видаляй, якщо в ньому вже є ресурси.

### Крок 2. Службовий користувач і група для CI

1. Identity & Security → Domains → Default → Users → Create user. Username: `willowsum-ci-svc`. Без email-розсилки «активувати»: зніми прапорець «Use the email address as the username» і не задавай пароль. Прізвище/ім'я: `Willowsum`, `CI`. Create. Консоль не ставить атрибут service user, тому одразу задай його в розширенні IDCS User (`urn:ietf:params:scim:schemas:oracle:idcs:extension:user:User`): `serviceUser = true` — `PATCH <DOMAIN_URL>/admin/v1/Users/<USER_ID>` у Cloud Shell (SCIM PatchOp, `op: replace`, `path` — атрибут `serviceUser` розширення, `value: true`) і перевір відповіддю `GET`. Атрибут **незмінний після створення**: позначити вже наявного користувача не вдається, тому створюй користувача `willowsum-ci-svc` саме цим кроком (якщо `PATCH` одразу після створення його відхиляє, задай `serviceUser` у тілі `POST <DOMAIN_URL>/admin/v1/Users` при створенні). Без цього обмін токена повертає 401 «User requesting is not a service user».
2. Відкрий користувача → відкрий **User capabilities** (в Edit user capabilities): вимкни всі, зокрема «Local password», «API keys», «Auth tokens», «SMTP credentials», «Customer secret keys», «OAuth 2.0 client credentials», «Database passwords». Користувач існує лише як ціль підміни.
3. Domains → Default → User management → Groups → Create group. Name: `willowsum-ci`. Description: `CI apply/plan for willowsum-production`. Додай користувача `willowsum-ci-svc` до групи.
4. Перевірка: користувач без пароля й без ключів, `serviceUser = true`; у групі рівно один користувач. Якщо в домені лишився старий користувач `willowsum-ci` (звичайний, не службовий), його не використовуй: деактивуй і прибери з групи. Запиши ідентифікатор користувача (`id` у домені) і OCID — вони потрібні в кроці 4.
5. Скасування: видалити групу і користувача на їхніх сторінках (Delete).

### Крок 3. Конфіденційний застосунок обміну

1. **Перед створенням перевір ліміт:** Domains → Default → Integrated applications. Порахуй застосунки, що не належать Oracle. Домен Free дозволяє лише 2 застосунки сторонніх розробників; якщо вже 2 — **ЗУПИНКА** і запиши факт у звіт (це відповідь на питання (в): створення не вийшло).
2. Integrated applications → Add application → **Confidential Application** → Launch workflow. Name: `willowsum-github-exchange`. Description: `GitHub Actions token exchange for willowsum-production`. Без UI/Application URL.
3. Configure OAuth: **Configure this application as a client now**. Allowed grant types: лише **Client credentials** (зніми все інше, зокрема Authorization code, Refresh token, JWT assertion, Resource owner). Не вмикай «Add app roles». Skip «Resource server configuration». Skip «Web tier policy». Finish → **Activate**.
4. Відкрий застосунок → General Information: `Client ID` — це не секрет. Додай у GitHub → `production` → «Environment variables» (не секрет): `OCI_EXCHANGE_CLIENT_ID` = Client ID.
5. **ЗУПИНКА — секрет вставляє власник.** Відкрий у сусідній вкладці https://github.com/minakovval/Willowsum/settings/environments → `production` → Environment secrets → Add, ім'я `OCI_EXCHANGE_CLIENT_SECRET`, і попроси власника: «На сторінці застосунку натисни Show secret → Copy, встав у поле Value у GitHub і збережи, потім закрий показ секрету й напиши “готово”». До «готово» не роби знімків і не читай сторінки. Так секретів у середовищі лишається рівно два (кроки 3 і 6).
6. Запиши для звіту: URL домену (`https://idcs-….identity.oraclecloud.com`) — це адреса, не секрет, і OCID застосунку.
7. Перевірка: застосунок Active; у GitHub середовищі `production` бачиш `OCI_EXCHANGE_CLIENT_SECRET` (значення не видно) і змінну `OCI_EXCHANGE_CLIENT_ID`.
8. Скасування: застосунок → Deactivate → Delete; секрет GitHub — Remove; або Regenerate secret, якщо підозра на витік.

### Крок 4. Довіра до GitHub (Identity Propagation Trust) через REST API

У консолі цього розділу немає. Виконуй у **OCI Cloud Shell** (іконка `>_` у верхній панелі консолі): він уже автентифікований як власник, тож ніяких секретів вводити не треба.

1. У Cloud Shell збережи `trust.json` (підстав `<DOMAIN_URL>` і `<USER_ID>` з кроків 3 і 2, `<CLIENT_ID>` з кроку 3):

```json
{
  "schemas": ["urn:ietf:params:scim:schemas:oracle:idcs:IdentityPropagationTrust"],
  "name": "willowsum-github-actions",
  "description": "GitHub Actions of minakovval/Willowsum, environment production (Q-066)",
  "issuer": "https://token.actions.githubusercontent.com",
  "type": "JWT",
  "active": true,
  "publicKeyEndpoint": "https://token.actions.githubusercontent.com/.well-known/jwks",
  "subjectType": "User",
  "subjectClaimName": "sub",
  "oauthClients": ["<CLIENT_ID>"],
  "allowImpersonation": true,
  "impersonationServiceUsers": [
    {
      "rule": "sub eq \"repo:minakovval@228886988/Willowsum@1442070009:environment:production\"",
      "value": "<USER_ID>"
    }
  ]
}
```

2. Надішли запит: `oci raw-request --http-method POST --target-uri "<DOMAIN_URL>/admin/v1/IdentityPropagationTrusts" --request-body file://trust.json` (якщо `raw-request` не приймає автентифікацію Cloud Shell, спробуй `oci identity-domains identity-propagation-trust create --endpoint <DOMAIN_URL> --from-json file://trust.json`). Імена полів — за документацією Oracle «Identity Propagation Trusts» (REST API for Identity Domains); імена полів у JSON вище написані за пам'яттю — **звір їх з відповіддю API**. Якщо відповідь каже, що поле невідоме або обов'язкове, виправ за повідомленням, не послаблюючи правило `sub`: оператор для `sub` — лише `eq` (не `co`, не `sw`, без `*`), повне значення `repo:minakovval@228886988/Willowsum@1442070009:environment:production`. Не вистачає поля, без якого довіра не обмежена (`oauthClients`, правило підміни) — **ЗУПИНКА**.
3. **Непідтверджене (а):** спробуй додати до правила умову на `repository` і/або `job_workflow_ref`, наприклад `sub eq "…" and job_workflow_ref co "minakovval/Willowsum/.github/workflows/"`. Якщо API її приймає — залиш найсуворіше правило, що працює, і запиши його текст у звіт. Якщо ні — залиш лише `sub` і запиши «умови на repository/job_workflow_ref не підтримуються».
4. Перевірка за відповіддю API (а не за тим, що надіслано: невідоме поле API може мовчки пропустити): `GET <DOMAIN_URL>/admin/v1/IdentityPropagationTrusts` (той самий `raw-request`, метод GET) повертає рівно одну довіру з цим емітентом — `willowsum-github-actions`, і в ній: `issuer` = `https://token.actions.githubusercontent.com`; `publicKeyEndpoint` = `https://token.actions.githubusercontent.com/.well-known/jwks`; `oauthClients` — рівно один, Client ID з кроку 3; `allowImpersonation: true`; `impersonationServiceUsers` — рівно один запис з `value` = id `willowsum-ci-svc` і правилом `sub eq "repo:minakovval@228886988/Willowsum@1442070009:environment:production"` (або суворішим з п. 3); `active: true`. Будь-яке поле відсутнє, порожнє чи інше — виправ (PUT/PATCH) або видали довіру (п. 6) і **ЗУПИНКА**. Запиши `id` і фактичні імена й значення цих полів (не секрети) у звіт. Обмін справжнім токеном GitHub не виконуй: це робить пізніше C2 у конвеєрі.
5. Оновлення наявної довіри (якщо правило ще зі старим форматом `sub` і обмін дає 401 `unauthorized_client`, «No rules matched from given token to find impersonation user»): у Cloud Shell зроби `GET <DOMAIN_URL>/admin/v1/IdentityPropagationTrusts/<TRUST_ID>`. Для `PUT` візьми тіло з відповіді `GET`, **прибери поля лише для читання** (`id`, `ocid`, `meta`, `idcsCreatedBy`, `idcsLastModifiedBy` та інші службові; перелік звір із повідомленням API, якщо воно відхилить тіло) і лиши `schemas`. У `impersonationServiceUsers` зміни правило на `sub eq "repo:minakovval@228886988/Willowsum@1442070009:environment:production"` (`value` лишається `<USER_ID>` — id службового користувача з кроку 2). Надішли `PUT` (або точкове `PATCH` у форматі SCIM PatchOp) на `<DOMAIN_URL>/admin/v1/IdentityPropagationTrusts/<TRUST_ID>`. Не послаблюй оператор (лише `eq`). Перевір відповіддю `GET` (п. 4).
6. Скасування: `DELETE <DOMAIN_URL>/admin/v1/IdentityPropagationTrusts/<id>` (або `oci identity-domains identity-propagation-trust delete`).
7. Якщо `eu-madrid-3` або домен відхиляє виклик через регіон/ліцензію — **непідтверджене (б)**: запиши точне повідомлення і не продовжуй кроки 5–6 для CI; крок 6 (відро й ключ стану) можна виконати все одно.

### Крок 5. Політики найменших прав

Два політики, обидві в **кореневому** compartment (щоб CI не міг змінити власні права; політики в `willowsum-production` керувала б сама ж CI). Identity & Security → Policies → у compartment (root) → Create Policy.

**Політика `willowsum-ci-access`** (група `willowsum-ci` із домену Default; відображення в синтаксисі політик: `group 'Default'/'willowsum-ci'`):

| № | Оператор | Навіщо |
|---|---|---|
| 1 | `Allow group 'Default'/'willowsum-ci' to read all-resources in compartment willowsum-production where all {request.permission != 'SECRET_BUNDLE_READ', request.permission != 'OBJECT_READ'}` | `plan`: прочитати поточний стан усього в compartment, лише читання; без вмісту секретів Vault і без вмісту файлів у відрах |
| 2 | `Allow group 'Default'/'willowsum-ci' to manage vaults in compartment willowsum-production where request.permission != 'VAULT_DELETE'` | `apply`: сховище ключів (Vault), `kms.tf`; видалення — лише власник |
| 3 | `Allow group 'Default'/'willowsum-ci' to manage keys in compartment willowsum-production where request.permission != 'KEY_DELETE'` | `apply`: головний ключ і ключ сховища об'єктів, `kms.tf`; видалення (знищення всіх даних) — лише власник |
| 4 | `Allow group 'Default'/'willowsum-ci' to manage buckets in compartment willowsum-production where all {target.bucket.name != 'willowsum-tofu-state', target.bucket.name != 'willowsum-tofu-state-owner'}` | `apply`: відра файлів і копій та їхні налаштування; відра стану (CI і власника) виключені (їх вона не може змінити; відро власника з browser-task-06 для CI недосяжне) |
| 5 | `Allow group 'Default'/'willowsum-ci' to read objectstorage-namespaces in tenancy` | `apply`: простір імен Object Storage (`storage.tf`); лише читання |

**Доповнення 2026-12-11:** до цієї політики додано ще два оператори (`use key-delegate` на ключ сховища об'єктів і `OBJECT_CREATE`/`OBJECT_DELETE` у трьох відрах production), бо без них застосування `infra.yml` падало; див. [browser-task-08](08-oci-ci-objects-access.md).

Свідомо **не** видано: `manage policies` будь-де — політика в `willowsum-production` може дати будь-якій групі (і `any-user`) будь-які права в цьому compartment, тож CI видала б собі `manage all-resources`, доступ до відра стану і секретів; політики `access.tf` (сервер і сервіси) застосовує власник разом із динамічною групою; усе на рівні орендатора (компартменти, динамічні групи, бюджети, квоти, користувачі й групи), доступ до сервера `willowsum` та його мережі, доступ до відра стану, `manage all-resources`. Динамічна група, бюджет і квота з `infra/start` потребують прав на рівні орендатора: їх застосовує власник зі свого Mac, або C2 вирішує інакше окремим схваленням. Додавай права лише в наступному завданні й лише за потребою `plan`.

**Політика `willowsum-state-access`** — права групи стану з кроку 6 (створи її після кроку 6, коли група існує):

| № | Оператор | Навіщо |
|---|---|---|
| 1 | `Allow group 'Default'/'willowsum-state' to manage objects in compartment willowsum-production where target.bucket.name = 'willowsum-tofu-state'` | читати, писати, видаляти й перелічувати версії файлів стану лише в цьому відрі |
| 2 | `Allow group 'Default'/'willowsum-state' to read buckets in compartment willowsum-production where target.bucket.name = 'willowsum-tofu-state'` | бекенд `s3` перевіряє, що відро існує |

Перевірка: у кожній політиці стільки операторів, скільки в таблиці, і жодного іншого; назви compartment і відра написані без помилок. Скасування: видали політику (Delete) або окремий оператор (Edit Policy Statements).

### Крок 6. Відро стану і customer secret key

1. Спочатку користувач і група стану: Domains → Default → Users → Create user `willowsum-state` (без пароля, без API-ключів, інші можливості вимкни, залиш лише **Customer secret keys**) і група `willowsum-state` з цим користувачем. Це **інший** користувач, ніж `willowsum-ci`.
2. Storage → Object Storage & Archive Storage → у compartment `willowsum-production` → Create Bucket. Name: `willowsum-tofu-state`. Storage tier: Standard. **Enable Object Versioning**: так. Encryption: ключі, якими керує Oracle (ключа Vault ще немає). Visibility: приватне (за замовчуванням, не змінюй). Не вмикай публічного доступу і pre-authenticated запитів. Create.
3. Створи політику `willowsum-state-access` з кроку 5.
4. **ЗУПИНКА — ключ генерує і вставляє власник.** Відкрий у сусідній вкладці GitHub → `production` → Environment secrets → Add, ім'я `OCI_STATE_SECRET_KEY`, і попроси власника: «Користувач `willowsum-state` → Customer secret keys → Generate secret key, Name `willowsum-tofu-state-ci`; скопіюй секрет кнопкою, встав у поле Value у GitHub, збережи, закрий діалог і напиши “готово”». До «готово» не роби знімків і не читай сторінки.
5. Після «готово»: змінна (не секрет) у `production`: `OCI_STATE_ACCESS_KEY` = Access key зі списку ключів користувача.
6. Перевірка: у відрі Versioning = Enabled, Visibility = Private; у середовищі `production` рівно два секрети: `OCI_EXCHANGE_CLIENT_SECRET` і `OCI_STATE_SECRET_KEY`. Запиши для звіту: назву простору імен Object Storage (namespace) і OCID відра.
7. Скасування: Delete секретний ключ у користувача; відро видаляється лише порожнім; секрет GitHub — Remove.

### Крок 7. Звіт власнику

Збери результати зі своїх нотаток і передай блок нижче. Не вставляй у нього секретів. Нічого не вигадуй: якщо чогось не перевірено — «не перевірено».

## Звіт власнику

Передай власнику цей блок, заповнивши пропуски (без секретів); він вставить його в сесію ведучого:

```
browser-task-04 виконано / частково (на якому кроці зупинилось: <…>).
Compartment willowsum-production: OCID <ocid1.compartment…>, Active.
Користувач willowsum-ci-svc (serviceUser = true): OCID <…>, id у домені <…>; група willowsum-ci: <…>.
Застосунок willowsum-github-exchange: OCID <…>, Active; client_id у змінній GitHub — так/ні.
Адреса домену ідентичності: <https://idcs-….identity.oraclecloud.com>.
Довіра willowsum-github-actions: id <…>, active, правило: <повний текст правила>; поля з відповіді GET (issuer, publicKeyEndpoint, oauthClients, allowImpersonation, impersonationServiceUsers): <імена й значення як у відповіді>.
Політики: willowsum-ci-access (5 операторів) — так/ні; willowsum-state-access (2 оператори) — так/ні.
Відро willowsum-tofu-state: OCID <…>, namespace <…>, приватне, версії ввімкнені — так/ні.
Користувач і група стану: willowsum-state / willowsum-state; ключ willowsum-tofu-state-ci створено — так/ні.
Секрети в середовищі production: рівно два (OCI_EXCHANGE_CLIENT_SECRET, OCI_STATE_SECRET_KEY) — так/ні; змінні OCI_EXCHANGE_CLIENT_ID, OCI_STATE_ACCESS_KEY — так/ні.
Непідтверджене:
 (а) умови на repository / job_workflow_ref: <приймає / не приймає; текст, що спрацював>.
 (б) eu-madrid-3: <підтримується / ні; повідомлення>.
 (в) конфіденційний застосунок і ліміт 2 застосунків домену Free: <скільки було, скільки стало; чи блокує>.
Що не вдалося або неясно: <список або «немає»>.
Нічого зайвого не змінено (сервер willowsum, інші політики, інші секрети): так.
Секрети в чат, файли чи звіт не потрапили: так.
```
