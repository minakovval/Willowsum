// Release cloud C7b: the owner's restore runbook and the template of the quarterly rehearsal protocol (docs/ops).
// The documents are read here, not in tools/infra-check, so that a change of them runs the pr-rules job (ci-paths).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
const runbook = read('docs/ops/restore-runbook.md');
const protocol = read('docs/ops/restore-rehearsal-protocol.md');
const section = (title) => {
  const i = runbook.indexOf(`## ${title}`);
  assert.ok(i >= 0, title);
  const rest = runbook.slice(i + 3);
  const j = rest.search(/\n## /);
  return j < 0 ? rest : rest.slice(0, j);
};

test('NFR-16@cloud FR 7: scenario A restores to a UTC moment or to the latest state with the exact commands', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  assert.match(a, /pgbackrest --stanza=willowsum restore`/);
  assert.match(a, /--type=time "--target=\$T" --target-action=promote restore/);
  assert.match(a, /mv \/var\/lib\/postgresql\/16\/main \/var\/lib\/postgresql\/16\/main\.before-restore/);
  assert.match(a, /rm -rf[^\n]*before-restore/); // removed only after the signed protocol, the last step
  assert.ok(a.indexOf('mv /var/lib') < a.indexOf('--target-action'), 'the old data is moved aside before the restore');
  assert.match(runbook, /Той самий реліз коду/);
  // a new server: the old passphrase before setup-backup.sh, which installs pgBackRest and rclone; the bucket copy is
  // handed to postgres; the copy timers are stopped while the repository changes
  assert.ok(a.indexOf('willowsum-cipher.conf /etc/pgbackrest') < a.indexOf('sudo bash setup-backup.sh'), 'the passphrase goes in before setup-backup.sh');
  assert.match(a, /\/opt\/willowsum\/bin\/rclone copy ":oracleobjectstorage:\$WS_BACKUP_BUCKET\/pgbackrest" \/var\/lib\/willowsum\/backup\/repo/);
  assert.ok(a.indexOf('chown -R postgres:postgres /var/lib/willowsum/backup/repo') > a.indexOf('rclone copy'), 'the downloaded repository is handed to postgres');
  assert.match(a, /systemctl stop willowsum-backup-full\.timer willowsum-backup-upload\.timer/);
  // a new server has no PostgreSQL after server-base.md, and the decrypted package is on the owner's computer
  assert.ok(a.indexOf('apt-get install -y postgresql-16') > -1 && a.indexOf('apt-get install -y postgresql-16') < a.indexOf('-g postgres -m 0640'), 'PostgreSQL 16 is installed before the postgres group is used');
  assert.match(a, /tar -C <тека> -cf - \. \| ssh <сервер> 'sudo install -d -m 0700 \/root\/restore-pkg && sudo tar -x -C \/root\/restore-pkg'/);
  assert.match(a, /rm -rf \/root\/restore-pkg/);
});

test('NFR-16@cloud FR 7: the target time is checked, on the owner’s computer, before anything is touched; the command rejects a wrong time', () => {
  const m = runbook.match(/`(T='[^']*'; \[\[[^\n]*echo ok \|\| echo STOP)`/);
  assert.ok(m, 'the check command is in the runbook');
  const run = (t) => spawnSync('bash', ['-c', m[1].replace(/^T='[^']*'/, `T='${t}'`)], { encoding: 'utf8' }).stdout.trim();
  assert.equal(run('2026-12-20 10:15:00+00'), 'ok');
  for (const bad of ['2026-13-20 10:15:00+00', '2026-02-30 10:15:00+00', '2026-12-20 10:15:00+02', '20 Dec 2026', '2026-12-20T10:15:00Z', '']) assert.equal(run(bad), 'STOP', bad);
  assert.ok(runbook.indexOf('Перевірити цільовий час') < runbook.indexOf('## A. '), 'the check comes before every scenario');
});

test('NFR-16@cloud FR 9 (#2266): scenario A reapplies the erasure journal by numbered steps, before the application opens, and says what to do on failure', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  assert.match(a, /apps\/api\/scripts\/erasure\.ts/);
  assert.match(a, /доки застосунок не відкрито людям[^]*між кроками 5 і 6[^]*до\*\* прикріплення адреси/);
  const steps = a.slice(a.indexOf('### Повторити стирання'), a.indexOf('### Повернути файли'));
  // the exact command names the service and the project the server runs
  const service = steps.match(/`erasure\(\) \{ sudo docker compose --project-name willowsum-app [^`]* run --rm --no-deps -T (\S+) "\$@"; \}`/)?.[1];
  assert.match(read('infra/server/compose.app.yaml'), new RegExp(`^  ${service}:\\n    <<: \\*app$`, 'm'));
  for (const n of [1, 2, 3, 4, 5, 6]) assert.match(steps, new RegExp(`^${n}\\. `, 'm'), `step ${n}`);
  assert.match(steps, /лише власник[^]*ADR-0013|ADR-0013[^]*лише власник/);
  assert.match(steps, /\{ "reapplied": N \}[^]*Якщо не вдалося[^]*reapply NOT completed[^]*трафік не відкривати/);
  assert.doesNotMatch(a, /поки немає\)/);
  // a server without the service is not delivered to before the reapply (a delivery opens the traffic): only the image is pulled
  const first = steps.slice(steps.indexOf('\n1. '), steps.indexOf('\n3. '));
  assert.doesNotMatch(first, /доставити його/);
  assert.match(first, /drill-image-pull[^]*WS_API_IMAGE=/);
  // a pending «clear all data» has no job in the restored queue: the owner runs it like an account's
  assert.doesNotMatch(steps, /виконує воркер/);
  assert.match(steps, /обох областей[^]*`erasure run <requestId>`/);
  assert.match(a, /Сесії, створені після `T`/);
  assert.match(a, /Сесії, \*\*завершені\*\* після `T`/);
});

test('NFR-16@cloud FR 10: scenario C replaces storage keys before the restore, ends every session and changes role and copy passwords after it, and leaves the master key to re-encryption only', () => {
  const c = section('C. Відновлення після компрометації: заміна ключів');
  for (const w of ['WS_S3_SECRET_ACCESS_KEY', 'WS_FILE_LINK_KEY', 'willowsum-cipher.conf', 'перешифрування', '\\password <роль>']) assert.ok(c.includes(w), w);
  assert.match(c, /Спершу \*\*ключі поза базою\*\*, потім дані/);
  assert.match(c, /\| Сесії \(ключа підпису немає\) \| після A[^|]*\|[^\n]*update identity\.sessions set ended_at = now\(\), end_reason = 'signed-out' where ended_at is null/);
  assert.match(c, /\| Паролі ролей бази \| після A \|/);
  assert.doesNotMatch(c, /Перевірити:\*\* у конфігурації застосунку/);
  assert.match(c, /не міняти окремо/);
});

test('NFR-16@cloud scenario B, partial restore (its item stays open until the isolated environment has a restore-to-a-moment command): partial restore goes to an isolated environment and back through the API with an audit record, not by copying tables', () => {
  const b = section('B. Часткове відновлення в ізольоване середовище');
  assert.match(b, /--network none/);
  assert.match(b, /не зупиняється і не перезаписується/);
  assert.match(b, /через API застосунку/);
  assert.match(b, /аудит/);
  assert.match(b, /не\s+копіюванням таблиць/);
});

test('NFR-16@cloud FR 12: the quarterly rehearsal has a protocol that records RPO and RTO and holds no value', () => {
  const d = section('D. Навчальне відновлення щокварталу і після зміни схеми зберігання');
  assert.match(d, /щокварталу/);
  assert.match(d, /restore-rehearsal-protocol\.md/);
  assert.match(d, /rpo_seconds=… rto_seconds=…/);
  for (const w of ['**RPO**', '**RTO**', 'Підпис власника', 'Наступна репетиція']) assert.ok(protocol.includes(w), w);
  // a template: every table row of the fields has an empty value cell, no digit in a value
  const fields = protocol.split('\n').filter((l) => /^\| (Дата|Хто|Привід|Сценарій|Цільовий|Реліз|Початок|Кінець|\*\*RPO|\*\*RTO|Порогу|Рядок)/.test(l));
  assert.equal(fields.length, 13);
  for (const l of fields) assert.match(l, /\|\s+\|$/, l);
});

test('CICD-07@cloud FR 3: the runbook names where each step runs and the weekly drill is the base of the rehearsal', () => {
  assert.match(runbook, /Де: \*\*на сервері\*\*/);
  assert.match(runbook, /sudo \/opt\/willowsum\/restore-drill/);
  assert.match(runbook, /\/var\/lib\/willowsum-restore-drill\/last-result/);
  for (const [file, link] of [['docs/ops/recovery-kit.md', 'restore-runbook.md'], ['docs/ops/README.md', 'restore-runbook.md'], ['infra/server/backup/README.md', 'docs/ops/restore-runbook.md']]) assert.ok(read(file).includes(link), file);
});

test('NFR-16@cloud FR 10 (sec #2149): scenario C revokes every secret of the inventory, ends sessions in the database and restores on a new server', () => {
  const c = section('C. Відновлення після компрометації: заміна ключів');
  // the inventory (docs/ops/integrations.md, CICD-12) and the app's secret settings (config.ts)
  const inventory = ['WS_DB_PASSWORD_', 'WS_DB_PROBE_PASSWORD', 'WS_DB_CONTEXT_PASSWORD', 'WS_ERASURE_ADMIN_URL', 'WS_S3_ACCESS_KEY_ID',
    'WS_S3_SECRET_ACCESS_KEY', 'WS_FILE_LINK_KEY', 'WS_MAIL_API_KEY', 'WS_CAPTCHA_SECRET', 'WS_OTLP_AUTHORIZATION', 'willowsum-cipher.conf',
    'client_secret', 'production-deploy', 'restore-drill', 'registry', 'willowsum-tofu-state', 'willowsum-tofu-state-passphrase',
    'willowsum-state-owner', 'OWNER_ANSWERS_PR_TOKEN', 'willowsum-edge-access', 'willowsum-smoke', 'SSH', 'інстанс-принципал', 'age'];
  for (const w of inventory) assert.ok(c.includes(w), w);
  assert.match(c, /update identity\.sessions set ended_at = now\(\), end_reason = 'signed-out' where ended_at is null/);
  assert.match(c, /на \*\*новому\*\* сервері/);
  assert.match(c, /відкликають/);
  assert.doesNotMatch(c, /Ключ підпису сесій \|/);
});

test('NFR-16@cloud FR 11 (sec #2149): the partial restore never runs the server’s pgBackRest; it restores inside a no-network container without archiving', () => {
  const b = section('B. Часткове відновлення в ізольоване середовище');
  assert.doesNotMatch(b, /sudo -u postgres pgbackrest/);
  assert.doesNotMatch(b, /крок 4 сценарію A/);
  assert.match(b, /docker run -d --name willowsum-partial --network none --cap-drop ALL [^`]*-v "\$W:\/drill"/);
  assert.match(b, /docker exec willowsum-partial pgbackrest --config=\/drill\/conf\/pgbackrest\.conf [^`]*--archive-mode=off --type=time "--target=\$T"/);
  assert.match(b, /-c archive_mode=off/);
  // the copy of an Ubuntu cluster has no postgresql.conf or pg_hba.conf: without them the database does not start
  assert.ok(b.indexOf('/drill/pgdata/pg_hba.conf') > b.indexOf('--archive-mode=off') && b.indexOf('/drill/pgdata/pg_hba.conf') < b.indexOf('pg_ctl -D /drill/pgdata'), 'config files are written between restore and start');
  assert.match(b, /: > \/drill\/pgdata\/postgresql\.conf/);
  assert.match(b, /pg1-path=\/drill\/pgdata/);
  assert.match(b, /docker rm -f willowsum-partial; rm -rf "\$W"/);
});

test('NFR-16@cloud FR 10: the runbook ends every session with the app’s command, before traffic, and keeps the SQL only as the fallback', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  const m = a.match(/`sudo docker compose [^`]*--entrypoint node (\S+) (src\/\S+\.ts)`/);
  assert.ok(m, 'the exact command is in the runbook');
  // the script is in the source folder the image copies whole, and the service runs the live image with api.env
  assert.ok(fs.existsSync(new URL(`../../../apps/api/${m[2]}`, import.meta.url)), m[2]);
  assert.match(read('apps/api/Dockerfile'), /^COPY apps\/api\/src apps\/api\/src$/m);
  assert.match(read('infra/server/compose.app.yaml'), new RegExp(`^  ${m[1]}:\\n    <<: \\*app$`, 'm'));
  assert.ok(a.indexOf('до кроку 6, виконати «Завершити всі сесії»') < a.indexOf('6. Поставити'), 'before the step that starts the application');
  // a new server: no public address before the command, said in the steps the owner follows in order
  assert.match(a, /^0\. [^]*?без її кроку 1[^]*?^1\. /m);
  assert.match(a, /^6\. [^]*?На новому сервері одразу після\s+доставки[^]*?«Завершити всі сесії»[^]*?^7\. /m);
  assert.match(a, /У протокол: час \(UTC\), це число/);
  assert.match(a, /\*\*Запасний шлях\*\*/);
  assert.match(protocol, /\| Завершення всіх сесій: час \(UTC\), надруковане число/);
});

test('NFR-16@cloud FR 7 (files, #2179): the runbook puts back only the files the restored database names, after the erasures were applied again, with a stop condition for a moment in the past', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  assert.ok(a.indexOf('### Повернути файли') > a.indexOf('7. **Повторне застосування видалень'));
  assert.match(a, /select object_key from file_storage\.files' > \/root\/restore-keys/);
  assert.match(a, /\/opt\/willowsum\/files-restore \/root\/restore-keys --before "\$\(date -u -d "\$T" \+%Y%m%dT%H%M%SZ\)"/);
  // the stop condition comes before the command it stops: with an intact bucket the missing keys are the erased ones
  const stop = a.indexOf('**Стоп-умова для моменту `T`');
  assert.ok(stop > 0 && stop < a.indexOf('/opt/willowsum/files-restore'), 'the stop condition before the first files-restore command');
  assert.doesNotMatch(a, /безпечно завжди/);
  assert.match(read('apps/api/src/modules/file-storage/adapters/db/migrations/0001_files.sql'), /CREATE TABLE files \([^]*object_key text/);
});

test('#2190: scenario C keeps the erasure connection in the worker’s own file, and server-base section 5 says how to make it', () => {
  const row = section('C. Відновлення після компрометації: заміна ключів').split('\n').find((l) => l.startsWith('| Паролі ролей бази |'));
  assert.match(row, /`WS_ERASURE_ADMIN_URL` \(`worker\.env`\)/);
  assert.doesNotMatch(row, /`WS_ERASURE_ADMIN_URL` \(`api\.env`\)/);
  assert.match(row, /лише якщо він уже є, в `worker\.env`/, 'the runbook does not ask to create it');
  const base = read('docs/ops/server-base.md');
  const five = base.slice(base.indexOf('\n## 5.'), base.indexOf('\n## Що лишається'));
  assert.match(five, /`worker\.env` \(`0600`, root; читає лише воркер\)[^\n]*WS_ERASURE_ADMIN_URL=postgres:\/\/ws_migrate:<пароль>@<адреса моста>:5432\/willowsum/);
});

test('#2166: worker.env comes only after the live erasure log: the buckets, the owner policy, the api.env lines, a release with the adapter', () => {
  const base = read('docs/ops/server-base.md');
  const line = base.split('\n').find((l) => l.startsWith('   - `worker.env`'));
  assert.match(line, /створюй лише після кроків 1–4 з «Живий журнал стирань»[^]*#2166/);
  const log = base.split('**Живий журнал стирань (#2166).**')[1].split('Після зміни пароля')[0];
  const at = ['infra/start`', 'infra/start-owner`', 'WS_ERASURE_LOG_BUCKET=willowsum-production-erasure-log', 'живий адаптер журналу', 'створи `worker.env`'].map((w) => log.indexOf(w));
  assert.ok(at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])), String(at));
  for (const name of ['NAMESPACE', 'BUCKET', 'REGION', 'COPY_BUCKET', 'COPY_REGION']) assert.ok(log.includes(`WS_ERASURE_LOG_${name}=`), name);
});

test('NFR-16@cloud FR 9/FR 10 (#2166): the runbook points at the live log and names the sessions case of a moment before household 0007', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  assert.match(a, /willowsum-production-erasure-log/);
  assert.match(a, /0007_session_idle_timeout[^]*sessions not ended: database[^]*run --rm --no-deps -T release scripts\/migrate\.ts/);
});

test('#2190: server-base section 5 says the variable files have no quotes or spaces in names, else the delivery refuses and names the file and the line', () => {
  const step = read('docs/ops/server-base.md').split('\n').find((l) => l.startsWith('6. У `/opt/willowsum/app/`'));
  assert.match(step, /без лапок[^]*доставка й ручний відкат відмовлять[^]*файл та номер рядка/);
});
