# Завдання для локальної сесії Claude з браузером: Vault і ключ-фраза стану OpenTofu

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

**Рішення власника (2026-12-10):** схвалено — Q-066 а′: у середовищі GitHub `production` лише два вузькі секрети (`OCI_EXCHANGE_CLIENT_SECRET`, `OCI_STATE_SECRET_KEY`). Ключ-фраза шифрування стану OpenTofu живе в **OCI Vault** і читається одним вузьким оператором політики `read secret-bundles`, обмеженим цим одним секретом. У GitHub вона не потрапляє. Q-064 в: сервер лишається ручним, IaC знає його за OCID.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора та сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся і проси власника лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md) (звіт власника 2026-12-10): регіон `eu-madrid-3`; namespace Object Storage `axpdlp0dnaa8`; compartment `willowsum-production` (`ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq`); користувач і група `willowsum-ci` (усі можливості вимкнені); застосунок `willowsum-github-exchange`; довіра до GitHub з правилом `sub eq repo:minakovval@228886988/Willowsum@1442070009:environment:production`; політики `willowsum-ci-access` (5 операторів) і `willowsum-state-access` (2) у кореневому compartment; відро `willowsum-tofu-state` (приватне, з версіями, ключ керує Oracle); користувач і група `willowsum-state`; середовище GitHub `production` (рецензент `minakovval`, лише гілка `main`) із секретами `OCI_EXCHANGE_CLIENT_SECRET`, `OCI_STATE_SECRET_KEY` і змінними `OCI_EXCHANGE_CLIENT_ID`, `OCI_STATE_ACCESS_KEY`.
- Vault і секрету з ключ-фразою **ще немає**: у задачі 04 такого кроку не було.
- Vault створюється **вручну і поза IaC**: конвеєр потребує ключ-фрази, щоб узагалі відкрити стан, тож вона не може залежати від ресурсу, який сам лежить у цьому стані. Сховище `willowsum-production-vault` з `kms.tf` (ключі HSM) створить IaC пізніше; це інше сховище.
- Чому програмні ключі (Protection mode: Software), а не HSM: безкоштовний ліміт ключів HSM (20 версій на орендатора, за довідкою Oracle; **перевір**) уже частково призначений двом ключам з `kms.tf` і майбутнім ротаціям; програмні ключі не мають такого ліміту і безкоштовні. Для обгортання одного секрету цього достатньо. Якщо консоль показує інші умови — ЗУПИНКА і запиши факт.
- Вимоги [CICD-07](../../requirements/cicd/CICD-07.md), [CICD-12](../../requirements/cicd/CICD-12.md); картка [`release-cloud.md`](../../plans/release-cloud.md), рядок C2; перелік інтеграцій [`docs/ops/integrations.md`](../integrations.md).

## Мета

Наприкінці існують: Vault `willowsum-bootstrap-vault` у compartment `willowsum-production` (тип Default, не віртуальний приватний), головний ключ `willowsum-bootstrap-key` (програмний, AES-256), секрет `willowsum-tofu-state-passphrase` зі згенерованою ключ-фразою; шостий оператор політики `willowsum-ci-access`, що дозволяє групі `willowsum-ci` читати лише цей секрет; у середовищі GitHub `production` додано **змінні** (не секрети) з адресами. Секретів у `production` лишається рівно два.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів чи ключ-фрази в чаті, звіті, файлах, GitHub або будь-де ще. Ключ-фразу генерує сама хмара в Cloud Shell і одразу записує в секрет; вона нікуди не виводиться. Ти її **не бачиш**: не відкривай вміст секрету («View secret contents»), не роби знімків екрана Cloud Shell, поки відкрито вміст.
- Без платежів, без зміни тарифу; лише безкоштовні можливості. Якщо щось вимагає оплати (наприклад, віртуальний приватний Vault) — ЗУПИНКА.
- Юридичні умови приймає власник, не ти — ЗУПИНКА.
- Не змінюй і не видаляй нічого іншого: сервер `willowsum`, політики (окрім додавання одного оператора до `willowsum-ci-access`), користувачів, секрети GitHub.
- Не додавай секретів у GitHub. Лише змінні, як у кроці 5.
- Не додавай групі `willowsum-ci` жодного оператора, крім записаного в кроці 4.
- Якщо інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Відкрий https://cloud.oracle.com і перевір, що ти в орендатора власника, регіон **Spain Central (Madrid)** (`eu-madrid-3`). Немає входу — **ЗУПИНКА** (вхід і MFA робить власник).

### Крок 1. Vault

1. Identity & Security → **Vault** → у compartment `willowsum-production` → Create Vault.
2. Name: `willowsum-bootstrap-vault`. **Не** став галочку «Make it a virtual private vault» (він платний). Create.
3. Дочекайся стану Active. Запиши для звіту OCID Vault.
4. Скасування: Vault → Schedule deletion (мінімум 7 днів); нічого не видаляй без власника.

### Крок 2. Головний ключ

1. У цьому Vault → Master Encryption Keys → Create Key.
2. Compartment `willowsum-production`; Name `willowsum-bootstrap-key`; **Protection Mode: Software**; Key Shape: Algorithm **AES**, Length **256 bits**. Create. Active. Запиши OCID ключа.

