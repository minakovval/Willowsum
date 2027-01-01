# Власник: увімкнути щотижневу перевірку відновлення (сервер, за своїм таймером)

**Створено:** 2026-12-20 · **Оновлено:** 2027-01-01

**Дозвіл власника:** зміна налаштувань production потребує його схвалення ([deploy](../../../.claude/skills/deploy/SKILL.md) §3). Кроки 2–5 (сервер, `tofu apply`) робить лише власник.

**Причина:** [CICD-07@cloud](../../requirements/cicd/CICD-07.cloud.md) FR 3; рішення власника 2027-01-01 «Сервер сам, за таймером» ([журнал](../../decisions/log/2027-01-01-restore-drill-timer.md)). Середовище GitHub `restore-drill`, окремий принципал перевірки, Run Command і змінна `OCI_DRILL_ENABLED` більше не потрібні.

## Хто що робить

Ти — локальна сесія Claude з браузером власника: лише крок 1 (GitHub) і перевірка з кроку 6 (консоль і GitHub). Команди на сервері й `tofu apply` виконує власник. Жодних ключів, паролів, адрес чи OCID у чаті, файлах і коментарях.

## Кроки

1. **Образ перевірки** (кроки в [README копій](../../../infra/server/backup/README.md), «Drill image»): змінні репозиторію `WS_DRILL_BASE_IMAGE` і `DRILL_IMAGE_BUILD_ENABLED` = `true`, запуск `drill-image` вручну з `main`, рядок `WS_DRILL_IMAGE=…@sha256:…` з підсумку запуску. Після цього видали `DRILL_IMAGE_BUILD_ENABLED`.
2. **(Власник, сервер)** додай цей рядок у `/etc/willowsum/backup.env`.
3. **(Власник, сервер)** онови теку `willowsum-server` з `main` і виконай `sudo bash willowsum-server/backup/setup-backup.sh`: він ставить таймер і прибирає старе правило `sudoers` для `ocarun`.
4. **(Власник, сервер)** запусти перевірку раз вручну: `sudo systemctl start willowsum-restore-drill.service` (команда чекає кінця запуску).
5. **(Власник)** `tofu apply` в `infra/start-owner`: очікуване — update in-place `oci_identity_policy.server` (зникає оператор Run Command); `oci_identity_policy.drill` і `run_command_target` — destroy, лише якщо вони були створені; без інших replace і destroy. Рядок `drill_group` із `secrets.auto.tfvars` прибери.
6. **Перевірка результату:** `sudo cat /var/lib/willowsum-restore-drill/last-result` — `result=ok`; `systemctl list-timers willowsum-restore-drill.timer` — наступний запуск у неділю о 04:30 UTC; причина збою — `journalctl -u willowsum-restore-drill`.
7. Якщо старі кроки цього завдання вже виконано: видали середовище GitHub `restore-drill`, користувача `willowsum-drill-svc`, групу `willowsum-drill`, її правило довіри (інші не чіпай) і змінну `OCI_DRILL_ENABLED`.

Вимкнути перевірку: прибрати рядок `WS_DRILL_IMAGE` з `/etc/willowsum/backup.env`.

## Звіт власнику

```
Образ перевірки: рядок WS_DRILL_IMAGE на сервері — так/ні.
Ручний запуск: result=ok — так/ні.
Таймер увімкнено — так/ні.
tofu apply: лише очікувані зміни — так/ні.
```
