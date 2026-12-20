// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C14c (CICD-08@cloud FR 1, FR 2; CICD-09@cloud): rule and runbook for agent access and incidents. In pr-rules, not
// infra-check, because the infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { personalDataIn } from '../lib/passed-lines.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('CICD-08@cloud FR 1: the rule says agents read nothing in production and have no DB, secrets, keys, files or shell', () => {
  const doc = read('docs/ops/agent-access.md');
  assert.match(doc, /Нічого не читає напряму/);
  for (const w of ['БД', 'секретів', 'ключів', 'файлів користувачів', 'командного рядка серверів']) assert.ok(doc.includes(w), w);
  assert.match(doc, /лише синтетичні дані/);
  assert.match(doc, /не запускає/);
});

test('CICD-08@cloud FR 2: the owner passes only log lines without personal data, and the check finds personal data', () => {
  const doc = read('docs/ops/agent-access.md');
  assert.match(doc, /рядки журналу\s+сервера без персональних даних/);
  assert.match(doc, /tools\/pr-rules\/lib\/passed-lines\.mjs/);
  const kinds = (t) => personalDataIn(t).map((f) => f.kind);
  assert.deepEqual(kinds('ok request_id=abc status=200 took=12ms'), []);
  assert.deepEqual(kinds('login user@example.com failed'), ['email']);
  assert.ok(kinds('from 203.0.113.7 GET /').includes('ip-address'));
  assert.ok(kinds('pay DE89 3704 0044 0532 0130 00').includes('iban'));
  assert.ok(kinds('card 4111 1111 1111 1111').includes('card'));
  assert.ok(kinds('Authorization: Bearer abcdefghijklmnop1234').includes('bearer'));
  assert.ok(kinds('password=hunter2hunter2').includes('secret-assignment'));
  assert.deepEqual(personalDataIn('a\nb x@example.org').map((f) => f.line), [2]);
});

test('CICD-09@cloud FR 1: the runbook names who, the alert channels with the existing Resend path, and no new channel', () => {
  const doc = read('docs/ops/incidents.md');
  for (const w of ['Власник продукту', 'AI-агент', 'Конвеєр', 'WS_ALERT_EMAIL', 'Resend', 'Telegram', 'робочий час']) assert.ok(doc.includes(w), w);
  assert.match(doc, /Нового каналу не заводимо/);
});

test('CICD-09@cloud FR 2: the incident record template has symptoms, timeline, last deploy, cause hypothesis and an allowed action', () => {
  const doc = read('docs/ops/incidents.md');
  for (const w of ['Симптоми', 'Часова лінія', 'Останнє розгортання', 'Гіпотеза причини', 'Запропонована дія (з переліку)']) assert.ok(doc.includes(w), w);
  assert.match(doc, /перелік/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/ops/incident-log/README.md')));
});

test('CICD-09@cloud FR 3: review without blame, tasks with requirement IDs, 72 h assessment linked to the breach procedure', () => {
  const doc = read('docs/ops/incidents.md');
  assert.match(doc, /без пошуку винних/);
  assert.match(doc, /ID вимог/);
  assert.match(doc, /72 год/);
  assert.match(doc, /breach-procedure\.md/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/privacy/breach-procedure.md')));
});

test('C14c: the runbooks hold no secret-shaped literal, email or ip', () => {
  for (const f of ['docs/ops/agent-access.md', 'docs/ops/incidents.md']) {
    const found = personalDataIn(read(f));
    assert.deepEqual(found, [], f);
  }
});
