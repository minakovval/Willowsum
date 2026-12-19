# Власник: основа сервера (адреса, Docker, автооновлення безпеки, проксі з TLS і HSTS)

**Створено:** 2026-12-11 · **Оновлено:** 2026-12-19 (C5c: крок доставки в `setup.sh`)

Реліз cloud, рядок C3 ([план](../plans/release-cloud.md)); вимоги [NFR-01](../requirements/nfr/NFR-01.md) п. 1, 20, [CICD-07](../requirements/cicd/CICD-07.md) п. 1, 8. Рішення власника, що діють: сервер лишається ручним (Q-064 «в»), сервер один, staging немає (Q-068 «а»), SSH на порту 22 лишається відкритим, лише за ключем (2026-12-10 «в»). Журнал: [`2026-12-11-c3-server-base.md`](../decisions/log/2026-12-11-c3-server-base.md).

Що робить цей документ: власник **сам**, у своєму терміналі й своєму сеансі SSH, ставить на наявний сервер Docker, автооновлення безпеки й зворотний проксі Caddy (сертифікат від Let's Encrypt отримується і поновлюється автоматично, HSTS на рік). Застосунку ще немає (рядок C5): проксі показує сторінку-заглушку і `/healthz`. У цих кроках **немає секретів**: ні токенів, ні ключів, ні паролів; у чат, PR і репозиторій нічого з адрес не вставляй.

Файли в репозиторії: [`infra/server/`](../../infra/server/) (`setup.sh`, `compose.yaml`, `Caddyfile`, `placeholder/`) і код адреси в [`infra/start-owner/network.tf`](../../infra/start-owner/network.tf). Код **не створює, не змінює і не замінює сервер**: він лише знаходить його основну приватну адресу (читання) і прикріплює до неї зарезервовану публічну; `metadata`, `user_data`, диск і security list не торкаються.

## Порядок

| № | Що | Де |
| ---: | --- | --- |
| 1 | Зарезервована публічна адреса | консоль + `infra/start-owner` (твій комп'ютер) |
| 2 | Запис DNS `willowsum.mina.yachts` → ця адреса | [browser-task-09](browser-tasks/09-dns-willowsum-mina-yachts.md) |
| 3 | Основа сервера: `setup.sh` | твій сеанс SSH |
| 4 | Перевірка | твій термінал |

Крок 2 робиться до кроку 3: Caddy просить сертифікат, щойно запуститься, і йому потрібен запис DNS. Якщо запису ще немає, Caddy повторює спроби сам, нічого не ламається; сертифікат з'явиться після появи запису.

## 1. Зарезервована публічна адреса

Тимчасова (ephemeral) адреса сервера пропаде разом із ним, а зарезервована лишається за тобою (безкоштовна, поки прикріплена; при відкріпленій — перевір у консолі ціну перед тим, як залишати її без сервера). До однієї приватної адреси можна прикріпити лише одну публічну, тому тимчасову треба прибрати перед `apply`. **Адреса зміниться один раз, а відкритий сеанс SSH на старій адресі обірветься**: зроби це, коли сервер нічим не зайнятий (застосунку ще немає).

1. Консоль OCI → Compute → Instances → `willowsum` → Attached VNICs → основна VNIC → IPv4 addresses → Edit → Public IP type: **No public IP** → Update. Скасування: той самий екран → Ephemeral public IP (адреса буде новою).
2. У каталозі `infra/start-owner` на своєму комп'ютері (файли й змінні готові за [owner-infra-apply.md](owner-infra-apply.md), кроки 1–4; `init` уже зроблено):
   `tofu plan -var-file=env/production.tfvars`.
   Очікується **рівно одне створення**: `oci_core_public_ip.server`. Нічого не змінюється, не замінюється і не знищується. Будь-який `replace`/`destroy`, зміна чогось іншого або помилка про кількість VNIC — **стоп**, напиши ведучому. Якщо сервер не в кореневому compartment, додай `server_compartment_ocid` (адреса, не секрет) у `secrets.auto.tfvars`.
3. `tofu apply -var-file=env/production.tfvars`, потім `tofu output server_public_ip`: це адреса для запису DNS і SSH. Збережи її в менеджері паролів; у репозиторій, PR і чат не вставляй.
4. Повторний `tofu plan`: «No changes».

Відкат: адреса має `prevent_destroy`; зняти її — лише окремим PR з кодом і після рішення власника (запис DNS тоді теж видаляють). У консолі: Networking → IP management → Reserved public IPs → Unassign; потім у коді PR прибирає ресурс, а локально `tofu state rm oci_core_public_ip.server` (стан не повинен посилатися на неіснуючу адресу). Сервер при цьому лишається без публічної адреси, доки не призначено тимчасову (крок 1, «Скасування»).

## 2. Запис DNS

Дай своїй локальній сесії Claude з браузером файл [browser-task-09](browser-tasks/09-dns-willowsum-mina-yachts.md) і адресу з кроку 1. Дочекайся «готово» і перевір: `dig +short willowsum.mina.yachts` видає адресу з кроку 1.

## 3. Основа сервера

На своєму комп'ютері з копії репозиторію (на сервері GitHub-токена немає і не буде):

```
scp -r infra/server ubuntu@<адреса>:willowsum-server
ssh ubuntu@<адреса>
sudo bash willowsum-server/setup.sh
```

(`ubuntu` — типовий користувач образу Ubuntu 24.04 в OCI; якщо в тебе інший, підстав його.) Скрипт **ідемпотентний**: повторний запуск нічого не змінює, коли все вже так, як треба; його можна запускати знову після кожної зміни файлів у `infra/server/`. Що він робить, по порядку:

1. Ставить Docker Engine і плагін `compose` з офіційного сховища Docker (підписаного), якщо їх ще немає.
2. Ставить `unattended-upgrades`: лише оновлення безпеки Ubuntu (пакети Docker не оновлюються самі), перезавантаження о 03:30 лише коли воно потрібне ядру. Проксі стартує сам (`restart: unless-stopped`).
3. Копіює проксі в `/opt/willowsum/proxy`, перевіряє конфігурацію (`caddy validate`) і запускає `docker compose up -d`. Опубліковані порти лише 80 і 443 (TCP).
4. Доставка (ADR-0016, C5c): ставить сценарій `/opt/willowsum/deploy` (тег і дайджест образу; тягне образ інстанс-принципалом сервера, без секрета реєстру), compose застосунку `/opt/willowsum/app/compose.yaml` (окремий проєкт, застосунок не запускає), правило `sudoers` лише на цей сценарій для `ocarun` і службу `willowsum-imds-guard` (одне вихідне правило: `ocarun` не бачить метаданих екземпляра). Якщо `ocarun` ще немає (плагін Run Command вимкнений), запусти скрипт ще раз після browser-task-12. Перед першою доставкою поклади сам у `/opt/willowsum/app/` (права `0600`, власник root): `release.conf` з рядком `WS_API_REPOSITORY=<регіон>.ocir.io/<простір>/willowsum/api` і `api.env` зі змінними API (C4).
   Після запуску з `ocarun` перевір (рецензія безпеки PR #2055): запит від `ocarun` до метаданих екземпляра (`sudo -u ocarun curl -m3 http://<адреса метаданих>/opc/v2/instance/`, адреса — у `infra/server/imds-guard`) має завершитися помилкою; `sudo -l -U ocarun` показує лише правило доставки; у `id -nG ocarun` немає `docker`.
5. Лише читає: попереджає, якщо вхід SSH за паролем не вимкнений (скрипт його не змінює), і робить пробний запуск автооновлення.

Чого скрипт **не робить**: не чіпає вхідних правил брандмауера (єдине правило — вихідне для `ocarun`, п. 4) і SSH, порт 22 лишається відкритим лише за ключем (твоє рішення «в»), не змінює security list, не читає й не пише жодних секретів.

Відкат (кожен пункт окремо):

- проксі: `cd /opt/willowsum/proxy && sudo docker compose down` (сертифікати лишаються в томі; `down -v` їх видаляє, робити це не треба);
- автооновлення: `sudo rm /etc/apt/apt.conf.d/52willowsum-unattended-upgrades` (повертає типові значення Ubuntu) або `sudo apt-get purge unattended-upgrades`;
- Docker: `sudo apt-get purge docker-ce docker-ce-cli containerd.io docker-compose-plugin`, `sudo rm /etc/apt/sources.list.d/docker.list /etc/apt/keyrings/docker.asc`; дані контейнерів у `/var/lib/docker` видаляй, лише якщо це справді потрібно.

## 4. Перевірка

З твого комп'ютера (адресу підстав у DNS уже готовий запис):

```
curl -sI https://willowsum.mina.yachts/healthz | grep -i strict-transport-security
# очікується: strict-transport-security: max-age=31536000; includeSubDomains
curl -s https://willowsum.mina.yachts/healthz           # ok
curl -sI http://willowsum.mina.yachts/ | head -n1       # 308 (перенаправлення на https)
openssl s_client -connect willowsum.mina.yachts:443 -tls1_1 </dev/null 2>&1 | grep -i "alert\|error"   # TLS 1.1 відхилено
```

Оцінка SSL Labs не нижче A (NFR-01) — [ssllabs.com/ssltest](https://www.ssllabs.com/ssltest/) для `willowsum.mina.yachts`. Гібридний обмін ключами (X25519MLKEM768, NFR-01 п. 20): `openssl s_client -connect willowsum.mina.yachts:443 -groups X25519MLKEM768` (потрібен OpenSSL 3.5+) показує погоджену групу; автоматичний скан TLS у CI — окремий рядок плану.

На сервері: `sudo docker ps` (контейнер `willowsum-caddy` у стані Up), `systemctl list-timers apt-daily-upgrade.timer`, `sudo unattended-upgrade --dry-run`.

Порти: security list не змінювався; ззовні відкриті лише 22, 80, 443. Перевір у консолі (лише читання), що UDP 443 і інших портів немає.

## Що лишається поза цим документом

Запуск доставки з CI, маршрут проксі до застосунку і перемикання (C5c наступна частина, C5d), секрети й ключі на сервері (C4), копії (C6), обмеження порту 22 за адресою власника та інші посилення (Q-067), ключ диска й IMDS v2 (розбіжність 9), скан TLS у CI, ротація й обмеження логів (CICD-07 п. 8: у `compose.yaml` ліміт `10m × 3` для проксі; загальні логи сервера — окремо).
