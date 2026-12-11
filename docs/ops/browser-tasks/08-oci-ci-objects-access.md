# Завдання для локальної сесії Claude з браузером: два права для CI в Object Storage і перевірка відра файлів

**Створено:** 2026-12-11 · **Оновлено:** 2026-12-11

**Причина:** застосування `infra.yml` у production завершилось помилкою. Політика `willowsum-ci-access` ([browser-task-04](04-oci-wif-setup.md), крок 5) не дає CI двох прав: `use key-delegate` на ключ сховища об'єктів (`infra/start/storage.tf`: відро файлів має `kms_key_id`; OCI відповів 409 «already exists or not authorized») і створення/видалення об'єктів у трьох відрах production (`PutObjectLifecyclePolicy` потребує `OBJECT_CREATE` і `OBJECT_DELETE`; OCI відповів 404 BucketNotFound).

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся лише там, де написано «ЗУПИНКА». З власником говори українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md) і [06](06-oci-owner-state-bucket.md): регіон `eu-madrid-3`; compartment `willowsum-production`; група `willowsum-ci` у домені Default; політика `willowsum-ci-access` у **кореневому** compartment (5 операторів; оператор 4 уже виключає відра стану).
- Ключ сховища об'єктів створює `infra/start/kms.tf` (`oci_kms_key.storage`), його назва в консолі `willowsum-production-storage` (`"${local.name}-storage"`, `local.name` = `willowsum-production`), у Vault `willowsum-production-vault`. Ідентифікатор (OCID) ключа в репозиторії не зберігається.
- Три відра production за `infra/start/storage.tf`: `willowsum-production-files`, `willowsum-production-backups`, `willowsum-production-secrets-backup`. Два останні мають правило утримання 35 днів (`storage.tf`, рядки 61 і 88).
- Перелік інтеграцій: [docs/ops/integrations.md](../integrations.md). Вимоги: [CICD-07](../../requirements/cicd/CICD-07.md), [CICD-12](../../requirements/cicd/CICD-12.md).

## Мета

Політика `willowsum-ci-access` має 7 операторів (5 наявних + 2 нових нижче); відомо, чи існує відро `willowsum-production-files` у якомусь compartment. Більше нічого не змінюється.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах, GitHub або будь-де ще. OCID ключа — не секрет, але в файли репозиторію й у GitHub його теж не записуй: лише в політику в консолі і (за потреби) у відповідь власнику в чаті.
- Без платежів, без зміни тарифу; лише безкоштовні можливості. Юридичні умови приймає власник.
- Не видаляй і не змінюй інші оператори, політики, відра, ключі, користувачів. Не створюй відро `willowsum-production-files`, не видаляй знайдені відра.
- Не додавай `manage policies`, `manage all-resources`, `OBJECT_READ` та інші права, яких тут немає.
- Інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Відкрий https://cloud.oracle.com, перевір, що ти в орендатора власника, регіон **Spain Central (Madrid)** (`eu-madrid-3`). Немає входу — **ЗУПИНКА** (вхід і MFA робить власник).

### Крок 1. OCID ключа сховища

1. Identity & Security → Key Management & Secret Management → Vault → у compartment `willowsum-production` відкрий `willowsum-production-vault`.
2. Master encryption keys → відкрий ключ `willowsum-production-storage` (не `-master`). Поряд з назвою кнопка Copy біля OCID (`ocid1.key.oc1.eu-madrid-3...`). Скопіюй у буфер.
3. Ключа немає у списку — перевір, що вибрано compartment `willowsum-production`, а не корінь. Усе ще немає — **ЗУПИНКА** (ключ створює `infra.yml`; без нього політику не виправити).

### Крок 2. Оператор 6: використання ключа

Identity & Security → Policies → у кореневому compartment → `willowsum-ci-access` → Edit Policy Statements → Add Another Statement:

`Allow group 'Default'/'willowsum-ci' to use key-delegate in compartment willowsum-production where all {target.key.id = '<OCID ключа з кроку 1>', request.permission = 'KEY_ASSOCIATE'}`

