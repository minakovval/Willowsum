# Завдання для локальної сесії Claude з браузером: середовище `production-deploy` і принципал доставки (OCI, GitHub)

**Створено:** 2026-12-19 · **Оновлено:** 2027-01-01

**Дозвіл власника:** зміна налаштувань production потребує його схвалення ([deploy](../../../.claude/skills/deploy/SKILL.md) §3). Власник, віддаючи тобі цей файл, схвалює саме кроки 1–6 (рядок `Рішення власника (дата): схвалено …` він записує сам). Крок 7 (`tofu apply`) і перший запуск доставки (крок 8) робить лише власник.

**Причина:** [CICD-12@cloud](../../requirements/cicd/CICD-12.cloud.md) FR «Ключ доставки нової версії на сервер»; рішення власника 2026-12-19 «Окремий ключ для доставки» ([журнал](../../decisions/log/2026-12-19-c5c-delivery-key.md)); [ADR-0016](../../adr/0016-delivery-to-server-without-ssh.md) п. 3. Задачу доставки `deploy` робочого процесу `delivery.yml` і політику `oci_identity_policy.delivery` в `infra/start-owner` додав C5c, частина 3 ([журнал](../../decisions/log/2026-12-19-c5c-part3-run-command.md)). З 2027-01-01 доставка йде без Run Command: сервер сам забирає запит із відра (ADR-0016, варіант (а); [журнал](../../decisions/log/2027-01-01-delivery-server-fetches.md)). Якщо кроки 1–5 уже зроблені, лишаються крок 2 (дві нові змінні), 7, 8 і 9.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора та сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md): compartment `willowsum-production`, застосунок токен-обміну `willowsum-github-exchange`, довіра `willowsum-github-actions` з правилом підміни для середовища `production`, група `willowsum-ci`.
- Сценарій доставки на сервері `/opt/willowsum/deploy` і служба `willowsum-fetch-release`, що забирає запити ([server-base](../server-base.md)).

## Мета

