# Завдання для локальної сесії Claude з браузером: реєстр образу API і принципал пуша (OCI, GitHub)

**Створено:** 2026-12-25 · **Оновлено:** 2026-12-31

**Дозвіл власника:** зміна налаштувань production потребує його схвалення ([deploy](../../../.claude/skills/deploy/SKILL.md) §3). Власник, віддаючи тобі цей файл, схвалює саме кроки 1–5 (рядок `Рішення власника (дата): схвалено …` він записує сам). Кроки 7 (`tofu apply`) і 8 (змінні репозиторію, файл на сервері, перший запуск) робить лише власник.

**Причина:** перший випуск нема куди запушити: немає сховища образу, середовища GitHub `registry` і принципала пуша. [CICD-05@cloud](../../requirements/cicd/CICD-05.cloud.md) FR 1, [CICD-12@cloud](../../requirements/cicd/CICD-12.cloud.md) FR 11; рішення власника 2026-12-19 «Без ключа, запасний — секрет» і «Так, копія в 'registry'» ([журнал](../../decisions/log/2026-12-19-c5c-registry-login.md)). Сховище і політику пуша описує `infra/start-owner`.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора та сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md): compartment `willowsum-production`, застосунок токен-обміну `willowsum-github-exchange`, довіра `willowsum-github-actions` з правилом підміни для середовища `production`, група `willowsum-ci`. Інші правила довіри (доставка, репетиція відновлення) могли вже додати.
- Робочий процес `image-build.yml`: задача `api-push` у середовищі `registry` пропускається, доки немає змінної репозиторію `OCI_REGISTRY_HOST`. Так само `drill-push` у `drill-image.yml`.
- Пов'язане: [перелік інтеграцій](../integrations.md).

## Мета

