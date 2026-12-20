// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C14b (NFR-18 checklist for cloud; CICD-08; CICD-09): the review document keeps its shape. In pr-rules, not infra-check,
// because the infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { personalDataIn } from '../lib/passed-lines.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const DOC = 'docs/ops/security-review-cloud.md';
const doc = read(DOC);
const section = (title) => new RegExp(`^## ${title}\\n([^]*?)(?=^## |$(?![^]))`, 'm').exec(doc)?.[1] ?? '';

test('NFR-18 checklist: the review names the six areas and every test it points to exists', () => {
  const checklist = section('Чекліст');
  for (const area of ['Сервер', 'Мережа', 'Секрети', 'Копії', 'Відновлення', 'Доставка']) assert.match(checklist, new RegExp(`^\\| ${area} \\|`, 'm'), area);
  const files = [...doc.matchAll(/`((?:tools|infra|apps|docs|\.github)\/[\w./-]+\.(?:mjs|ts|md|yml|sh))`/g)].map((m) => m[1]);
  assert.ok(files.length >= 15, 'the checklist is tied to files');
  for (const f of new Set(files)) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
  for (const row of checklist.split('\n').filter((l) => /^\| (Сервер|Мережа|Секрети|Копії|Відновлення|Доставка|Доступ|Скан) /.test(l))) {
    assert.match(row, /\.test\.mjs`/, `a row without a test: ${row.slice(0, 60)}`);
  }
});

test('NFR-18 checklist: every finding has a weight and a status, and a finding that is not fixed is a follow-up with its kind', () => {
  const findings = section('Знахідки і виправлення');
  const rows = findings.split('\n').filter((l) => /^\| F\d+ \|/.test(l));
  assert.ok(rows.length >= 10);
  const followUps = section('Follow-ups');
  for (const row of rows) {
    const [, id, weight, , status] = row.split('|').map((c) => c.trim());
    assert.match(weight, /^(High|Medium|Low|Info)$/, id);
    assert.match(status, /^(Виправлено|Follow-up|Прийнято)/, id);
    if (status.startsWith('Follow-up')) assert.match(followUps, new RegExp(`^- ${id}\\b`, 'm'), `${id} is in Follow-ups`);
  }
  assert.doesNotMatch(findings, /\| High \|/, 'a High finding would block NFR-18: it must be fixed first, not listed');
  for (const w of ['безпека', 'дані']) assert.ok(followUps.includes(`(${w}`) || followUps.includes(`, ${w}`), w);
});

test('NFR-18 checklist: the list for the first run and the owner questions are there', () => {
  const after = section('Перевірити після першого запуску');
  assert.ok(after.split('\n').filter((l) => /^\d+\. /.test(l)).length >= 8);
  for (const w of ['ss -ltnp', 'sshd -T', '169.254.169.254', 'PidsLimit', 'ZAP']) assert.ok(after.includes(w), w);
  const owner = section('Відкриті питання власнику');
  for (const re of [/ZAP[^\n]*Medium|Medium/, /службовий токен/, /Активний скан/, /NFR-17/, /infra\.yml/, /NFR-03@cloud[^\n]*35/, /Smoke C9b/]) assert.match(owner, re, String(re));
});

test('NFR-18 checklist: the review holds no personal data, address or secret', () => {
  // The link-local address of the instance metadata service is the one address the review must name.
  assert.deepEqual(personalDataIn(doc.replaceAll('169.254.169.254', 'IMDS')), [], 'no email, IP address, token or key in the document');
  assert.doesNotMatch(doc, /ocid1\.|-----BEGIN|sha256:[0-9a-f]{64}/);
});