### Крок 3. Секрет із ключ-фразою (Cloud Shell)

Відкрий OCI Cloud Shell (іконка `>_`). Підстав у команду OCID Vault і ключа з кроків 1–2 та виконай **як є** (ключ-фраза — 48 випадкових символів, створюється всередині команди, не друкується і не потрапляє в історію як значення):

```
oci vault secret create-base64 \
  --compartment-id ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq \
  --vault-id <VAULT_OCID> --key-id <KEY_OCID> \
  --secret-name willowsum-tofu-state-passphrase \
  --description "OpenTofu state passphrase (CICD-12, release cloud C2)" \
  --secret-content-content "$(openssl rand -base64 36 | tr -d '\n' | base64 -w0)" \
  --secret-content-name passphrase-v1 --secret-content-stage CURRENT \
  --query 'data.id' --raw-output
```

Команда друкує лише OCID секрету (це адреса, не секрет). Запиши його для звіту. Якщо назва параметра відхилена — виправ за повідомленням CLI, не друкуючи значення. Перевір у консолі: секрет Active, одна версія (CURRENT). **Не** відкривай вміст.

**ЗУПИНКА (за бажанням власника, рекомендовано) — копія ключ-фрази.** Без ключ-фрази стан не відкрити. Попроси власника: «Якщо хочеш мати копію в менеджері паролів: у Cloud Shell виконай сам команду, яку покаже тобі документ `infra/start/README.md` («Стан», копія ключ-фрази), скопіюй результат у менеджер паролів і напиши “готово”». Сам цього не роби, не читай екран і не роби знімків до «готово».

### Крок 4. Один вузький оператор політики

1. Identity & Security → Policies → у compartment **root** → політика `willowsum-ci-access` → Edit Policy Statements → Add Statement (шостий; решту п'яти не чіпай):

```
Allow group 'Default'/'willowsum-ci' to read secret-bundles in compartment willowsum-production where target.secret.id = '<SECRET_OCID>'
```

2. Підстав OCID секрету з кроку 3. Інших операторів не додавай. Оператор 1 цієї політики свідомо виключає `SECRET_BUNDLE_READ`; цей шостий єдиний, що дає читання вмісту, і лише для цього секрету.
3. Перевірка: у політиці рівно 6 операторів; у шостому OCID секрету, а не `any-user` чи ширше. Скасування: Edit Policy Statements → видали шостий.

### Крок 5. Змінні середовища `production` (не секрети)

https://github.com/minakovval/Willowsum/settings/environments → `production` → **Environment variables** → Add. Це адреси, не секрети; секретів не додавай.

| Змінна | Значення |
| --- | --- |
| `OCI_STATE_PASSPHRASE_SECRET_ID` | OCID секрету з кроку 3 |
| `OCI_TENANCY_OCID` | OCID орендатора (Profile → Tenancy) |
| `OCI_SERVER_OCID` (з C2b CI не читає: потрібна лише власницькому кореню `infra/start-owner`) | OCID сервера `willowsum` (Compute → Instances → `willowsum`; лише читаєш, сервер не чіпаєш) |
| `OCI_BUDGET_ALERT_RECIPIENTS` (з C2b CI не читає, див. вище) | **ЗУПИНКА:** адресу пошти для бюджетних сповіщень вписує власник сам (це персональна адреса: не пиши її в чат і звіт) |

Перевірка: у `production` рівно два секрети (`OCI_EXCHANGE_CLIENT_SECRET`, `OCI_STATE_SECRET_KEY`) і шість змінних (дві з задачі 04 і чотири ці).

### Крок 6. Звіт власнику

Збери результати з нотаток. Нічого не вигадуй: що не перевірено — «не перевірено».

## Звіт власнику

Передай власнику цей блок, заповнивши пропуски (без секретів і без адреси пошти); він вставить його в сесію ведучого:

```
browser-task-05 виконано / частково (на якому кроці зупинилось: <…>).
Vault willowsum-bootstrap-vault: OCID <ocid1.vault…>, тип Default, Active.
Ключ willowsum-bootstrap-key: OCID <ocid1.key…>, режим Software, AES-256, Active.
Секрет willowsum-tofu-state-passphrase: OCID <ocid1.vaultsecret…>, Active, версій <N>; вміст не відкривався: так.
Політика willowsum-ci-access: операторів <6>; шостий читає лише цей секрет (OCID збігається): так/ні.
Змінні production додано: OCI_STATE_PASSPHRASE_SECRET_ID, OCI_TENANCY_OCID, OCI_SERVER_OCID, OCI_BUDGET_ALERT_RECIPIENTS — так/ні; секретів у production рівно два — так/ні.
Умови безкоштовного рівня Vault (ліміти, повідомлення консолі): <як показала консоль або «не перевірено»>.
Копія ключ-фрази власником у менеджері паролів: зроблено / відкладено.
Що не вдалося або неясно: <список або «немає»>.
Нічого зайвого не змінено: так. Секрети в чат, файли чи звіт не потрапили: так.
```