1. Середовище GitHub `production-deploy`: правило гілок розгортання лише `main`; рівно один секрет — копія `client_secret` застосунку обміну; змінні для задачі доставки.
2. Службовий користувач доставки `willowsum-deploy-svc` в окремій групі `willowsum-deploy` (лише він), без жодних облікових даних.
3. Третє правило підміни в наявній довірі: лише токен середовища `production-deploy` → `willowsum-deploy-svc`.
4. Власник застосовує `infra/start-owner` з `delivery_group` (крок 7) і вмикає доставку (крок 8).

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах, GitHub-коментарях чи деінде. Ти **не бачиш** `client_secret`: копіює і вставляє його лише власник (крок 2, «ЗУПИНКА»). OCID, адреси і `id` — у відповідь власнику в цьому чаті та в поля налаштувань; у файли репозиторію, PR і GitHub-коментарі їх не вставляй.
- Без платежів, без зміни тарифу; лише безкоштовні можливості.
- Не змінюй і не видаляй інші правила довіри, групи, політики, користувачів, секрети інших середовищ. Не додавай групі `willowsum-deploy` жодних прав у консолі: її політику (`delivery`) створює `tofu apply` власника (крок 7).
- Секретів у `production-deploy` — **рівно один**. Не додавай ключа API, поки власник не перейде на запасний варіант (нижче).
- Не запускай робочих процесів і нічого не виконуй на сервері.
- Інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Консоль OCI (https://cloud.oracle.com), регіон `eu-madrid-3`; GitHub власника. Немає входу чи просить MFA — **ЗУПИНКА**.

### Крок 1. Середовище `production-deploy`

1. https://github.com/minakovval/Willowsum/settings/environments → New environment → `production-deploy`.
2. **Deployment branches and tags** → Selected branches and tags → правило лише `main`, тип правила **Branch** (не Tag: інакше тег з назвою `main` теж пройшов би правило середовища). Required reviewers не вмикай (ручне підтвердження знято 2026-12-11; схваленням є сам ручний запуск власника).
3. Перевірка: у списку середовищ є `production-deploy` з правилом лише `main` типу Branch.
4. Скасування: Delete environment.

### Крок 2. Секрет і змінні середовища

1. **ЗУПИНКА — секрет вставляє власник.** `production-deploy` → Environment secrets → Add secret, ім'я `OCI_EXCHANGE_CLIENT_SECRET`. Попроси власника: «Відкрий застосунок `willowsum-github-exchange` → Show secret → Copy, встав у поле Value і збережи, закрий показ секрету й напиши “готово”». До «готово» не роби знімків і не читай сторінки. Це те саме значення, що в `production` і `registry`.
2. Environment variables (не секрети; значення бери з консолі OCI і зі змінних середовища `production`, у чат не повторюй): `OCI_REGION` = `eu-madrid-3`; `OCI_DOMAIN_URL` = URL домену (`https://idcs-….identity.oraclecloud.com`); `OCI_EXCHANGE_CLIENT_ID` = Client ID застосунку; `OCI_DELIVERY_NAMESPACE` = namespace Object Storage (Tenancy details → Object storage namespace); `OCI_DELIVERY_BUCKET` = `willowsum-production-delivery`. Старі `OCI_DEPLOY_COMPARTMENT_ID` і `OCI_DEPLOY_INSTANCE_ID`, якщо є, видали: задача їх більше не читає.
3. Перевірка: у середовищі рівно один секрет і п'ять змінних.
4. Скасування: Remove secret / variable.

### Крок 3. Службовий користувач доставки

1. Domains → Default → Users: створи `willowsum-deploy-svc` так само, як `willowsum-ci-svc` у кроці 2 [browser-task-04](04-oci-wif-setup.md) (без пароля, `serviceUser = true` при створенні). Ім'я/прізвище: `Willowsum`, `Deploy`.
2. User capabilities: вимкни все (Local password, API keys, Auth tokens, SMTP credentials, Customer secret keys, OAuth 2.0 client credentials, Database passwords).
3. Перевірка: `serviceUser = true`, жодних облікових даних. Запиши `id` користувача в домені для кроку 5.
4. Скасування: Delete user.

### Крок 4. Група доставки

1. Domains → Default → Groups → Create group `willowsum-deploy`, опис `Delivery requests and results only`. Учасник — лише `willowsum-deploy-svc`.
2. Перевірка: в групі рівно один користувач; `willowsum-deploy-svc` не входить до `willowsum-ci` чи групи пуша.
3. Скасування: Delete group.

### Крок 5. Правило довіри для `production-deploy`

У **OCI Cloud Shell**, як у кроці 4 [browser-task-04](04-oci-wif-setup.md) (там і назви полів, і формат `sub`).

1. `GET <DOMAIN_URL>/admin/v1/IdentityPropagationTrusts/<TRUST_ID>` довіри `willowsum-github-actions`.
2. Додай до `impersonationServiceUsers` **один** запис (решту не чіпай): `rule` = `sub eq "<те саме значення sub, що в правилі production, але із закінченням :environment:production-deploy>"`, `value` = `id` користувача `willowsum-deploy-svc`. Оператор лише `eq`. Точкове `PATCH` (SCIM PatchOp `add`) або `PUT` без полів лише для читання.
3. Перевірка відповіддю `GET`: правило `production` і правило `registry` (якщо є) не змінилися; нове правило — рівно одне, закінчується на `:environment:production-deploy` і вказує на `willowsum-deploy-svc`; `oauthClients` той самий. Якщо домен не приймає третього правила — **ЗУПИНКА**, запиши точне повідомлення (це умова запасного варіанту).
4. Скасування: прибрати цей запис тим самим `PATCH` (`remove`).

### Крок 6. Звіт власнику (перед кроком 7)

Скажи власнику в чаті (лише тут): ім'я групи у формі для політики — `'Default'/'willowsum-deploy'`.

### Крок 7. `tofu apply` (лише власник)

Власник локально в `infra/start-owner`: у `secrets.auto.tfvars` (поза git) задає `delivery_group = "'Default'/'willowsum-deploy'"`, робить `tofu plan -var-file=env/production.tfvars` — очікуване: create `oci_objectstorage_bucket.delivery` і його правило життєвого циклу; `oci_identity_policy.delivery` — create (або update in-place: два оператори на відро замість Run Command); update in-place `oci_identity_policy.server` (три оператори на відро доставки); `oci_identity_policy.run_command_target` і `drill` у коді більше немає (тижнева перевірка йде за таймером сервера): destroy, лише якщо вони були створені; будь-який інший replace чи destroy — зупинитися. Потім `tofu apply`.

### Крок 8. Сервер (лише власник, у своєму сеансі SSH)

1. Оновити теку `willowsum-server` з `main` і виконати `sudo bash willowsum-server/setup.sh` ([server-base](../server-base.md), розділ 3; `setup-backup.sh` має бути виконаний раніше: доставка використовує його `rclone`).
2. `sudoedit /etc/willowsum/delivery.env`: вписати `WS_DELIVERY_NAMESPACE=` (значення зі змінної `OCI_DELIVERY_NAMESPACE`).
3. Перевірка: `test -x /opt/willowsum/bin/rclone && echo є` друкує `є` (без `rclone` доставка нічого не робить); `systemctl list-timers willowsum-fetch-release.timer` показує таймер; `journalctl -u willowsum-fetch-release` без повторюваних помилок переліку відра.
4. Скасування: `sudo systemctl disable --now willowsum-fetch-release.timer`.

### Крок 9. Увімкнення доставки (лише власник)

1. Settings → Secrets and variables → Actions → Variables (репозиторій): `OCI_DELIVERY_ENABLED` = `true`. Без неї задача `deploy` пропускається.
2. Перший запуск доставки робить власник вручну (Actions → delivery → Run workflow, гілка `main`, тег і дайджест зі збірки). Він уперше перевіряє на живому: умови політик на відро (перелік, `requests/`, `results/`), запис об'єкта з підписом задачі, значення claims токена GitHub, читання відра сервером. Відмова — причина в підсумку запуску і в `journalctl -u willowsum-fetch-release`; запит не виконано.
3. Скасування: змінна `OCI_DELIVERY_ENABLED` — видалити (задача знову пропускається).

## Запасний варіант (лише за рішенням власника після ЗУПИНКИ кроку 5 або відмови Object Storage приймати токен сесії)

Секрет `OCI_EXCHANGE_CLIENT_SECRET` із `production-deploy` видаляється; замість нього — ключ API користувача `willowsum-deploy-svc` (лише API keys увімкнено, решта вимкнена). Задача `deploy` у `delivery.yml` цього варіанту ще не вміє: потрібен окремий PR.

## Звіт власнику

```
Середовище production-deploy: правило лише main — так/ні; секретів 1; змінних 5 (серед них OCI_DELIVERY_NAMESPACE і OCI_DELIVERY_BUCKET).
Користувач willowsum-deploy-svc: serviceUser — так/ні; облікових даних немає — так/ні.
Група willowsum-deploy: учасників 1.
Правило довіри production-deploy: додано — так/ні (повідомлення API, якщо ні); інші правила не змінилися — так/ні.
Інше, що змінилося: нічого.
```
