# Завдання для локальної сесії Claude з браузером: відро стану власника і окремий користувач

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

**Рішення власника (2026-12-10):** схвалено «все як радиш, зливай після підтвердження»: (1а) стан власницького кореня `infra/start-owner` лежить в окремому відрі, до якого CI не має доступу; (2а) доступ до нього має окремий користувач `willowsum-state-owner` лише з правами на це відро, а не особистий ключ адміністратора. Відро створює власник (ця сесія за його дорученням), ніколи CI.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора та сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся і проси власника лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md) і [05](05-oci-vault-state-passphrase.md): регіон `eu-madrid-3`; namespace Object Storage `axpdlp0dnaa8`; compartment `willowsum-production` (`ocid1.compartment.oc1..aaaaaaaaavgg34znbc4tpg4sgrylxoew4tqrvdk5kesr5mv7pqrhjcqgrxhq`); відро стану CI `willowsum-tofu-state`, користувач і група `willowsum-state` і `willowsum-ci` для CI; політики `willowsum-ci-access` і `willowsum-state-access` у кореневому compartment. **Їх не змінюй, окрім одного оператора в кроці 5.**
- Для чого це: [`docs/ops/owner-infra-apply.md`](../owner-infra-apply.md) (власник сам застосовує `infra/start-owner` зі свого комп'ютера), перелік інтеграцій [`docs/ops/integrations.md`](../integrations.md), вимоги [CICD-07](../../requirements/cicd/CICD-07.md), [CICD-12](../../requirements/cicd/CICD-12.md).

## Мета

Наприкінці існують: приватне відро `willowsum-tofu-state-owner` з версіями; користувач і група `willowsum-state-owner` (лише ключі customer secret); політика `willowsum-state-owner-access` з двома операторами лише на це відро; customer secret key, секрет якого лежить **лише** в менеджері паролів власника; оператор CI-політики `manage buckets` виключає й це відро.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів чи ключ-фраз у чаті, звіті, файлах, GitHub або будь-де ще. Секрет ключа показується консоллю один раз: його копіює власник **сам** у менеджер паролів. Ти його не бачиш і не читаєш: до «готово» не роби знімків екрана й не читай сторінки.
- Не додавай цей ключ чи користувача в GitHub, у середовище `production` чи будь-який секрет CI. CI не має доступу до цього відра.
- Без платежів, без зміни тарифу; лише безкоштовні можливості. Юридичні умови приймає власник.
- Не видавай групі `willowsum-state-owner` жодних прав, крім двох операторів з кроку 4; не додавай користувача в інші групи; не використовуй особистий ключ адміністратора.
- Не змінюй і не видаляй нічого іншого (сервер `willowsum`, відро `willowsum-tofu-state`, інші політики, користувачів, секрети).
- Якщо інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Відкрий https://cloud.oracle.com і перевір, що ти в орендатора власника, регіон **Spain Central (Madrid)** (`eu-madrid-3`). Немає входу — **ЗУПИНКА** (вхід і MFA робить власник).

### Крок 1. Відро

1. Storage → Object Storage & Archive Storage → у compartment `willowsum-production` → Create Bucket.
2. Name: `willowsum-tofu-state-owner`. Storage tier: Standard. **Enable Object Versioning**: так. Encryption: ключі, якими керує Oracle. Visibility: приватне (за замовчуванням, не змінюй). Без публічного доступу і pre-authenticated запитів. Create.
3. Скасування: відро видаляється лише порожнім.

### Крок 2. Користувач

Domains → Default → Users → Create user `willowsum-state-owner` (без пароля, без API-ключів; усі можливості вимкни, залиш лише **Customer secret keys**). Це **інший** користувач, ніж `willowsum-ci` і `willowsum-state`.

### Крок 3. Група

Domains → Default → User management → Groups → Create group `willowsum-state-owner`; додай до неї користувача `willowsum-state-owner`.

### Крок 4. Політика

Identity & Security → Policies → у кореневому compartment → Create Policy `willowsum-state-owner-access` рівно з двома операторами:

| № | Оператор | Навіщо |
|---|---|---|
| 1 | `Allow group 'Default'/'willowsum-state-owner' to manage objects in compartment willowsum-production where target.bucket.name = 'willowsum-tofu-state-owner'` | читати, писати, видаляти й перелічувати версії файлів стану лише в цьому відрі |
| 2 | `Allow group 'Default'/'willowsum-state-owner' to read buckets in compartment willowsum-production where target.bucket.name = 'willowsum-tofu-state-owner'` | бекенд `s3` перевіряє, що відро існує |

Перевірка: два оператори, назви без помилок. Скасування: Delete політику.

### Крок 5. Виключити відро з політики CI

Політика `willowsum-ci-access` → Edit Policy Statements → оператор 4 (`manage buckets`) заміни на:
`Allow group 'Default'/'willowsum-ci' to manage buckets in compartment willowsum-production where all {target.bucket.name != 'willowsum-tofu-state', target.bucket.name != 'willowsum-tofu-state-owner'}`
Інших операторів не чіпай. Перевір, що оператор 1 (читання) лишився з `request.permission != 'OBJECT_READ'`, тож CI не читає й вмісту цього відра.

### Крок 6. Ключ — ЗУПИНКА, робить власник

Користувач `willowsum-state-owner` → Customer secret keys → Generate secret key, Name `willowsum-tofu-state-owner`. Попроси власника: «Скопіюй секрет кнопкою одразу в менеджер паролів (разом із Access key зі списку), закрий діалог і напиши “готово”. У чат і в GitHub нічого не вставляй». До «готово» не роби знімків і не читай сторінки.

### Крок 7. Звіт власнику

Не вставляй секретів. Нічого не вигадуй: чого не перевірено — «не перевірено».

## Звіт власнику

```
browser-task-06 виконано / частково (на якому кроці зупинилось: <…>).
Відро willowsum-tofu-state-owner: OCID <…>, namespace <…>, приватне, версії ввімкнені — так/ні.
Користувач і група willowsum-state-owner: створені — так/ні; політика willowsum-state-owner-access (2 оператори) — так/ні.
Політика willowsum-ci-access: оператор 4 виключає обидва відра стану — так/ні.
Ключ willowsum-tofu-state-owner створено, секрет у менеджері паролів власника (не в чаті) — так/ні.
Непідтверджене: <…>.
```
за skill `browser-task` (`.claude/skills/browser-task/SKILL.md`).
