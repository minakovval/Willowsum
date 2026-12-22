# Власник: основа сервера (адреса, Docker, автооновлення безпеки, проксі з TLS і HSTS)

**Створено:** 2026-12-11 · **Оновлено:** 2026-12-22 (перше розгортання без ручних кроків з базою: `db-logins` у доставці, `db:bootstrap` на сервері файлом, порт 22 — закрити після запуску, #2191; раніше живий журнал стирань: відро, рядки `api.env` і порядок увімкнення, #2166; `worker.env` для воркера, #2190; перше розгортання проходить smoke: команда облікового запису smoke й прапорці, #2197; раніше 2026-12-21: шлях застосунку до PostgreSQL, #2177; метадані закрито контейнеру проксі, версії Docker, образи за дайджестом; раніше 2026-12-20 — C5e частина 3: `smoke.env`, спостереження за 5xx, хук тривоги; раніше C5e частина 1: `smoke.env`, ручний відкат, лише `/health/live` назовні; раніше C5d: мережа застосунку, маршрут проксі, точка відновлення і міграції в доставці)

Реліз cloud, рядок C3 ([план](../plans/release-cloud.md)); вимоги [NFR-01](../requirements/nfr/NFR-01.md) п. 1, 20, [CICD-07](../requirements/cicd/CICD-07.md) п. 1, 8. Рішення власника, що діють: сервер лишається ручним (Q-064 «в»), сервер один, staging немає (Q-068 «а»), SSH на порту 22 — лише за ключем і лише до першого запуску сервера, після нього порт закривають (2026-12-21 «Закрити після запуску», [журнал](../decisions/log/2026-12-21-ssh-port-close-after-launch.md), #2155; раніше 2026-12-10 «в» — лишити відкритим). Журнал: [`2026-12-11-c3-server-base.md`](../decisions/log/2026-12-11-c3-server-base.md).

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

1. Ставить Docker Engine і плагін `compose` з офіційного сховища Docker (підписаного), якщо їх ще немає. Далі перевіряє версії: Docker Engine 28.0 або новіший і Compose 2.33.1 або новіший (потрібні для окремого маршруту проксі, F6). Старіший уже встановлений Docker скрипт не оновлює, а зупиняється з командою оновлення.
2. Ставить `unattended-upgrades`: лише оновлення безпеки Ubuntu (пакети Docker не оновлюються самі), перезавантаження о 03:30 лише коли воно потрібне ядру. Проксі стартує сам (`restart: unless-stopped`).
3. Копіює проксі в `/opt/willowsum/proxy`, створює мережу застосунку `willowsum-app` (спільну для проксі і застосунку) і, якщо його ще немає, маршрут `upstream/active.caddy` (до першого випуску відповідає 503; далі його пише лише сценарій доставки, повторний запуск скрипта його не чіпає), перевіряє конфігурацію (`caddy validate`) і запускає `docker compose up -d`. Опубліковані порти лише 80 і 443 (TCP). Далі створює мережу бази, ставить її брандмауер і, коли PostgreSQL 16 уже є, налаштовує його ([розділ 5](#5-база-даних-для-застосунку)).
4. Доставка (ADR-0016, C5c): ставить сценарій `/opt/willowsum/deploy` (тег і дайджест образу; тягне образ інстанс-принципалом сервера, без секрета реєстру), спільний зі скриптом копій вхід у реєстр `/opt/willowsum/registry-login.sh`, compose застосунку `/opt/willowsum/app/compose.yaml` (окремий проєкт, застосунок не запускає), правило `sudoers` лише на цей сценарій для `ocarun` і службу `willowsum-imds-guard` (два правила: вихідне для `ocarun` і пересланого трафіку моста `ws-proxy` в `DOCKER-USER`; ні `ocarun`, ні контейнер проксі не бачать метаданих екземпляра по HTTP, DNS на порту 53 лишається). Захист метаданих стає ще до запуску проксі, а Docker без нього не стартує (`ExecStartPre`): якщо `imds-guard` не зміг поставити правила, не піднімуться ні проксі, ні застосунок (свідомо: відмова на користь безпеки; причина — `journalctl -u docker`). Якщо `ocarun` ще немає (плагін Run Command вимкнений), запусти скрипт ще раз після browser-task-12. Перед першою доставкою зроби розділ 5 і поклади сам у `/opt/willowsum/app/` (права `0600`, власник root): `release.conf` з рядком `WS_API_REPOSITORY=<регіон>.ocir.io/<простір>/willowsum/api` і `api.env` зі змінними API (C4), а з C5d ще `migrate.env` з рядком `DATABASE_URL=` ролі міграцій (власник бази, не суперкористувач) — нею доставка робить точку відновлення і міграції. `db:bootstrap` (ідемпотентний, [розділ 5](#5-база-даних-для-застосунку), крок 4) дає власникові бази право на `pg_create_restore_point`. Доставка відмовляє, доки архівування WAL вимкнене, жоден сегмент ще не заархівовано або остання спроба невдала (C6a): точка відновлення без архіву нічого не відновлює, тож перша доставка — лише після першого заархівованого сегмента. `WS_TRUSTED_PROXY_HOPS` в `api.env` не став: compose задає слотам API `1` (один проксі, Caddy). З C5e поклади ще `smoke.env` (`0600`, root) — обліковий запис smoke тестового простору, яким доставка після перемикання перевіряє новий випуск: два рядки `WS_SMOKE_EMAIL=` і `WS_SMOKE_PASSWORD=`; обліковий запис має власний тестовий простір з одним відкритим рахунком і жодних справжніх даних: їх створює команда `scripts/smoke-account.ts`, яку доставка запускає після міграцій і після `db-logins` ([розділ 5](#5-база-даних-для-застосунку)); smoke створює в ньому запис 0,01 і видаляє його. Без файла доставка відмовляє. `setup.sh` ставить ще `/opt/willowsum/watch`: протягом 10 хв після випуску він відкочує випуск (`deploy rollback`), якщо відповіді 5xx становлять щонайменше 5 % запитів і щонайменше 5 помилок (рішення власника 2026-12-20); лічильники дає Caddy (`metrics`), перезавантаж проксі після оновлення `Caddyfile`. Необов'язковий хук тривоги — виконуваний файл `/opt/willowsum/app/alert` (root, `0700`): його викликають з одним рядком тексту, коли невдалий випуск нікуди не міг повернутися (проксі відповідає 503), коли автовідкат за 5xx не вдався або спостереження не змогло стартувати; без нього рядок `ALERT:` лишається у виводі Run Command. Ручний відкат — `deploy rollback <тег>`: лише на випуск перед живим (`/opt/willowsum/app/previous`), без міграцій і без відкату схеми; повторний запуск `setup.sh` додає для нього друге правило `sudoers`. Живий слот видно в `/opt/willowsum/proxy/upstream/active.caddy`; файл `slot` C5d більше не потрібен (доставка його прибирає). Назовні через проксі йдуть лише `/v1/*` і `/health/live`.
   Після запуску з `ocarun` перевір (рецензія безпеки PR #2055): запит від `ocarun` до метаданих екземпляра (`sudo -u ocarun curl -m3 http://<адреса метаданих>/opc/v2/instance/`, адреса — у `infra/server/imds-guard`) має завершитися помилкою; `sudo -l -U ocarun` показує лише правило доставки; у `id -nG ocarun` немає `docker`.
5. Лише читає: попереджає, якщо вхід SSH за паролем не вимкнений (скрипт його не змінює), і робить пробний запуск автооновлення.

Чого скрипт **не робить**: не чіпає чужих правил брандмауера (його власні: два правила п. 4, вихідне для `ocarun` і для проксі, та ланцюжок `WILLOWSUM-DB` для порту 5432) і SSH, не змінює security list (порт 22 відкритий, вхід лише за ключем, до першого запуску сервера; після нього порт закривають — твоє рішення 2026-12-21 «Закрити після запуску», [журнал](../decisions/log/2026-12-21-ssh-port-close-after-launch.md); дію веде #2155, скрипт її не виконує; 2026-12-10 відповідь була «лишити як є»), не читає й не пише жодних секретів.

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

## 5. База даних для застосунку

Контейнери застосунку, міграцій і команди smoke дістаються PostgreSQL 16 цього сервера окремим внутрішнім мостом `ws-db` (мережа Docker `willowsum-db`, фіксована підмережа; проксі в ній немає). Шлях закрито трьома замками, усі ставить `setup.sh`:

- PostgreSQL слухає лише localhost і адресу сервера на цьому мості (`conf.d/willowsum-app-network.conf`);
- `pg_hba` (`willowsum_hba.conf`) пускає з цієї підмережі лише ролі застосунку і роль міграцій, лише в базу `willowsum`, лише з `scram-sha-256`;
- брандмауер (`/opt/willowsum/db-guard`, служба `willowsum-db-guard`) відкидає все інше на порт 5432.

Не запускай `netfilter-persistent reload` вручну: він знімає обидва захисти брандмауера (`WILLOWSUM-DB`, без якого застосунок втрачає базу, і правила `imds-guard` проти метаданих екземпляра), тож після нього виконай `sudo systemctl restart netfilter-persistent docker`.

**Без TLS, свідомо:** пакети йдуть від контейнера до цього ж сервера внутрішнім мостом і не потрапляють на мережеву карту; читати міст може лише root сервера, який і так читає базу. Сертифікат довелося б випускати, роздавати контейнерам і поновлювати без виграшу в захисті. Тому compose задає `WS_DB_SSL=false` і адресу `WS_DB_HOST` (вони перемагають `api.env`), а `DATABASE_URL` пишеться без `sslmode`. Якщо база переїде на інший хост, це рішення переглянути.

Порядок першого розгортання (один раз; `setup-backup.sh` і архівація — [README копій](../../infra/server/backup/README.md)):

1. `sudo bash willowsum-server/setup.sh` (розділ 3). Без PostgreSQL він зробить мережу й брандмауер і скаже це в журналі.
2. `sudo apt-get update && sudo apt-get install -y postgresql-16` (Ubuntu 24.04, створює кластер `16/main`), потім **ще раз** `sudo bash willowsum-server/setup.sh`: він налаштує й перезапустить PostgreSQL.
3. Роль міграцій і база (пароль вводиться з клавіатури; візьми новий, `openssl rand -hex 24`):
   ```
   sudo -u postgres psql -c 'CREATE ROLE ws_migrate LOGIN CREATEROLE' -c 'CREATE DATABASE willowsum OWNER ws_migrate'
   sudo -u postgres psql -c '\password ws_migrate'
   ```
4. `db:bootstrap` від суперкористувача — один раз на базу, на сервері, без тунелю й без пароля `postgres`: `psql` від користувача `postgres` через локальний сокет читає файл із теки, яку ти скопіював у розділі 3 (файл згенерований з того самого коду, що й `pnpm db:bootstrap`, усе або нічого; повторний запуск безпечний):
   ```
   sudo -u postgres psql -X -1 -v ON_ERROR_STOP=1 -d willowsum <willowsum-server/db-bootstrap.sql
   ```
5. Копії: `setup-backup.sh`, перший заархівований сегмент WAL (без нього доставка відмовляє).
6. У `/opt/willowsum/app/` (`0600`, root), крім файлів п. 4 розділу 3. У всіх файлах змінних (`api.env`, `migrate.env`, `smoke.env`, `worker.env`) рядки `ІМ'Я=значення` пиши без лапок, `$`, зворотних лапок і косих рисок, без пробілів у назві та по краях значення (пробіли всередині значення, як у `WS_MAIL_FROM`, можна), інакше доставка й ручний відкат відмовлять до будь-яких змін і назвуть файл та номер рядка:
   - `api.env`: `WS_DB_NAME=willowsum` і паролі ролей. Рядки з новими паролями друкує (на своєму комп'ютері, з кореня репозиторію; перенеси у файл, не в чат):
     ```
     node -e 'const k=()=>require("crypto").randomBytes(24).toString("hex"); for (const m of Object.keys(require("./apps/api/module-rules.json").modules)) console.log(`WS_DB_PASSWORD_${m.toUpperCase().replaceAll("-","_")}=${k()}`); for (const n of ["WS_DB_CONTEXT_PASSWORD","WS_DB_PROBE_PASSWORD"]) console.log(n+"="+k())'
     ```
     Значення — без лапок. `WS_ERASURE_ADMIN_URL` сюди **не** клади: `api.env` читають і процеси API та планувальника, а вони з цією змінною не стартують. Її місце — `worker.env`. Несекретні рядки живого журналу стирань `WS_ERASURE_LOG_*` — нижче, «Живий журнал стирань».
   - `worker.env` (`0600`, root; читає лише воркер) — **створюй лише після кроків 1–4 з «Живий журнал стирань» нижче (#2166)**: без журналу стирання не виконується, а воркер лише постійно тримав би пароль власника бази. Тоді: один рядок `WS_ERASURE_ADMIN_URL=postgres://ws_migrate:<пароль>@<адреса моста>:5432/willowsum` — роль міграцій (власник бази з `CREATEROLE`; нею воркер на час одного стирання дає вхід ролям `ws_era_*`), той самий пароль і та сама адреса, що в `migrate.env`, без `sslmode` і без лапок. Створи порожній файл командою `sudo install -m 0600 -o root -g root /dev/null /opt/willowsum/app/worker.env` і впиши рядок редактором (`sudoedit`), щоб пароль не лишився в історії оболонки. Без файлу все стартує, а доставка пише `WARNING: no WS_ERASURE_ADMIN_URL`; з лапками, пробілами чи порожнім значенням доставка відмовить до будь-яких змін. Щоб воркер прочитав новий чи змінений файл, запусти доставку ще раз.
   - `migrate.env`: `DATABASE_URL=postgres://ws_migrate:<пароль>@<адреса моста>:5432/willowsum`; адресу моста показує `sudo docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' willowsum-db`.
7. У `/opt/willowsum/app/smoke.env` (`0600`, root) — окремі адреса й пароль облікового запису smoke (ще ніде не зареєстровані, не твої особисті). Адреса — лише у власному домені, пошту якого отримуєш тільки ти: на неї йдуть листи безпеки й відновлення пароля, тож власник чужої скриньки забрав би цей запис повз `WS_SIGNUP_ALLOWLIST`. Рядки: `WS_SMOKE_EMAIL=` і `WS_SMOKE_PASSWORD=`, пароль не коротший за 12 знаків (`openssl rand -hex 24`), значення без лапок.
8. Перша доставка. Вона сама, по порядку: перевіряє паролі в `api.env` (без рядка для модуля відмовляє до будь-яких змін і називає змінну, не значення), робить міграції, дає новим ролям вхід (`db-logins`; паролі не потрапляють ні в командний рядок, ні в журнали), створює обліковий запис smoke і запускає слот. Наприкінці вона **відмовить на smoke** (`releases.log`: `failed: smoke, nothing to go back to; not served (503)`; це очікувано, прийде й лист тривоги): прапорці ще вимкнені. Міграції, ролі, обліковий запис smoke і `/opt/willowsum/app/.env` уже на місці, проксі відповідає 503.
9. Ідентифікатор тестового простору. Команда нижче повторює створення облікового запису smoke (повторний запуск нічого не змінює) і друкує `smoke account ready: test space <id>`:
    ```
    run() { sudo docker compose --project-name willowsum-app --project-directory /opt/willowsum/app -f /opt/willowsum/app/compose.yaml run --rm --no-deps -T smoke-account "$@"; }
    run scripts/smoke-account.ts
    ```
10. Прапорці, у тому ж терміналі (`run` — з кроку 9); `<id>` — простір із кроку 9, `--actor` — будь-який твій UUID, той самий для всіх чотирьох команд (потрапляє в журнал аудиту):
    ```
    actor=$(cat /proc/sys/kernel/random/uuid)
    run scripts/flags.ts rollout identity.sign-in all --actor "$actor"
    run scripts/flags.ts rollout accounts.manual test --actor "$actor"
    run scripts/flags.ts rollout transactions.manual test --actor "$actor"
    run scripts/flags.ts test-space <id> on --actor "$actor"
    ```
    `identity.sign-in all` відкриває вхід і реєстрацію (на сервері реєстрація лише для адрес із `WS_SIGNUP_ALLOWLIST`); `accounts.manual` і `transactions.manual` на стадії `test` діють тільки в тестових просторах.
11. Запусти ту саму доставку ще раз. Smoke після перемикання входить обліковим записом із `smoke.env`, і доставка має закінчитися `result=ok`.

**Живий журнал стирань (#2166).** Записи про стирання лежать поза базою, у відрі `willowsum-production-erasure-log` (Мадрид): по одному об'єкту на запис, сервер їх лише додає, перелічує й читає, правило зберігання не дає видалити чи змінити запис 34 дні, а правила видалення за строком немає. Копія у Франкфурті з'явиться лише разом із копіями бази (`backup_region_enabled`, Q-065). Без релізу з живим адаптером і без цих налаштувань розгорнутий процес відмовляє закрито, тож «Очистити всі дані» не виконується; локальний файл `WS_ERASURE_LOG_DIR` на сервері не використовується, ні змінну, ні теку не задають. Порядок увімкнення:

1. Відро створює конвеєр `infra` (`infra/start`: після злиття зі схваленням власник запускає `apply`).
2. Власник застосовує `infra/start-owner` локально ([інструкція](owner-infra-apply.md)): у `plan` лише зміна `oci_identity_policy.server` (новий оператор на це відро).
3. У `api.env` (його читають API, воркер і планувальник; секретів тут немає):
   ```
   WS_ERASURE_LOG_NAMESPACE=<простір імен Object Storage>
   WS_ERASURE_LOG_BUCKET=willowsum-production-erasure-log
   WS_ERASURE_LOG_REGION=eu-madrid-3
   ```
   Простір імен — output `object_storage_namespace` коду `infra/start` (те саме значення, що `WS_BACKUP_NAMESPACE` у `/etc/willowsum/backup.env`); назву відра дає output `buckets.erasure_log`. Лише коли ввімкнено копії у Франкфурті (`backup_region_enabled = true` в обох коренях), додай ще `WS_ERASURE_LOG_COPY_BUCKET=willowsum-production-erasure-log-second-region` і `WS_ERASURE_LOG_COPY_REGION=eu-frankfurt-1`; доти цих рядків не пиши. Реліз із живим адаптером (#2262) приймає ці рядки лише в розгорнутому процесі в режимі `live` (`WS_PROVIDER_MODE=live` і `WS_TELEMETRY_ENVIRONMENT=production` в `api.env`); інакше він відхиляє конфігурацію і його процеси не стартують.
4. Повторно запусти `setup.sh` і `setup-backup.sh` (новий сценарій доставки; `worker.env` потрапить у пакет секретів, і його зміна запускатиме новий пакет) і достав реліз, у якому є живий адаптер журналу.
5. Лише після цього створи `worker.env` (рядок вище) і запусти доставку ще раз. Перевірка на тестовому просторі: після «Очистити всі дані» в консолі у відрі з'явилися нові об'єкти, а в журналі воркера немає `data_erasure.log_unavailable`.

Після зміни пароля `ws_migrate` онови `migrate.env` і `worker.env`.

Нова роль модуля з новим випуском: додай її рядок `WS_DB_PASSWORD_<МОДУЛЬ>` в `api.env` і запусти доставку — вхід ролі вона дасть сама; без рядка доставка відмовить до будь-яких змін і назве змінну.

Зміна пароля ролі, яка вже має вхід: зміни `api.env`, `sudo /opt/willowsum/db-logins`, потім доставка. Доставка сама чинних паролів не змінює: доки база не приймає пароль з `api.env`, вона відмовляє до будь-яких змін і каже запустити `db-logins`. Між `db-logins` і кінцем доставки живий випуск ще має старі паролі, тож його нові з'єднання з базою відмовляють. Перевірка: `ss -ltn` показує 5432 лише на localhost і адресі моста; `sudo iptables -S WILLOWSUM-DB`; з `docker run --rm --network willowsum-app <образ застосунку>` порт 5432 сервера не відповідає.

Відкат: `sudo systemctl disable --now willowsum-db-guard && sudo iptables -D INPUT -p tcp --dport 5432 -j WILLOWSUM-DB`; прибери `conf.d/willowsum-app-network.conf`, `willowsum_hba.conf` і рядок `include willowsum_hba.conf` з `/etc/postgresql/16/main`, `sudo systemctl restart postgresql@16-main`; `sudo rm /etc/sysctl.d/60-willowsum-db.conf`; мережу — `sudo docker network rm willowsum-db` після зупинки застосунку.

## Що лишається поза цим документом

Запуск відкату з GitHub і журнал «хто схвалив, PR, ID вимог» (C5e частина 2), секрети й ключі на сервері (C4), копії (C6), закриття порту 22 після першого запуску (рішення власника 2026-12-21, #2155), ключ диска й IMDS v2 (розбіжність 9), скан TLS у CI, ротація й обмеження логів (CICD-07 п. 8: у `compose.yaml` ліміт `10m × 3` для проксі; загальні логи сервера — окремо).

## Образи за дайджестом і як їх оновлювати

Базові образи закріплено тегом і дайджестом індексу (`tag@sha256:…`, у індексі є `linux/arm64`): `caddy` у [`infra/server/compose.yaml`](../../infra/server/compose.yaml) і `node` (обидва `FROM`) у [`apps/api/Dockerfile`](../../apps/api/Dockerfile). Тест `tools/infra-check/test/c14b-review.test.mjs` не пропускає образ без дайджеста. Dependabot і Renovate у репозиторії немає, тож оновлює людина або агент окремим PR: з рев'ю щотижневого релізу проєкту (Caddy, Node 22) або одразу після оголошеної вразливості.

1. `docker buildx imagetools inspect caddy:<новий тег>` (або `node:22-alpine`): рядок `Digest:` — дайджест індексу; у списку `Platform` має бути `linux/arm64`.
2. Замінити тег і дайджест разом (у `Dockerfile` — в обох `FROM` однаково), прочитати release notes.
3. PR, CI, рев'ю безпеки. На сервері новий проксі ставить повторний запуск `setup.sh`; застосунок бере нову базу з наступним випуском.

Образ перевірки відновлення закріплюється окремо (`WS_DRILL_BASE_IMAGE`, [README копій](../../infra/server/backup/README.md)).