Підстав OCID замість `<…>` (лапки лишаються одинарні). Інші оператори не чіпай.

### Крок 3. Оператор 7: об'єкти в трьох відрах

У тій самій політиці додай:

`Allow group 'Default'/'willowsum-ci' to manage objects in compartment willowsum-production where all {any {target.bucket.name = 'willowsum-production-files', target.bucket.name = 'willowsum-production-backups', target.bucket.name = 'willowsum-production-secrets-backup'}, request.operation = 'PutObjectLifecyclePolicy'}`

Save Changes. Так CI не може вантажити чи видаляти об'єкти напряму: права `OBJECT_CREATE` і `OBJECT_DELETE` діють лише в межах операції `PutObjectLifecyclePolicy`.

**Запасний варіант (лише на вимогу власника або ведучого).** Те, що Object Storage виконує `request.operation` в умові політики, на живому орендарі не перевірено. Якщо після повторного `apply` `PutObjectLifecyclePolicy` знову дає 404, сесія власника замінює оператор 7 на поточний текст, з умовою за правами:

`Allow group 'Default'/'willowsum-ci' to manage objects in compartment willowsum-production where all {any {target.bucket.name = 'willowsum-production-files', target.bucket.name = 'willowsum-production-backups', target.bucket.name = 'willowsum-production-secrets-backup'}, any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_DELETE'}}`

Сама ти цю заміну не робиш: лише коли власник або ведучий напише, що 404 лишився.

Перевір: рівно 7 операторів, без позначок про помилки синтаксису; оператор 1 лишився з `request.permission != 'OBJECT_READ'`; відра стану в операторі 7 не названі.

**Примітка про утримання.** `OBJECT_DELETE` у відрах `willowsum-production-backups` і `willowsum-production-secrets-backup` обмежене правилами утримання на 35 днів (`storage.tf`): об'єкт молодший за 35 днів видалити не можна навіть з цим правом. Так і має бути; правило не змінюй.

### Крок 4. Чи існує відро `willowsum-production-files`

Лише читання, нічого не створюй і не видаляй. Для **кожного** compartment (корінь, `willowsum-production` і всі інші, які бачиш; у списку увімкни вкладені, Storage → Object Storage & Archive Storage → Buckets → змінюй compartment) перевір, чи є відро з назвою `willowsum-production-files`. Для знайденого запиши: compartment, дата створення, Visibility, версії (так/ні), ключ шифрування (Oracle/ключ клієнта), кількість об'єктів — якщо видно без відкриття вмісту. Не знайдено ніде — так і напиши. Також запиши, чи існують `willowsum-production-backups` і `willowsum-production-secrets-backup` і в якому compartment.

### Крок 5. Звіт власнику

Не вставляй секретів. Нічого не вигадуй: чого не перевірено — «не перевірено».

## Що буде далі

Повторно `infra.yml` запускає ведучий сам: середовище `production` більше не потребує ручного схвалення ([рішення власника 2026-12-11](../../decisions/log/2026-12-11-production-without-manual-approval.md)). Якщо крок 4 знайшов відро `willowsum-production-files`, власник повідомляє, де саме; тоді ведучий відкриває окремий PR з блоком `import` замість повторного `apply`.

## Звіт власнику

```
browser-task-08 виконано / частково (на якому кроці зупинилось: <…>).
Політика willowsum-ci-access: 7 операторів, оператор 6 (use key-delegate на ключ willowsum-production-storage, лише KEY_ASSOCIATE) і оператор 7 (об'єкти в трьох відрах лише для PutObjectLifecyclePolicy) додані — так/ні.
Відро willowsum-production-files: існує — так/ні; якщо так: compartment <…>, створене <…>, Visibility <…>, версії <…>, шифрування <…>, об'єктів <…>.
Відра willowsum-production-backups і willowsum-production-secrets-backup: існують — так/ні; compartment <…>.
Непідтверджене: <…>.
```
