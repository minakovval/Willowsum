# Ранбук відновлення і квартальна репетиція

**Створено:** 2026-12-20 · **Оновлено:** 2026-12-21

Реліз cloud, рядок C7b (NFR-16@cloud FR 7, FR 9–FR 12; CICD-07@cloud FR 3). Виконує **власник**: усі кроки з `sudo` — на
сервері за SSH-ключем власника, усі кроки з `age` — на комп'ютері власника, де є набір відновлення
([recovery-kit.md](recovery-kit.md)). Агент нічого з цього не запускає і значень не знає. Ключ `age` ще не створено
(задача власника OW7), тож до неї ранбук описує, що робити, коли ключ є; жодного значення в цьому файлі немає.
Команди бекапу, папки і файли: [README копій](../../infra/server/backup/README.md).

## Правила для всіх сценаріїв

1. **Спершу перевірка, потім руйнування.** Цільовий час перевіряється командою з кроку 2 до того, як зупинено або
   зачеплено поточну базу (NFR-16 FR 13). Поточну папку даних не видаляють: її **перейменовують** (`mv`) і видаляють
   лише після підписаного протоколу.
2. **Той самий реліз коду, що був до збою** (FR 6). Реліз читають з `/opt/willowsum/app/current` старого сервера або з
   журналу `/opt/willowsum/app/releases.log`; ставлять його `sudo /opt/willowsum/deploy <тег> <дайджест>`, не новіший.
   Оновлення до нового релізу — окремим кроком після відновлення.
3. Секрети (пароль копій, ключ `age`, ключі читання) не вставляти в чат, лист, репозиторій чи файл на сервері; пароль
   копій береться з пакета секретів (крок 3).
4. Час хвилин: початок і кінець кожного кроку записують у протокол
   ([restore-rehearsal-protocol.md](restore-rehearsal-protocol.md)); з нього рахують RPO і RTO.

## Який сценарій

| Що сталося | Сценарій |
| --- | --- |
| Збій сервера чи бази, потрібен останній стан | A, «останній стан» |
| Потрібен стан на конкретний момент (помилка, що зачепила все) | A, «на момент у UTC» |
| Помилково видалено чи пошкоджено частину даних | B, часткове відновлення |
| Сервер чи ключі могли потрапити в чужі руки | C (спершу замінити ключі), далі A на новому сервері на момент до компрометації |
| Плановане навчання щокварталу | D |

## Підготовка (спільна для A–D)

