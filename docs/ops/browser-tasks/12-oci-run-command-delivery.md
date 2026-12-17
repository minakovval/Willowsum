# Завдання для локальної сесії Claude з браузером: Run Command для доставки на сервер (OCI)

**Створено:** 2026-12-17 · **Оновлено:** 2026-12-17

**Дозвіл власника:** зміна політики доступу CI в production потребує його схвалення ([deploy](../../../.claude/skills/deploy/SKILL.md) §3). Власник, віддаючи тобі цей файл, схвалює саме ці два кроки (рядок `Рішення власника (дата): схвалено …` він записує сам).

**Причина:** [ADR-0016](../../adr/0016-delivery-to-server-without-ssh.md): розгортання нового образу виконує OCI Run Command, а не SSH із CI. Це OW6 плану [wave-9.md](../../plans/wave-9.md).

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту консоль Oracle Cloud (OCI) його орендатора. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-04](04-oci-wif-setup.md) і [08](08-oci-ci-objects-access.md): регіон `eu-madrid-3`; compartment `willowsum-production`; група `willowsum-ci` у домені Default; політика `willowsum-ci-access` у кореневому compartment.
- Один ручний сервер `willowsum` (Ubuntu 24.04 aarch64). Перелік інтеграцій: [integrations.md](../integrations.md).

## Мета

1. На екземплярі `willowsum` увімкнено плагін Run Command в Oracle Cloud Agent.
2. Політика `willowsum-ci-access` дістала оператор(и) на Run Command лише для цього екземпляра.

Більше нічого не змінюється.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах, GitHub чи деінде. Ідентифікатор екземпляра (OCID) і адреса сервера — лише у відповідь власнику в цьому чаті і в поле політики; у файли репозиторію, PR і GitHub їх не вставляй.
- Без платежів, без зміни тарифу; лише безкоштовні можливості. Юридичні умови приймає власник.
- Не видаляй і не змінюй інші оператори, політики, екземпляри, групи.
- Не додавай `manage all-resources`, `manage policies`, `manage instance-family` та права на інші екземпляри чи compartment.
- Нічого не запускай на сервері і не виконуй жодної команди через Run Command: це робить конвеєр пізніше.
- Інтерфейс не такий, як описано, — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Відкрий https://cloud.oracle.com, перевір, що ти в орендатора власника, регіон **Spain Central (Madrid)** (`eu-madrid-3`). Немає входу — **ЗУПИНКА** (вхід і MFA робить власник).

### Крок 1. Плагін Run Command

1. Compute → Instances → у compartment `willowsum-production` (або там, де лежить сервер) відкрий `willowsum` → вкладка Oracle Cloud Agent.
2. Знайди плагін «Compute Instance Run Command». Якщо його немає в списку — **ЗУПИНКА** (Cloud Agent не підтримує його на цьому екземплярі; повідом власника, ADR-0016 тоді змінює вибір на варіант (а)).
3. Перемикач Enabled; дочекайся стану Running (до кількох хвилин, оновлюй сторінку). Інші плагіни не чіпай.
4. Скопіюй OCID екземпляра (кнопка Copy біля OCID у заголовку) для кроку 2.

### Крок 2. Оператори політики

Identity & Security → Policies → у кореневому compartment → `willowsum-ci-access` → Edit Policy Statements → Add Another Statement:

`Allow group 'Default'/'willowsum-ci' to manage instance-agent-command-family in compartment willowsum-production where target.instance.id = '<OCID екземпляра з кроку 1>'`

Підстав OCID замість `<…>` (лапки лишаються одинарні). Якщо перевірка політики відмовляє через `where` (цей тип ресурсу не підтримує змінну), **ЗУПИНКА**: не прибирай `where` самостійно, повідом власника, що потрібне рішення ведучого. Якщо політика приймає оператор, додай ще один — для читання результату:

`Allow group 'Default'/'willowsum-ci' to read instance-agent-command-execution-family in compartment willowsum-production where target.instance.id = '<той самий OCID>'`

Save Changes. Інші оператори не чіпай.

## Звіт власнику

```
Плагін Run Command на екземплярі willowsum: Running — так/ні.
Політика willowsum-ci-access: додано оператор(и) — 1/2/жодного; OCID у звіт не вставляти, лише «підставлено».
Інше, що змінилося: нічого.
```

Скасування: плагін — Disabled; з політики — Delete цих операторів.
