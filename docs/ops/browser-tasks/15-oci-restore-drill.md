# Завдання для локальної сесії Claude з браузером: середовище `restore-drill` і принципал щотижневої перевірки відновлення (OCI, GitHub)

**Створено:** 2026-12-20 · **Оновлено:** 2026-12-31

**Дозвіл власника:** зміна налаштувань production потребує його схвалення ([deploy](../../../.claude/skills/deploy/SKILL.md) §3). Власник, віддаючи тобі цей файл, схвалює саме кроки 1–5. Крок 6 (`tofu apply`) і крок 7 (увімкнення, перший запуск) робить лише власник.

**Причина:** [CICD-07@cloud](../../requirements/cicd/CICD-07.cloud.md) FR 3; рішення власника 2026-12-20 «Читає сам сервер» ([журнал](../../decisions/log/2026-12-20-c7a-drill-access.md)): сервер читає копії сам, OIDC лише запускає Run Command. Робочий процес `restore-drill.yml` і політику `oci_identity_policy.drill` додав C7a, частина 2.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника Willowsum і має відкриту консоль OCI та сторінку GitHub власника. Виконуй кроки по черзі сам; зупиняйся лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Результат [browser-task-14](14-oci-production-deploy.md): застосунок обміну, довіра `willowsum-github-actions` з правилами `production`, `registry`, `production-deploy`; плагін Run Command на сервері. **Якщо 14 не виконано — ЗУПИНКА.**
- Сценарій `/opt/willowsum/restore-drill` на сервері (C7a частина 1; [README копій](../../../infra/server/backup/README.md)).

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах чи коментарях. Ти не бачиш `client_secret`: вставляє його лише власник. OCID і `id` — лише в поля налаштувань і у відповідь власнику в чаті, не у файли, PR чи коментарі.
- Не змінюй і не видаляй інші правила довіри, групи, політики, користувачів, секрети. Групі перевірки не додавай жодних прав у консолі: її політики (`drill` і читання одного сервера `run_command_target`) створює `tofu apply` власника.
- Не запускай робочих процесів і нічого не виконуй через Run Command.
- Не виходить за 2 спроби — ЗУПИНКА.

## Кроки

1. **Середовище** GitHub `restore-drill`: правило гілок розгортання лише `main`, тип **Branch**; без required reviewers.
2. **Секрет і змінні** середовища. **ЗУПИНКА — секрет вставляє власник:** `OCI_EXCHANGE_CLIENT_SECRET` (копія `client_secret` застосунку обміну, те саме значення). Змінні (не секрети): `OCI_REGION`, `OCI_DOMAIN_URL`, `OCI_EXCHANGE_CLIENT_ID` (ті самі, що в `production-deploy`), `OCI_DRILL_COMPARTMENT_ID` (compartment `willowsum-production`), `OCI_DRILL_INSTANCE_ID` (екземпляр `willowsum`). Перевірка: рівно один секрет і п'ять змінних.
3. **Службовий користувач** `willowsum-drill-svc` (як `willowsum-deploy-svc`: без пароля, `serviceUser = true`, усі облікові дані вимкнені).
4. **Група** `willowsum-drill`: учасник лише `willowsum-drill-svc`; він не входить до `willowsum-ci`, `willowsum-deploy` чи групи пуша.
5. **Правило довіри** у наявній довірі `willowsum-github-actions`: додай **один** запис `impersonationServiceUsers` — `rule` = `sub eq "<те саме sub, що в правилі production, із закінченням :environment:restore-drill>"`, `value` = `id` користувача `willowsum-drill-svc`; решту не чіпай. Домен не приймає четвертого правила — ЗУПИНКА з точним повідомленням.
6. **`tofu apply` (лише власник)** в `infra/start-owner`: `drill_group = "'Default'/'willowsum-drill'"` у `secrets.auto.tfvars`; очікуване в `tofu plan`: create `oci_identity_policy.drill` і update in-place `oci_identity_policy.run_command_target` (без `delivery_group` — create), без replace і destroy.
7. **Увімкнення (лише власник):** спершу образ перевірки: змінні репозиторію `WS_DRILL_BASE_IMAGE` і `DRILL_IMAGE_BUILD_ENABLED` = `true`, запуск `drill-image` вручну з `main` (робочий процес сам публікує образ у сховище образу API з міткою `drill-…`), рядок `WS_DRILL_IMAGE=…@sha256:…` з підсумку запуску на сервер (кроки 1–6 у README копій «Drill image»; образ на сервер перевірка завантажує сама), потім змінна репозиторію `OCI_DRILL_ENABLED` = `true`. Перший запуск — вручну (Actions → restore-drill → Run workflow, `main`) і перевірка результату на сервері. Скасування: видалити змінну.

## Звіт власнику

```
Середовище restore-drill: правило лише main — так/ні; секретів 1; змінних 5.
Користувач willowsum-drill-svc: serviceUser — так/ні; облікових даних немає — так/ні.
Група willowsum-drill: учасників 1.
Правило довіри restore-drill: додано — так/ні; інші правила не змінилися — так/ні.
```