1. **Розшифрувати пакет секретів** (на комп'ютері власника; набір відновлення — з менеджера паролів): завантажити
   найновіший `secrets-package/<час>.tar.age` з відра секретів і виконати
   `age -d -i recovery.key <пакет>.tar.age | tar -x -C <порожня тека>`. Пароль копій — у
   `etc/pgbackrest/conf.d/willowsum-cipher.conf` цієї теки. Теку знищити після відновлення.
2. **Перевірити цільовий час** (на комп'ютері власника; формат `YYYY-MM-DD HH:MM:SS+00`, лише UTC). Команда має вивести
   той самий рядок; будь-що інше — зупинитися, нічого не чіпати:
   `T='2026-12-20 10:15:00+00'; [[ "$T" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}\+00$ ]] && [ "$(date -u -d "$T" '+%Y-%m-%d %H:%M:%S+00')" = "$T" ] && echo ok || echo STOP`
   (значення `T` у прикладі — лише зразок формату). Потрібні `bash` і GNU `date` (Linux або сам сервер: секрету
   команда не має); на macOS `date -d` немає, і команда завжди дає `STOP`. Для «останнього стану» цей крок пропускають.
3. **Вибрати знімок info-файлів** (на сервері, `sudo`; README копій, розділ «Restore»): для моменту `T` — знімок
   `pgbackrest-info/<час>/` одразу після `T`, для останнього стану — найновіший; обирають за `timeCreated` об'єкта, а не за
   назвою, і лише знімок, створений до підозрюваної компрометації.

## A. Відновлення на момент у UTC або останній стан (FR 7)

Де: **на сервері**, від `root` (`sudo -i`); сервер — старий або новий.

0. **Лише новий сервер** (повна втрата), після [server-base.md](server-base.md), яка PostgreSQL не ставить:
   `apt-get update && apt-get install -y postgresql-16` (Ubuntu 24.04; створює кластер `16/main`, без нього
   `setup-backup.sh` зупиняється, а групи `postgres` немає). Потім ще раз `setup.sh` ([server-base.md](server-base.md),
   розділ 5): налаштувань підключення застосунку з `/etc/postgresql/16/main` у копії немає, він ставить їх наново. Ролі,
   їхні паролі й право входу лежать у базі, тож `db-logins` після відновлення не потрібен. **Перевірити на першій репетиції**. Розшифровану теку пакета (підготовка, крок 1) перенести
   з комп'ютера власника: `tar -C <тека> -cf - . | ssh <сервер> 'sudo install -d -m 0700 /root/restore-pkg && sudo tar -x -C /root/restore-pkg'`
   (далі `<тека>` = `/root/restore-pkg`; знищити `rm -rf /root/restore-pkg` разом із текою на комп'ютері). З неї покласти `install -D -o root -g root -m 0644 <тека>/etc/willowsum/backup.env /etc/willowsum/backup.env`
   і `install -D -o root -g postgres -m 0640 <тека>/etc/pgbackrest/conf.d/willowsum-cipher.conf /etc/pgbackrest/conf.d/willowsum-cipher.conf`,
   а файли `<тека>/opt/willowsum/app/{api,migrate,smoke}.env` і `release.conf` — у `/opt/willowsum/app/` (`0600`, root).
   Пароль копій кладуть **до** `setup-backup.sh`: без нього скрипт створить новий, і копій не прочитати. Потім один
   раз `sudo bash setup-backup.sh` з папки `infra/server/backup`: він ставить pgBackRest, rclone і конфігурацію,
   вмикає архівацію WAL і зупиняється з проханням перезапустити PostgreSQL (не перезапускати: це зробить крок 5);
   таймери копій при цьому не вмикаються.
1. Зупинити застосунок, копії і базу: `docker compose -p willowsum-app stop` (у `/opt/willowsum/app`, якщо контейнери
   є), `systemctl stop willowsum-backup-full.timer willowsum-backup-upload.timer willowsum-backup-files.timer willowsum-backup-health.timer willowsum-secrets-package.timer willowsum-secrets-package.path`
   (старий сервер: інакше відправка копій і перевірка стану працюють по репозиторію, який міняється),
   `systemctl stop postgresql@16-main`.
2. Зберегти поточні дані: `mv /var/lib/postgresql/16/main /var/lib/postgresql/16/main.before-restore`, створити нову
   порожню `install -d -o postgres -g postgres -m 0700 /var/lib/postgresql/16/main`. Ніколи не `rm -rf` на цьому кроці.
3. Покласти репозиторій копій. **Старий сервер, без підозри на компрометацію, `T` новіший за старішу з двох повних
   копій на сервері:** крок пропустити — локальний репозиторій новіший за відро (до 5 хв WAL, ще не відправлених).
   Інакше (сервер читає відро своїм інстанс-принципалом):
   - старий сервер: `mv /var/lib/willowsum/backup/repo /var/lib/willowsum/backup/repo.before-restore`;
   - `install -d -o postgres -g postgres -m 0750 /var/lib/willowsum/backup/repo`;
   - `set -a; . /etc/willowsum/backup.env; set +a; oos=(--oos-provider instance_principal_auth --oos-namespace "$WS_BACKUP_NAMESPACE" --oos-region "$WS_BACKUP_REGION" --oos-no-check-bucket)`;
   - `/opt/willowsum/bin/rclone copy ":oracleobjectstorage:$WS_BACKUP_BUCKET/pgbackrest" /var/lib/willowsum/backup/repo "${oos[@]}"`;
   - знімки info-файлів із часом створення: `/opt/willowsum/bin/rclone lsf ":oracleobjectstorage:$WS_BACKUP_BUCKET/pgbackrest-info" -R --files-only --format pt "${oos[@]}" | LC_ALL=C sort -t';' -k2`
     (вибір — крок 3 підготовки), потім `/opt/willowsum/bin/rclone copy ":oracleobjectstorage:$WS_BACKUP_BUCKET/pgbackrest-info/<знімок>" /var/lib/willowsum/backup/repo "${oos[@]}"`;
   - `chown -R postgres:postgres /var/lib/willowsum/backup/repo` (rclone пише від `root`; без цього відновлена база не
     зможе архівувати WAL, і доставка відмовить без точки відновлення).
   Пароль копій — у `/etc/pgbackrest/conf.d/willowsum-cipher.conf` (на старому сервері він уже там; новий — крок 0).
4. Відновити, від користувача `postgres`:
   - **останній стан:** `sudo -u postgres pgbackrest --stanza=willowsum restore`;
   - **на момент:** `sudo -u postgres pgbackrest --stanza=willowsum --type=time "--target=$T" --target-action=promote restore`
     (`T` з кроку 2 підготовки).
5. `systemctl start postgresql@16-main`; дочекатися, поки база вийшла з відновлення
   (`sudo -u postgres psql -Atc 'select pg_is_in_recovery()'` дає `f`). Журнал `journalctl -u postgresql@16-main` не має
   помилок відновлення. Після відновлення на момент (не «останній стан») і в сценарії C: на сервері, де вже є
   `/opt/willowsum/app/.env`, **тут**, до кроку 6, виконати «Завершити всі сесії» (нижче).
6. Поставити **той самий реліз** (правило 2) і перевірити: журнал проводок цілий (запис без проводок і проводка без
   запису — нуль; кеш залишку рахунка збігається із сумою проводок: ті самі умови, що в перевірці
   `restore-drill-inside`), net worth еталонного простору на дату збігається з контрольним значенням власника, документи
   відкриваються. Для моменту: контрольна зміна до `T` є, після `T` її немає (NFR-16 AC2).
7. **Повторне застосування видалень (FR 9):** закриття акаунтів, видалення просторів і остаточні видалення, зроблені
   після `T`, повторюються з журналу видалень поза основною базою командою `reapply` скрипта
   `apps/api/scripts/erasure.ts` (дозволена дія власника зі схваленням на запуск, ADR-0013). **Стоп-умова:** живий журнал
   видалень ще не збудований і відмовляє закрито (картка модуля `data-erasure`); доки так, відновлення після закриття
   акаунтів не вважати завершеним, а в протоколі записати, що крок не виконано. Сесії, створені після `T`, у відновленій
   базі відсутні; на репетиції перевірити, що така сесія не відкривається. Сесії, **завершені** після `T` (вихід, «Це був
   не я», скидання пароля), відновлення повертає відкритими: після відновлення на момент (не «останній стан») усі сесії
   завершують («Завершити всі сесії», нижче) до відкриття трафіку.
8. Після відновлення (FR 8): нова повна копія `systemctl start willowsum-backup-full.service`; розклад копіювання
   відновити повторним запуском `setup-backup.sh` (`sudo bash setup-backup.sh`, з `WS_BACKUP_ENABLED=1`), перевірити
   `systemctl list-timers 'willowsum-backup-*'`. Записати час завершення (RTO) і цільовий момент; **втрачені дані = момент
   збою мінус цільовий момент**.
9. Лише після підписаного протоколу: `rm -rf /var/lib/postgresql/16/main.before-restore`.

### Завершити всі сесії

Дія застосунку (NFR-16@cloud FR 10): завершує всі відкриті сесії всіх акаунтів і пише кожне завершення в журнал входів
(NFR-15 FR 29). HTTP-маршруту немає, це лише команда на сервері. **Коли:** база вже працює, застосунок зупинений і трафік
не відкритий. На сервері з `/opt/willowsum/app/.env` — між кроками 5 і 6. На **новому** сервері цього файлу до першої
доставки немає: спершу крок 6, одразу після нього ця команда, і лише потім до сервера прикріплюють зарезервовану адресу
([server-base.md](server-base.md), крок 1) — доти за доменом сервера не видно.

`sudo docker compose --project-name willowsum-app --project-directory /opt/willowsum/app -f /opt/willowsum/app/compose.yaml run --rm --no-deps -T --entrypoint node worker src/end-sessions.ts`

Команда працює в образі поточного релізу з налаштуваннями `api.env` і друкує **лише число** завершених сесій (минулі за
строком закриваються як `idle` / `expired`, решта — `restore`). У протокол: час (UTC), це число, тег релізу з
`/opt/willowsum/app/current`. Повторний запуск безпечний і друкує `0`. Код виходу не `0` і
`sessions not ended: …` — жодної сесії не завершено: виправити названу причину (`config` — `api.env`; `database` — база не
працює або паролі ролей у ній і в `api.env` різні) і запустити ще раз.

**Запасний шлях** (лише якщо команда не запускається: реліз, якого вимагає правило 2, старіший за неї і в образі немає
`src/end-sessions.ts`, або немає образу): SQL з рядка «Сесії» сценарію C. Він не пише в журнал входів: у протокол
записати, що завершення зроблено SQL, час і число з відповіді `UPDATE n`.

## B. Часткове відновлення в ізольоване середовище (FR 11)

Помилкове видалення чи пошкодження: робоча база **не зупиняється і не перезаписується**. Команди `pgbackrest` сценарію A
тут **не виконувати**: вони читають `/etc/pgbackrest` сервера (робоча папка даних, робочий репозиторій і архівування WAL
у нього). Усе нижче — на сервері від `root` (`sudo -i`), лише в окремій теці й контейнері без мережі, тими самими
обмеженнями, що в `/opt/willowsum/restore-drill`. **Перевірити на першій репетиції B.**

1. Визначити момент `T` прямо перед помилкою (UTC), перевірити формат (підготовка, крок 2) і задати той самий `T` у
   сеансі на сервері; вибрати знімок info-файлів (підготовка, крок 3).
2. Тека середовища, лише `root`:
   `W=/var/lib/willowsum-partial/$(date -u +%Y%m%dT%H%M%SZ); install -d -m 0700 /var/lib/willowsum-partial "$W"; mkdir "$W"/{repo,conf,conf/conf.d,sock,pgdata,lock,log}`.
3. Завантажити копію лише на читання інстанс-принципалом сервера:
   `. /etc/willowsum/backup.env; O=(--oos-provider instance_principal_auth --oos-namespace "$WS_BACKUP_NAMESPACE" --oos-region "$WS_BACKUP_REGION" --oos-no-check-bucket)`,
   `/opt/willowsum/bin/rclone copy ":oracleobjectstorage:$WS_BACKUP_BUCKET/pgbackrest" "$W/repo" "${O[@]}"`, так само
   `pgbackrest-info/<знімок>` у `"$W/repo"`; `install -m 0600 /etc/pgbackrest/conf.d/willowsum-cipher.conf "$W/conf/conf.d/"`;
   `"$W/conf/pgbackrest.conf"` — ті самі рядки, що пише `restore-drill` (`[global]`: `repo1-path=/drill/repo`,
   `repo1-cipher-type=aes-256-cbc`, `lock-path=/drill/lock`, `log-path=/drill/log`, `spool-path=/drill/lock`; `[willowsum]`:
   `pg1-path=/drill/pgdata`); `chown -R 999:999 "$W"`.
4. Контейнер без мережі, лише з цією текою (образ — `WS_DRILL_IMAGE` з `backup.env`, за дайджестом):
   `docker run -d --name willowsum-partial --network none --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp --user 999:999 -v "$W:/drill" --entrypoint sleep "$WS_DRILL_IMAGE" infinity`;
   у ньому відновити на `T` без архівування і запустити базу лише на сокеті теки:
   `docker exec willowsum-partial pgbackrest --config=/drill/conf/pgbackrest.conf --config-include-path=/drill/conf/conf.d --stanza=willowsum --archive-mode=off --type=time "--target=$T" --target-action=promote restore`,
   у копії немає `postgresql.conf` і `pg_hba.conf` (на Ubuntu вони в `/etc/postgresql/16/main`, pgBackRest їх не копіює), тож
   спершу `docker exec willowsum-partial sh -c ': > /drill/pgdata/postgresql.conf; echo "local all postgres peer" > /drill/pgdata/pg_hba.conf'`,
   `docker exec willowsum-partial pg_ctl -D /drill/pgdata -w -t 3000 -l /drill/postgres.log -o "-c listen_addresses= -c unix_socket_directories=/drill/sock -c archive_mode=off -c archive_command=/bin/true" start`.
5. Знайти потрібні дані лише читанням: `docker exec -it willowsum-partial psql -h /drill/sock -U postgres -d willowsum`
   (`start transaction read only;`). Вивід не копіювати в чат, лист, issue, протокол чи файл.
6. Передати їх у робочу базу **через API застосунку** з записом в аудит, а не копіюванням таблиць чи SQL-вставкою (Права
   доступу NFR-16). Окремого інструмента переносу в репозиторії ще немає: доки його немає, власник переносить вручну лише
   через звичайні операції API, а в протоколі записує, що саме (без сум і назв).
7. Знищити того ж дня: `docker rm -f willowsum-partial; rm -rf "$W"`; `docker ps -a --filter name=willowsum-partial` і
   `ls /var/lib/willowsum-partial` порожні; записати це в протокол.

## C. Відновлення після компрометації: заміна ключів (FR 10)

Спершу **ключі поза базою**, потім дані, потім усе, що живе в самій базі: відновлення повертає його в стан на `T`.
Скомпрометований сервер на місці не відновлюють: дані — сценарій A на **новому** сервері
([server-base.md](server-base.md)), момент `T` і знімок info-файлів — до компрометації; старий сервер зупинити й лишити
вимкненим до кінця розслідування (не видаляти). Нові значення генерує власник у менеджері паролів; вони потрапляють лише
в консоль сервісу, налаштування середовища GitHub, `/etc/willowsum`, `/etc/pgbackrest/conf.d` і `/opt/willowsum/app`,
ніколи в чат, лист чи репозиторій. Перелік — увесь інвентар секретів ([integrations.md](integrations.md), CICD-12):
старе значення кожного **відкликають**, а не лише замінюють, і записують у журнал ротацій (CICD-12 FR 7).

| Що замінити | Коли | Де живе | Примітка |
| --- | --- | --- | --- |
| Ключі сховища файлів | до A | `WS_S3_ACCESS_KEY_ID`, `WS_S3_SECRET_ACCESS_KEY`, `WS_FILE_LINK_KEY` (`api.env`) | старий ключ видалити в консолі хмари; ключ посилань міняє всі видані підписані посилання |
| Ключі зовнішніх сервісів | до A | `WS_MAIL_API_KEY` (Resend), `WS_CAPTCHA_SECRET` (Cloudflare Turnstile), `WS_OTLP_AUTHORIZATION` (`api.env`) | новий ключ у консолі сервісу, старий видалити |
| Ключі конвеєра і хмари | до A | `client_secret` застосунку обміну токенів OCI і всі його копії в середовищах GitHub (`production`, `production-deploy`, `restore-drill`, `registry`); customer secret key до відра `willowsum-tofu-state`; ключ-фраза `willowsum-tofu-state-passphrase` (OCI Vault); ключ користувача `willowsum-state-owner`; секрет репозиторію `OWNER_ANSWERS_PR_TOKEN`; токени Cloudflare `willowsum-edge-access` і `willowsum-smoke` | перегенерувати в консолі, оновити в кожному місці, де лежить копія, старі відкликати; ключ-фраза стану — нова версія секрету і перешифрування стану (**перевірити**) |
| Доступ до сервера | до A | SSH-ключ власника; інстанс-принципал старого сервера | новий сервер — нові ключі хоста і новий принципал; старий сервер вивести з динамічної групи (`infra/start-owner`), щоб він не читав відер і Vault |
| Ключ `age` набору відновлення | до A | менеджер паролів власника; одержувач `WS_SECRETS_RECIPIENT` | якщо міг потрапити в чужі руки комп'ютер чи менеджер паролів власника: новий ключ ([recovery-kit.md](recovery-kit.md)), новий одержувач і новий пакет секретів; старі пакети лишаються під старим ключем до кінця зберігання |
| Паролі ролей бази | після A | `WS_DB_PASSWORD_<модуль>`, `WS_DB_PROBE_PASSWORD`, `WS_DB_CONTEXT_PASSWORD`, пароль ролі міграцій у `WS_ERASURE_ADMIN_URL` (`api.env`), `DATABASE_URL` (`migrate.env`) | паролі ролей лежать у самій базі, тож A повертає старі; на сервері впиши нові значення `WS_DB_*PASSWORD*` в `api.env` і запусти `sudo /opt/willowsum/db-logins` (ролі `ws_mod_<модуль>`, `ws_context`, `ws_probe`); роль міграцій окремо: `sudo -u postgres psql -d willowsum -c '\password <роль>'` (пароль вводиться з клавіатури, не в командному рядку), те саме значення — у файл |
| Сесії (ключа підпису немає) | після A, до відкриття трафіку | таблиця `identity.sessions` | сесії серверні (ADR-0009): у браузері лише випадковий токен, у базі — його SHA-256, тож ключа, заміна якого завершує сесії, немає. Усі сесії завершує команда з «Завершити всі сесії» (сценарій A) з записом у журнал входів. Запасний шлях (там же, коли): `sudo -u postgres psql -d willowsum -v ON_ERROR_STOP=1 -c "update identity.sessions set ended_at = now(), end_reason = 'signed-out' where ended_at is null"`; у протокол — час і число з відповіді `UPDATE n` |
| Паролі копій | після A | `/etc/pgbackrest/conf.d/willowsum-cipher.conf` | pgBackRest не міняє пароль наявного репозиторію: нова повна копія в **новому** репозиторії з новим паролем; старий репозиторій і відро лишаються для читання до кінця строку зберігання (34 дні); новий пароль потрапляє в пакет секретів (`systemctl start willowsum-secrets-package.service`) і в менеджер паролів. **Перевірити на першій репетиції** |
| Головний ключ (KMS) | — | OCI Vault | **не міняти окремо**: лише процедурою перешифрування (FR 10); такої процедури в репозиторії ще немає, окремий рядок плану |

Порядок: (1) усе з «до A» (ключі сховища і зовнішніх сервісів, конвеєр і хмара, доступ до сервера, ключ `age`); (2) сценарій A
на **новому** сервері на момент до компрометації, до кроку 6; (3) паролі ролей бази; (4) крок 6 сценарію A
(`sudo /opt/willowsum/deploy <той самий тег> <той самий дайджест>`), одразу «Завершити всі сесії» (сценарій A, порядок для
нового сервера) і решта A, з паролями копій у кроці 8; (5) перевірити, що
стара сесія не відкривається, а лист `backup-health` не прийшов.

## D. Навчальне відновлення щокварталу і після зміни схеми зберігання (FR 12)

Щокварталу, і після кожної зміни схеми зберігання (нова міграція, що змінює таблиці журналу, файли чи пакет секретів),
**власник** проводить репетицію й заповнює протокол ([шаблон](restore-rehearsal-protocol.md), копія в
`docs/ops/rehearsals/<РРРР-ММ-ДД>.md`). Репетиція — це сценарій A на момент у UTC у **одноразове середовище**, а не на
робочу базу: на сервері запускається `sudo /opt/willowsum/restore-drill` (або Actions → restore-drill → Run workflow,
`main`) і результат читається з `/var/lib/willowsum-restore-drill/last-result`; сценарій A повністю — на окремій
машині, коли вона є. Додатково щокварталу: розшифрувати найновіший пакет секретів лише з набору (підготовка, крок 1) і
перевірити, що приватний ключ і набір не втрачені (recovery-kit.md).

Перша репетиція **записує RPO і RTO** у протокол (значення з рядка `rpo_seconds=… rto_seconds=…`, нічого не вигадувати до
неї). Пороги профілю «Старт»: RPO ≤ 15 хв, RTO ≤ 4 год (NFR-16, критерії приймання); перевищення — знахідка в протоколі.
Протокол без підпису власника репетицією не вважається. Нагадування: дата наступної репетиції — у протоколі, не пізніше
ніж через квартал.
