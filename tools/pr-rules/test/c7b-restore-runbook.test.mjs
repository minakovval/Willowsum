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
});

test('NFR-16@cloud FR 7: the target time is checked, on the owner’s computer, before anything is touched; the command rejects a wrong time', () => {
  const m = runbook.match(/`(T='[^']*'; \[\[[^\n]*echo ok \|\| echo STOP)`/);
  assert.ok(m, 'the check command is in the runbook');
  const run = (t) => spawnSync('bash', ['-c', m[1].replace(/^T='[^']*'/, `T='${t}'`)], { encoding: 'utf8' }).stdout.trim();
  assert.equal(run('2026-12-20 10:15:00+00'), 'ok');
  for (const bad of ['2026-13-20 10:15:00+00', '2026-02-30 10:15:00+00', '2026-12-20 10:15:00+02', '20 Dec 2026', '2026-12-20T10:15:00Z', '']) assert.equal(run(bad), 'STOP', bad);
  assert.ok(runbook.indexOf('Перевірити цільовий час') < runbook.indexOf('## A. '), 'the check comes before every scenario');
});

test('NFR-16@cloud FR 9: scenario A reapplies the erasure journal and names the stop condition of the missing live journal', () => {
  const a = section('A. Відновлення на момент у UTC або останній стан');
  assert.match(a, /apps\/api\/scripts\/erasure\.ts/);
  assert.match(a, /reapply/);
  assert.match(a, /Стоп-умова/);
  assert.match(a, /Сесії, створені після `T`/);
});

test('NFR-16@cloud FR 10: scenario C replaces session, storage and copy keys first and leaves the master key to re-encryption only', () => {
  const c = section('C. Відновлення після компрометації: заміна ключів');
  for (const w of ['Ключ підпису сесій', 'WS_S3_SECRET_ACCESS_KEY', 'WS_FILE_LINK_KEY', 'willowsum-cipher.conf', 'перешифрування']) assert.ok(c.includes(w), w);
  assert.match(c, /Спершу \*\*ключі\*\*, потім дані/);
  assert.match(c, /не міняти окремо/);
});

test('NFR-16@cloud FR 11: partial restore goes to an isolated environment and back through the API with an audit record, not by copying tables', () => {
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
