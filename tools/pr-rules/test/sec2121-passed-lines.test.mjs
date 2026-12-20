// Створено: 2026-12-20 · Оновлено: 2026-12-20
// Security review of PR #2121 (C14c): CICD-08@cloud FR 2 — the line check finds the forms agent-access.md claims
// (email, IBAN, card, phone, IP, token, password, private key) and fails closed. Secret-shaped values are built at
// runtime so the secrets job stays green.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as lines from '../lib/passed-lines.mjs';

const { personalDataIn } = lines;
const MAX_LINE = lines.MAX_LINE ?? 4096;

const kinds = (t) => personalDataIn(t).map((f) => f.kind);
const SCRIPT = new URL('../lib/passed-lines.mjs', import.meta.url).pathname;
const filler = (n) => 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(3).slice(0, n);
const ROOT = new URL('../../../', import.meta.url).pathname;

test('CICD-08@cloud FR 2: tokens and passwords in JSON keys, compound keys, JWT, Basic auth and URLs are found', () => {
  const v = filler(24);
  for (const line of [
    `{"token":"${v}"}`,
    `access_token=${v}`,
    `{"password":"${v}"}`,
    `cookie ${['eyJ' + filler(12), filler(12), filler(16)].join('.')}`,
    `Authorization: Basic ${filler(20)}`,
    `${['gh', 'p_'].join('')}${filler(36)}`,
    `key ${['r', 'e_'].join('')}${filler(24)}`,
    `DATABASE_URL=${['postgres', '://app:'].join('')}${filler(10)}@db.internal:5432/ws`,
  ]) assert.ok(kinds(line).length > 0, line);
});

test('CICD-08@cloud FR 2: phones without +, lowercase and underscored numbers, encoded and Cyrillic emails are found', () => {
  for (const line of [
    'sms to 0501234567 sent', 'sms to 380501234567 sent', 'phone (050) 123-45-67',
    'iban ua213223130000026007233566001', 'card_4111111111111111',
    'GET /invite?to=user%40example.com', 'login користувач@приклад.укр',
  ]) assert.ok(kinds(line).length > 0, line);
});

test('CICD-08@cloud FR 2: personal JSON fields (names, address) and IPv6 are found; ordinary lines stay clean', () => {
  assert.ok(kinds('{"name":"Synthetic Person","status":200}').includes('personal-field'));
  assert.ok(kinds('{"full_name":"Synthetic Person"}').includes('personal-field'));
  assert.ok(kinds('from 2001:db8::1 GET /').includes('ip-address'));
  assert.ok(kinds('-----BEGIN OPENSSH PRIVATE KEY-----').includes('private-key'));
  assert.ok(kinds('ok +34 600 000 000 called').includes('phone'));
  assert.deepEqual(kinds('2026-12-20T10:00:00Z ok request_id=abc status=200 took=12ms'), []);
});

test('CICD-08@cloud FR 2: an over-long line is refused, not scanned, and the check stays fast', () => {
  const t = Date.now();
  assert.deepEqual(kinds('a'.repeat(200_000)), ['line-too-long']);
  personalDataIn(('token' + 'a'.repeat(30) + ' ').repeat(MAX_LINE / 64));
  assert.ok(Date.now() - t < 2000);
});

test('CICD-08@cloud FR 2: the CLI fails closed — exit 1 from a path with spaces and through a symlink', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passed lines '));
  const input = path.join(dir, 'in.txt');
  fs.writeFileSync(input, 'login user@example.com\n');
  const copy = path.join(dir, 'passed-lines.mjs');
  fs.copyFileSync(SCRIPT, copy);
  const link = path.join(dir, 'link.mjs');
  fs.symlinkSync(SCRIPT, link);
  for (const s of [SCRIPT, copy, link]) assert.equal(spawnSync(process.execPath, [s, input]).status, 1, s);
  fs.writeFileSync(input, 'ok status=200\n');
  assert.equal(spawnSync(process.execPath, [copy, input]).status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

// No item number in the title: the agent-created incident record is not built, see the comment in c14c-agent-access-docs.test.mjs.
test('C14c: incident records in the public repository pass the line check', () => {
  const dir = path.join(ROOT, 'docs/ops/incident-log');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md'))) {
    assert.deepEqual(personalDataIn(fs.readFileSync(path.join(dir, f), 'utf8')), [], f);
  }
});

test('C14c: the runbook keeps breach records and unfixed vulnerability details out of the public repository', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/ops/incidents.md'), 'utf8');
  assert.match(doc, /Репозиторій публічний/);
  assert.match(doc, /не комітиться/);
  const access = fs.readFileSync(path.join(ROOT, 'docs/ops/agent-access.md'), 'utf8');
  assert.doesNotMatch(access, /вставити в чат чи PR/);
  assert.match(access, /історі/);
});

