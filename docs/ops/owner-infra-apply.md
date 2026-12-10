# Власник: застосувати «кореневу» частину інфраструктури локально (`infra/start-owner`)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

Рішення власника (2026-12-10): схвалено «все як радиш» … 2 (а) — розділити `infra/start` на два корені в окремому PR C2b до першого `apply` ([#1404](https://github.com/minakovval/Willowsum/pull/1404), [#1413](https://github.com/minakovval/Willowsum/issues/1413)). Журнал: [`2026-12-10-c2b-two-roots.md`](../decisions/log/2026-12-10-c2b-two-roots.md).

**Нічого ще не застосовано до хмари.** Ні `infra/start`, ні `infra/start-owner` ніколи не запускали (`plan`/`apply`/`import`); стану немає, тому переносу ресурсів між станами (`moved`/`removed`) не треба: ресурси просто змінили папку. Цей файл — інструкція на майбутнє; виконує її власник сам, на своєму комп'ютері, у власному терміналі. Браузерна сесія Claude не потрібна: єдиний крок у консолі — ключ S3 власника (крок 1).

## Що де

| Корінь | Що в ньому | Хто застосовує | Стан |
| --- | --- | --- | --- |
| `infra/start` | Vault, ключі, відра (файли, копії) | CI (`willowsum-ci`): `plan` після злиття в `main`, `apply` вручну із двома схваленнями | ключ `start/production.tfstate` |
| `infra/start-owner` | Динамічна група сервера, політики (`willowsum-production-server`, `-services`), бюджет, квота | **власник, локально**; CI його не запускає й не бачить | ключ `owner/production.tfstate` |

Чому так: група `willowsum-ci` навмисно не має `manage policies` і прав на рівні орендатора, тож CI не може застосувати IAM, бюджет і квоту. Тепер вони окремо, і CI не потрібні ні права на політики, ні OCID сервера, ні адреса пошти для сповіщень. Відро стану те саме (`willowsum-tofu-state`, `eu-madrid-3`), ключ стану інший. Стан власницького кореня шифрується **власною** ключ-фразою власника з менеджера паролів (не секретом із Vault, який читає CI), тому CI не може його відкрити.

## Порядок (перший раз)

1. **CI: `infra/start`.** Після злиття C2b у `main` `plan` проходить із схваленням; потім запусти робочий процес `infra` вручну на `main` з `apply = true` (два схвалення). Створяться Vault, обидва ключі та відра копій. Відро файлів і правила життєвого циклу **чекають** (змінна `owner_iam_applied = false`): їм потрібна політика зі кроку 3.
2. **Власник: `infra/start-owner`** (кроки нижче): імпорт бюджету і квоти, створення динамічної групи й політик.
3. **PR:** у `infra/start/env/production.tfvars` змінити `owner_iam_applied` на `true` (рішення власника на злиття); наступні `plan`/`apply` CI додадуть відро файлів і правила.

## Кроки власника

Потрібно: OpenTofu 1.13.2 (так само, як у CI), OCI CLI з профілем `DEFAULT` власника (ключ API; провайдер бере його сам).

1. **Ключ S3 власника.** Консоль OCI → Profile → My profile → Customer secret keys → Generate. Збережи ID ключа і секрет **лише** в менеджер паролів, у чат не вставляй. Це не ключ CI `willowsum-state`; його не використовуй тут. Ключ-фразу стану власницького кореня (щонайменше 32 випадкові символи) теж створи й збережи в менеджері; вона **не** та, що в Vault.
2. **Адреси.** Скопіюй у менеджер: OCID ключів `willowsum-production-master` і `willowsum-production-storage` (консоль → Identity & Security → Key Management → Vaults → `willowsum-production-vault`), OCID орендатора, OCID сервера `willowsum`. Адресу пошти для бюджетних сповіщень вписуєш сам.
3. **Файли (не комітяться, у `.gitignore`).** У `infra/start-owner/`:
   - `cp env/backend.s3.tfbackend.example env/production.s3.tfbackend` і заміни `<environment>` на `production`;
   - `cp env/secrets.tfvars.example secrets.auto.tfvars` і заповни (`tenancy_ocid`, `server_ocid`, `master_key_id`, `storage_key_id`, `budget_alert_recipients`, `state_passphrase`).
4. **Ініціалізація.** Ключі S3 лише у змінних цієї оболонки:
   `export AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…` (з менеджера паролів), далі
   `tofu init -lockfile=readonly -backend-config=env/production.s3.tfbackend`.
5. **Імпорт** (бюджет і квота вже існують, їх імпортують, а не створюють; ID беруться з консолі, формат імпорту за документацією провайдера 9.11.0 для `oci_budget_budget`, `oci_budget_alert_rule`, `oci_limits_quota`):
   `oci_budget_budget.monthly`, `oci_budget_alert_rule.forecast["50"]` і `["100"]`, `oci_limits_quota.always_free_only`. Спершу порівняй `quota_statements` у `env/production.tfvars` з реальним текстом квоти в консолі.
6. **План.** `tofu plan -var-file=env/production.tfvars`. Очікується: **створення** `oci_identity_dynamic_group.server`, `oci_identity_policy.server` і `oci_identity_policy.services`; **без змін** для імпортованих. Будь-який `replace`/`destroy` або зміна імпортованого — стоп, напиши ведучому.
7. **Застосування.** `tofu apply -var-file=env/production.tfvars`. Потім закрий оболонку (змінні S3 зникнуть) і поверни крок 3 зі слів «PR».

Наступні зміни цього кореня: PR з кодом, після злиття власник повторює кроки 4, 6 і 7 (`init` один раз на комп'ютер).

## Що не робити

- Не запускати цей корінь із CI і не додавати його в `infra.yml`; не давати CI `manage policies` чи читання цього стану.
- Не класти ключі S3, ключ-фразу, OCID сервера та адресу пошти в чат, issue, PR чи репозиторій.
- Не імпортувати й не змінювати сервер, його мережу чи список безпеки (Q-064 = в).
- Змінні середовища `production` `OCI_SERVER_OCID` і `OCI_BUDGET_ALERT_RECIPIENTS` (browser-task-05) CI більше не читає; їх можна видалити з налаштувань середовища (не обов'язково, секретів це не стосується; рівно два секрети лишаються).
