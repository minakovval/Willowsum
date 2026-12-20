// Security review PR #2122 (C14a): exception expiry cannot be pushed into the future; the sanitiser, the PII stop and
// the target check hold for the cases the PR tests left out. Synthetic values only; nothing talks to the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkExceptions, checkTarget, personalDataIn, sanitizeReport } from '../zap-report.mjs';

const TODAY = '2026-12-20';
const exception = (over = {}) => ({ pluginid: '10038', reason: 'The header is added by the edge in the next release; tracked in the plan.', added: '2026-12-01', expires: '2027-01-15', ...over });
const zap = (...uris) => ({ site: [{ alerts: [{ pluginid: '1', name: 'A', riskcode: '3', instances: uris.map((uri) => ({ uri, method: 'GET' })) }] }] });
const cli = (...a) => spawnSync('node', [new URL('../zap-report.mjs', import.meta.url).pathname, ...a], { encoding: 'utf8' });

test('NFR-18@beta criterion «Безпека»: an exception dated in the future is rejected, so no exception lives longer than 90 days from today', () => {
  const r = checkExceptions([exception({ added: '2099-01-01', expires: '2099-03-31' })], TODAY);
  assert.notDeepEqual(r.errors, []);
  assert.equal(r.active.size, 0);
});

test('NFR-18@beta criterion «Безпека»: an impossible calendar date is not a valid expiry', () => {
  assert.notDeepEqual(checkExceptions([exception({ added: '2026-12-20', expires: '2027-02-31' })], TODAY).errors, []);
});

test('NFR-18@beta criterion «Безпека»: an exception applies through its expiry day and stops the day after', () => {
  assert.ok(checkExceptions([exception({ expires: TODAY })], TODAY).active.has('10038'));
  assert.equal(checkExceptions([exception({ expires: TODAY })], '2026-12-21').active.size, 0);
});

test('NFR-18@beta criterion «Безпека»: the target has no fragment and is not an .internal name', () => {
  for (const bad of ['https://app.example.org/#x', 'https://metadata.google.internal', 'https://app.local'])
    assert.equal(checkTarget(bad).ok, false, bad);
});

test('NFR-18@beta criterion «Безпека» (CICD-08@cloud п. 2 stays open): numeric, hex and over-long path segments become :id', () => {
  const long = 'x'.repeat(41);
  const clean = sanitizeReport(zap(`https://a.example.org/api/1234/${'ab'.repeat(8)}/${long}`));
  assert.equal(clean.alerts[0].instances[0].path, '/api/:id/:id/:id');
});

test('NFR-18@beta criterion «Безпека» (CICD-08@cloud п. 2 stays open): a long secret-shaped string counts as a token', () => {
  assert.equal(personalDataIn(`"path": "/x/${'Ab1_'.repeat(9)}"`), true);
});

test('NFR-18@beta criterion «Безпека» (CICD-08@cloud п. 2 stays open): the CLI refuses to publish a report that still looks like it holds a token, and stops on an invalid exception list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zap-sec-'));
  const p = (n) => path.join(dir, n);
  const raw = { site: [{ alerts: [{ pluginid: '1', name: `A ${'Ab1_'.repeat(9)}`, riskcode: '0', instances: [] }] }] };
  fs.writeFileSync(p('raw.json'), JSON.stringify(raw));
  fs.writeFileSync(p('exc.json'), '[]');
  const r = cli('evaluate', p('raw.json'), p('exc.json'), p('clean.json'), p('sum.md'));
  assert.equal(r.status, 1);
  assert.equal(fs.existsSync(p('clean.json')), false);
  fs.writeFileSync(p('raw.json'), JSON.stringify({ site: [] }));
  fs.writeFileSync(p('exc.json'), JSON.stringify([{ pluginid: 'x' }]));
  assert.equal(cli('evaluate', p('raw.json'), p('exc.json'), p('clean.json'), p('sum.md')).status, 1);
  assert.equal(fs.existsSync(p('clean.json')), false);
  fs.rmSync(dir, { recursive: true });
});

test('NFR-18@beta criterion «Безпека»: an unknown risk code fails closed as High', () => {
  assert.equal(sanitizeReport({ site: [{ alerts: [{ pluginid: '1', riskcode: '9' }] }] }).alerts[0].risk, 'High');
});

