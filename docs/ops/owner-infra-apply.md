# Власник: застосувати «кореневу» частину інфраструктури локально (`infra/start-owner`)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-25

Рішення власника (2026-12-10): схвалено «все як радиш» … 2 (а) — розділити `infra/start` на два корені в окремому PR C2b до першого `apply` ([#1404](https://github.com/minakovval/Willowsum/pull/1404), [#1413](https://github.com/minakovval/Willowsum/issues/1413)). Журнал: [`2026-12-10-c2b-two-roots.md`](../decisions/log/2026-12-10-c2b-two-roots.md).

**Стан (2026-12-10):** власник застосував `infra/start-owner` близько 23:54 UTC: бюджет, його 3 правила сповіщень і квоту імпортовано; додано динамічну групу сервера й політики сервера та сервісів; 0 знищено; повторний `plan` — «No changes». Тому в `production.tfvars` `owner_iam_applied = true` (крок 3, окремий PR). Переносу ресурсів між станами (`moved`/`removed`) не треба: ресурси просто змінили папку. Нижче інструкція; виконує її власник сам, на своєму комп'ютері, у власному терміналі. Консольна частина (відро стану власника, окремий користувач, ключ S3) — браузерне завдання [06](browser-tasks/06-oci-owner-state-bucket.md); решта кроків — у терміналі власника.

## Що де

| Корінь | Що в ньому | Хто застосовує | Стан |
| --- | --- | --- | --- |
| `infra/start` | Vault, ключі, відра (файли, копії) | CI (`willowsum-ci`): `plan` після злиття в `main`, `apply` вручну із двома схваленнями | ключ `start/production.tfstate` |
| `infra/start-owner` | Динамічна група сервера, політики (`willowsum-production-server`, `-services`), користувач, група й політика ключа файлів (`willowsum-production-files-app`), бюджет, квота, приватне сховище образу API (`willowsum-production/api`, `registry.tf`) | **власник, локально**; CI його не запускає й не бачить | відро `willowsum-tofu-state-owner`, ключ `owner/production.tfstate` |

Чому так: група `willowsum-ci` навмисно не має `manage policies` і прав на рівні орендатора, тож CI не може застосувати IAM, бюджет і квоту. Тепер вони окремо, і CI не потрібні ні права на політики, ні OCID сервера, ні адреса пошти для сповіщень. Стан власницького кореня лежить в **окремому** відрі `willowsum-tofu-state-owner` (`eu-madrid-3`, приватне, з версіями), до якого немає доступу в жодного суб'єкта CI: ні ключа S3 `willowsum-state`, ні групи `willowsum-ci`; CI не може ні прочитати, ні підмінити чи видалити цей стан. Додатково стан шифрується **власною** ключ-фразою власника з менеджера паролів (не секретом із Vault, який читає CI). Відро створює **власник** (не CI і не OpenTofu) до першого `apply`; доступ до нього має лише окремий користувач `willowsum-state-owner`, а не особистий ключ адміністратора.

## Порядок (перший раз)

1. **CI: `infra/start`.** Після злиття C2b у `main` `plan` проходить із схваленням; потім запусти робочий процес `infra` вручну на `main` з `apply = true` (два схвалення). Створяться Vault, обидва ключі та відра копій. Відро файлів і правила життєвого циклу **чекають** (змінна `owner_iam_applied = false`): їм потрібна політика зі кроку 3.
2. **Власник: `infra/start-owner`** (кроки нижче): імпорт бюджету і квоти, створення динамічної групи й політик.
3. **PR:** у `infra/start/env/production.tfvars` змінити `owner_iam_applied` на `true` (рішення власника на злиття); наступні `plan`/`apply` CI додадуть відро файлів і правила.

## Кроки власника

Потрібно: OpenTofu 1.13.2 (так само, як у CI), OCI CLI з профілем `DEFAULT` власника (ключ API; провайдер бере його сам).

1. **Відро і ключ S3 власника (консоль, один раз).** Виконай (або передай своїй локальній сесії Claude з браузером) [browser-task-06](browser-tasks/06-oci-owner-state-bucket.md): воно створює відро `willowsum-tofu-state-owner` (приватне, з версіями), користувача `willowsum-state-owner`, групу, політику лише на об'єкти цього відра і його customer secret key. Секрет ключа ти вставляєш **сам** у менеджер паролів, у чат не потрапляє. Це не ключ CI `willowsum-state` і не особистий ключ адміністратора. Ключ-фразу стану власницького кореня (щонайменше 32 випадкові символи) теж створи й збережи в менеджері; вона **не** та, що в Vault. Без відра `tofu init` не спрацює: відро створює власник, ніколи CI.
2. **Адреси.** Скопіюй у менеджер: OCID ключів `willowsum-production-master` і `willowsum-production-storage` (консоль → Identity & Security → Key Management → Vaults → `willowsum-production-vault`), OCID орендатора, OCID сервера `willowsum`. Адресу пошти для бюджетних сповіщень вписуєш сам.
3. **Файли (не комітяться, у `.gitignore`).** У `infra/start-owner/`:
   - `cp env/backend.s3.tfbackend.example env/production.s3.tfbackend` і заміни `<environment>` на `production`;
   - `cp env/secrets.tfvars.example secrets.auto.tfvars` і заповни лише несекретні адреси й пошту (`tenancy_ocid`, `server_ocid`, `master_key_id`, `storage_key_id`, `budget_alert_recipients`, `files_app_user_email`). Ключ-фразу **не** записуй у файл у репозиторії: вона йде змінною оболонки (крок 4).
4. **Ініціалізація.** Ключі S3 і ключ-фраза лише у змінних цієї оболонки; значення читаються без відлуння (`-s`) і ніколи не набираються в командному рядку, тож не потрапляють в історію:
   ```
   read -rs AWS_ACCESS_KEY_ID;     export AWS_ACCESS_KEY_ID
   read -rs AWS_SECRET_ACCESS_KEY; export AWS_SECRET_ACCESS_KEY
   read -rs TF_VAR_state_passphrase; export TF_VAR_state_passphrase
   ```
   (після кожної команди встав значення з менеджера паролів і натисни Enter), далі
   `tofu init -lockfile=readonly -backend-config=env/production.s3.tfbackend`.
   - Ключ-фраза — не менше 16 символів: `pbkdf2` коротшу відхиляє (вище вже просимо 32).
   - Customer secret key має 44 символи; обрізане вставлення дає 403 `SignatureDoesNotMatch`.
5. **Імпорт** (бюджет, три правила сповіщень і квота вже існують, їх імпортують, а не створюють; ID беруться з консолі: бюджет і правила — Billing → Budgets, квота — Governance → Quotas; формат за документацією провайдера oci 9.11.0). Спершу порівняй `quota_statements` у `env/production.tfvars` (9 тверджень, порядок і регістр) з реальним текстом квоти в консолі. Далі, з каталогу `infra/start-owner`, кожну команду з `-var-file=env/production.tfvars`:
   - `tofu import -var-file=env/production.tfvars 'oci_budget_budget.monthly' '<OCID бюджету>'`
   - `tofu import -var-file=env/production.tfvars 'oci_budget_alert_rule.rules["actual_1"]' 'budgets/<OCID бюджету>/alertRules/<OCID правила>'` (правило `alertrule20261210134740`, ACTUAL 1 %)
   - `… 'oci_budget_alert_rule.rules["forecast_100"]' 'budgets/<OCID бюджету>/alertRules/<OCID правила>'` (`alertrule20261106133149`, FORECAST 100 %)
   - `… 'oci_budget_alert_rule.rules["forecast_50"]' 'budgets/<OCID бюджету>/alertRules/<OCID правила>'` (`alertrule20261106133111`, FORECAST 50 %)
   - `tofu import -var-file=env/production.tfvars 'oci_limits_quota.always_free_only' '<OCID квоти>'`
   Лапки навколо адреси з `["…"]` обов'язкові. OCID не клади в чат, PR чи репозиторій.
6. **План.** `tofu plan -var-file=env/production.tfvars`. Очікується: **створення** `oci_identity_dynamic_group.server`, `oci_identity_policy.server`, `oci_identity_policy.services` і `oci_artifacts_container_repository.api`; **без змін** для імпортованих. Будь-який `replace`/`destroy` або зміна імпортованого — стоп, напиши ведучому.
7. **Застосування.** `tofu apply -var-file=env/production.tfvars`. Потім закрий оболонку (змінні S3 і ключ-фраза зникнуть) і виконай крок 3 розділу «Порядок» (PR зі зміною `owner_iam_applied` на `true`).

Наступні зміни цього кореня: PR з кодом, після злиття власник повторює кроки 4, 6 і 7 (`init` один раз на комп'ютер).

**Право сервера на відро файлів (#2257):** застосуй цей корінь сам; `plan` має показати зміну на місці `oci_identity_policy.server`, де в `statements` рядок `manage objects … target.bucket.name = '…-files'` без умови на дозволи замінено на той самий з `any {request.permission = …}` (`OBJECT_CREATE`, `OBJECT_INSPECT`, `OBJECT_READ`); `replace` чи `destroy` — стоп. Інші ще не застосовані зміни цього кореня `plan` покаже окремо.

## Сховище образу API

`registry.tf` створює одне приватне сховище `willowsum-production/api` (без незмінних тегів: Oracle їх не підтримує); CI права створювати сховища не має. На вже застосованому корені наступний `plan` покаже його **створення** (`oci_artifacts_container_repository.api`); `replace` чи `destroy` — стоп. Решта кроків реєстру (середовище GitHub `registry`, користувач пуша, `registry_push_group`, змінні репозиторію) — [browser-task-16](browser-tasks/16-oci-registry.md).

## Ключ S3 застосунку: окремий користувач (#2257)

Застосунок ходить у відро файлів ключем `WS_S3_ACCESS_KEY_ID` з `api.env`; хто захопить сервер, отримає права його користувача. Тому ключ має належати лише окремому користувачу без права видаляти старі версії файлів. Зроби це **до** появи ключа на сервері.

1. У `secrets.auto.tfvars` додай `files_app_user_email`: твоя адреса, якої не має жоден інший користувач OCI (наприклад, псевдонім скриньки); домен ідентичності вимагає її для кожного користувача.
2. `plan` (крок 6 вище) має показати **лише створення** п'яти ресурсів:
   - `oci_identity_user.files_app`
   - `oci_identity_user_capabilities_management.files_app`
   - `oci_identity_group.files_app`
   - `oci_identity_user_group_membership.files_app`
   - `oci_identity_policy.files_app`

   Інші ще не застосовані зміни цього кореня `plan` покаже окремо. `replace` чи `destroy` — стоп. Далі `apply` (крок 7).
3. **Ключ (консоль, вручну).** Identity & Security → Domains → Default → Users → `willowsum-production-files-app`.
   - Спершу Edit user capabilities: увімкнено має бути лише **Customer secret keys**; решту (Local password, API keys, Auth token, SMTP credentials, OAuth 2.0 client credentials, Database passwords) вимкни. Якщо прийде лист активації, пароль не задавай.
   - Далі Customer secret keys → Generate secret key, назва `willowsum-files-app`.
   - OpenTofu ключа не створює, щоб секрет не потрапив у стан. Секрет показують один раз: скопіюй його одразу в менеджер паролів.
4. **Куди.** На сервері, `sudoedit /opt/willowsum/app/api.env`: `WS_S3_ACCESS_KEY_ID=<Access key зі списку ключів>` і `WS_S3_SECRET_ACCESS_KEY=<секрет>`, без лапок. Потрібні також `WS_S3_ENDPOINT=https://<простір імен>.compat.objectstorage.eu-madrid-3.oraclecloud.com`, `WS_S3_REGION=eu-madrid-3`, `WS_S3_BUCKET=willowsum-production-files` і `WS_FILE_LINK_KEY`. Потім запусти доставку ще раз.
   - `<простір імен>` — output `object_storage_namespace` коду `infra/start` (те саме значення, що `WS_BACKUP_NAMESPACE` у `/etc/willowsum/backup.env`).
   - `WS_FILE_LINK_KEY`: якщо рядок уже є, не міняй; якщо немає, значення дає `openssl rand -base64 32`.

Ключ будь-якого іншого користувача (зокрема твій особистий, `willowsum-ci`, `willowsum-state`, `willowsum-state-owner`) в `api.env` не став: його права ширші або інші. Інших користувачів у групу `willowsum-production-files-app` не додавай.

Якщо такий ключ уже стоїть: перед кроком 4 збережи старі `WS_S3_ACCESS_KEY_ID` і `WS_S3_SECRET_ACCESS_KEY` у менеджері паролів; далі виконай кроки 1–4, дочекайся `result=ok`, завантаж у застосунку пробний файл і видали його, і лише тоді видали старий ключ у консолі. Не вийшло — поверни старі значення в `api.env` і запусти доставку ще раз.

## Зарезервована адреса сервера (C3)

`infra/start-owner/network.tf` додає зарезервовану публічну адресу до основної приватної адреси ручного сервера (лише пошук, сервер не керується). Перед `apply` треба прибрати тимчасову адресу; кроки, очікуваний `plan` (одне створення) і відкат — у [server-base.md](server-base.md) §1. Змінна `server_compartment_ocid` потрібна лише якщо сервер не в кореневому compartment.

## Що не робити

- Не запускати цей корінь із CI і не додавати його в `infra.yml`; не давати CI `manage policies` чи будь-який доступ до відра `willowsum-tofu-state-owner`; не використовувати для нього ключ `willowsum-state` чи особистий ключ адміністратора.
- Не набирати ключі S3 і ключ-фразу в командному рядку (лише `read -rs`); не класти ключі S3, ключ-фразу, OCID сервера та адресу пошти в чат, issue, PR чи репозиторій.
- Не імпортувати й не змінювати сервер, його мережу чи список безпеки (Q-064 = в).
- Змінні середовища `production` `OCI_SERVER_OCID` і `OCI_BUDGET_ALERT_RECIPIENTS` (browser-task-05) CI більше не читає; їх можна видалити з налаштувань середовища (не обов'язково, секретів це не стосується; рівно два секрети лишаються).