1. Середовище GitHub `registry`: лише `main`, рівно один секрет, дві змінні.
2. Службовий користувач `willowsum-registry-svc` в групі `willowsum-registry-push` (лише він), без облікових даних, і правило довіри для середовища `registry`.
3. Власник створює сховище `willowsum-production/api` і політику пуша (крок 7) та вмикає пуш (крок 8).

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах, GitHub-коментарях чи деінде. Ти **не бачиш** `client_secret`: копіює і вставляє його лише власник (крок 2, «ЗУПИНКА»). OCID, адреси і `id` — у відповідь власнику в цьому чаті та в поля налаштувань; у файли репозиторію, PR і GitHub-коментарі їх не вставляй.
- Без платежів, без зміни тарифу; лише безкоштовні можливості. Вартість самого сховища — нижче, її приймає власник на кроці 7.
- Не змінюй і не видаляй інші правила довіри, групи, політики, користувачів, секрети інших середовищ. Не додавай групі `willowsum-registry-push` жодних прав у консолі: її єдину політику створює `tofu apply` власника (крок 7). Сховище в консолі не створюй.
- Секретів у `registry` — **рівно один**.
- Не запускай робочих процесів.
- Інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Консоль OCI (https://cloud.oracle.com), регіон `eu-madrid-3`; GitHub власника. Немає входу чи просить MFA — **ЗУПИНКА**.

### Крок 1. Середовище `registry`

1. https://github.com/minakovval/Willowsum/settings/environments → New environment → `registry` (якщо вже є — відкрий і перевір).
2. **Deployment branches and tags** → Selected branches and tags → правило лише `main`, тип правила **Branch** (не Tag). Required reviewers не вмикай.
3. Перевірка: у `registry` одне правило: `main`, тип Branch.
4. Скасування: Delete environment.

### Крок 2. Секрет і змінні середовища

0. Перед копією секрету перевір застосунок `willowsum-github-exchange` (консоль → застосунок → OAuth configuration): з дозволених грантів лише ті, що в кроці 3 [browser-task-04](04-oci-wif-setup.md), ролей застосунку чи адміністратора домену немає (умова CICD-12@cloud FR 11). Інакше — **ЗУПИНКА**.
1. **ЗУПИНКА — секрет вставляє власник.** `registry` → Environment secrets → Add secret, ім'я `OCI_EXCHANGE_CLIENT_SECRET`. Попроси власника: «Відкрий застосунок `willowsum-github-exchange` → Show secret → Copy, встав у поле Value і збережи, закрий показ секрету й напиши “готово”». До «готово» не роби знімків і не читай сторінки. Це те саме значення, що в `production` (рішення власника 2026-12-19 «Так, копія в 'registry'»); ротується разом з оригіналом.
2. Environment variables (не секрети; у чат не повторюй): `OCI_DOMAIN_URL` = URL домену, те саме значення, що `OCI_DOMAIN_URL` у `.github/workflows/infra.yml` (без `/` у кінці; у середовищі `production` такої змінної немає); `OCI_EXCHANGE_CLIENT_ID` = Client ID застосунку, як у змінній середовища `production`. Інших змінних задача пушу із середовища не читає (`OCI_REGION` не потрібна).
3. Перевірка: у середовищі рівно один секрет і дві змінні.
4. Скасування: Remove secret / variable.

### Крок 3. Службовий користувач пуша

1. Domains → Default → Users: створи `willowsum-registry-svc` так само, як `willowsum-ci-svc` у кроці 2 [browser-task-04](04-oci-wif-setup.md) (без пароля, `serviceUser = true` при створенні). Ім'я/прізвище: `Willowsum`, `Registry`.
2. User capabilities: вимкни все (Local password, API keys, Auth tokens, SMTP credentials, Customer secret keys, OAuth 2.0 client credentials, Database passwords).
3. Перевірка: `serviceUser = true`, жодних облікових даних. Запиши `id` користувача в домені для кроку 5.
4. Скасування: Delete user.

### Крок 4. Група пуша

1. Domains → Default → Groups → Create group `willowsum-registry-push`, опис `Push of the API image only`. Учасник — лише `willowsum-registry-svc`.
2. Перевірка: у групі рівно один користувач; `willowsum-registry-svc` не входить до `willowsum-ci` чи `willowsum-deploy`.
3. Скасування: Delete group.

### Крок 5. Правило довіри для `registry`

У **OCI Cloud Shell**, як у кроці 4 [browser-task-04](04-oci-wif-setup.md) (там і назви полів, і формат `sub`).

1. `GET <DOMAIN_URL>/admin/v1/IdentityPropagationTrusts/<TRUST_ID>` довіри `willowsum-github-actions`.
2. Додай до `impersonationServiceUsers` **один** запис (решту не чіпай): `rule` = `sub eq "<те саме значення sub, що в правилі production, але із закінченням :environment:registry>"`, `value` = `id` користувача `willowsum-registry-svc`. Оператор лише `eq`. Точкове `PATCH` (SCIM PatchOp `add`) або `PUT` без полів лише для читання.
3. Перевірка відповіддю `GET`: інші правила не змінилися; нове правило — рівно одне, закінчується на `:environment:registry` і вказує на `willowsum-registry-svc`; `oauthClients` той самий. Якщо домен не приймає ще одного правила — **ЗУПИНКА**, запиши точне повідомлення (умова запасного варіанту).
4. Скасування: прибрати цей запис тим самим `PATCH` (`remove`).

### Крок 6. Звіт власнику (перед кроком 7)

Скажи власнику в чаті ім'я групи у формі для політики: `'Default'/'willowsum-registry-push'`.

### Крок 7. `tofu apply` (лише власник)

1. Власник локально в `infra/start-owner` (вхід і ініціалізація — [інструкція](../owner-infra-apply.md), кроки 4, 6, 7): у `secrets.auto.tfvars` (поза git) задає `registry_push_group = "'Default'/'willowsum-registry-push'"`, далі `tofu plan -var-file=env/production.tfvars`.
2. Очікуване: **create** `oci_artifacts_container_repository.api` і `oci_identity_policy.registry_push`. Інші ще не застосовані зміни кореня `plan` покаже окремо, і `apply` застосує їх теж. Якщо серед них є `oci_core_public_ip.server`, спершу виконай [server-base](../server-base.md) §1, крок 1 (тимчасова адреса сервера); якщо `plan` питає `files_app_user_email`, додай його у `secrets.auto.tfvars` ([інструкція](../owner-infra-apply.md), «Ключ S3 застосунку»). Будь-який `replace` чи `destroy` — зупинитися. Потім `tofu apply`. Можна одним застосуванням разом із кроком 7 [browser-task-14](14-oci-production-deploy.md).
3. Перевірка: консоль → Developer Services → Container Registry, compartment `willowsum-production`: сховище `willowsum-production/api`, Private (налаштування незмінних тегів Oracle не підтримує); повторний `plan` — без змін.
4. Скасування: прибрати рядок `registry_push_group` і повторити `apply` (зникне лише політика). Сховище захищене `prevent_destroy`; прибрати його можна лише окремим PR.

### Крок 8. Увімкнення пуша (лише власник)

1. Settings → Secrets and variables → Actions → Variables, змінні **репозиторію** (не середовища: умова задачі `api-push` і задача збирання читають їх поза середовищем): `OCI_REGISTRY_HOST` = `orf.ocir.io`; `OCI_REGISTRY_PATH` = `<простір імен>/willowsum-production` (без `/api`: його додає збирання). `<простір імен>` — output `object_storage_namespace` коду `infra/start` (те саме, що `WS_BACKUP_NAMESPACE` у `/etc/willowsum/backup.env`). Задавай обидві разом.
2. На сервері: файл `/opt/willowsum/app/release.conf` (`0600`, root) з одним рядком `WS_API_REPOSITORY=orf.ocir.io/<простір імен>/willowsum-production/api`.
3. Перед запуском перевір, що є змінна репозиторію `VITE_CAPTCHA_SITE_KEY` (публічний ключ Turnstile, [server-base](../server-base.md)): без неї задача `web` падає і до пуша не доходить. Перший пуш: Actions → image-build → Run workflow, гілка `main`.
4. Перевірка: задача `api-push` зелена, в сховищі є тег із 7 символів хеша коміту з тим самим дайджестом, що в описі запуску.
5. Скасування: видалити обидві змінні (задача пушу знову пропускається); файл `release.conf` прибрати (доставка відмовить).

## Перевірить перший запуск

- Чи приймає реєстр вхід токеном сесії (UPST), отриманим токен-обміном: Oracle цього не документує.
- Чи проходить пуш з нинішньою політикою. Вона — `manage repos` з умовою лише на назву сховища, без переліку дозволів: перший справжній пуш (2026-12-31) із переліком `request.permission` реєстр відхилив («not authorized») після успішного входу. За публічним повідомленням про такий самий випадок (грудень 2026) Oracle відмовляє в пуші за будь-якої умови на `request.permission`; на нашому tenancy це не доведено, а документи Oracle досі показують таку умову в прикладі пуша ([приклади політик](https://docs.oracle.com/en-us/iaas/Content/Registry/Concepts/registrypolicyrepoaccess.htm)). Чи збігається `target.repo.name` під час пуша, покаже наступний запуск. Зміна політики діє лише після `tofu apply` власника (крок 7: `plan` має показати зміну на місці `oci_identity_policy.registry_push`). Якщо пуш усе ж відхилено — **ЗУПИНКА**: не розширюй політику в консолі й не додавай користувача до інших груп; потрібен окремий PR.
- Що принципал пуша може в цьому сховищі: пушити, переміщати тег, видаляти образи, переналаштовувати сховище (зокрема зробити його публічним), видалити його і створити знову під тією самою назвою. Інші сховища й ресурси йому недоступні. Доставку захищає звірка дайджесту, а образ не містить секретів.
- Право пуша дозволяє перезаписати тег: незмінних тегів Oracle не підтримує. Повторний запуск `image-build` на тому самому коміті з іншим дайджестом зупиняє сама задача `api-push` (нічого не пушить); це захист лише від випадковості.

## Вартість

За сам реєстр Oracle не бере плати; збережені образи рахуються як Object Storage Standard. Безкоштовний ліміт саме для образів **не підтверджено**. Очікувано — центи на місяць; бюджетний алерт (1 EUR) попередить.

## Запасний варіант (лише за рішенням власника)

Якщо реєстр відмовляє токену сесії або домен не приймає правила довіри: замість копії `client_secret` у `registry` лежить токен автентифікації реєстру користувача `willowsum-registry-svc` (увімкнено лише Auth tokens). Задачі `api-push` і `drill-push` цього варіанту **ще не вміють** (вони знають лише токен-обмін): потрібен окремий PR. Доти нічого не змінюй.

## Звіт власнику

```
Середовище registry: правило лише main — так/ні; секретів 1; змінних 2.
Користувач willowsum-registry-svc: serviceUser — так/ні; облікових даних немає — так/ні.
Група willowsum-registry-push: учасників 1.
Правило довіри registry: додано — так/ні (повідомлення API, якщо ні); інші правила не змінилися — так/ні.
Інше, що змінилося: нічого.
```
