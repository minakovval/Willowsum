// NFR-18@beta criterion «Безпека» (C14a): the ZAP scan of the deployed app — target, report without personal data,
// blocking threshold, exceptions with a justification. Synthetic report, nothing is run against any host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkExceptions, checkTarget, evaluate, personalDataIn, sanitizeReport } from '../zap-report.mjs';

const TODAY = '2026-12-20';
const alert = (pluginid, riskcode, uri = 'https://app.example.org/api/v1/accounts') => ({
  pluginid, alert: `Alert ${pluginid}`, name: `Alert ${pluginid}`, riskcode: String(riskcode), confidence: '2', count: '1',
  desc: 'long text', solution: 'text', otherinfo: 'maria@example.org',
  instances: [{ uri: `${uri}?token=abc123abc123abc123abc123abc123abc123`, method: 'GET', param: 'q', evidence: 'maria@example.org', attack: 'x' }],
});
const zap = (...alerts) => ({ site: [{ '@name': 'https://app.example.org', alerts }] });
const exception = (over = {}) => ({ pluginid: '10038', reason: 'The header is added by the edge in the next release; tracked in the plan.', added: '2026-12-01', expires: '2027-01-15', ...over });

test('NFR-18@beta criterion «Безпека»: the target is a bare https origin of a public host name', () => {
  assert.equal(checkTarget('https://app.example.org').origin, 'https://app.example.org');
  for (const bad of ['http://app.example.org', 'https://app.example.org/path', 'https://app.example.org/?a=1', 'https://u:p@app.example.org', 'https://203.0.113.5', 'https://localhost', 'https://app.example.org:8443', '', undefined, 'not a url'])
    assert.equal(checkTarget(bad).ok, false, String(bad));
});

test('NFR-18@beta criterion «Безпека»: the published report keeps names, risk, counts and id-free paths, and no evidence, parameters, host or e-mail', () => {
  const clean = sanitizeReport(zap(alert('1', 3, 'https://app.example.org/api/v1/accounts/0b9a8c7e-1111-4222-8333-444455556666/maria%40example.org')));
  const text = JSON.stringify(clean);
  assert.deepEqual(clean.alerts[0].instances, [{ method: 'GET', path: '/api/v1/accounts/:id/:id' }]);
  assert.equal(clean.alerts[0].risk, 'High');
  for (const leak of ['maria', 'evidence', 'token=', 'abc123', 'app.example.org', 'long text', 'attack']) assert.ok(!text.includes(leak), leak);
  assert.equal(personalDataIn(text), false);
  assert.equal(personalDataIn('contact maria@example.org'), true);
  assert.equal(personalDataIn('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'), true);
});

test('NFR-18@beta criterion «Безпека»: a High alert blocks, Medium and lower do not; the threshold is High and above', () => {
  const v = (...a) => evaluate(sanitizeReport(zap(...a)), new Set());
  assert.equal(v(alert('1', 3)).ok, false);
  assert.equal(v(alert('1', 2), alert('2', 1), alert('3', 0)).ok, true);
  assert.equal(v().ok, true);
  assert.equal(v(alert('1', 3)).threshold, 'High');
});

test('NFR-18@beta criterion «Безпека»: an exception needs a 30-character justification, dates and an expiry within 90 days; an expired one stops applying', () => {
  assert.deepEqual(checkExceptions([exception()], TODAY).errors, []);
  assert.ok(checkExceptions([exception()], TODAY).active.has('10038'));
  for (const bad of [{ reason: 'too short' }, { reason: undefined }, { expires: '2027-06-01' }, { expires: '2026-11-01' }, { added: 'yesterday' }, { pluginid: 'abc' }])
    assert.notDeepEqual(checkExceptions([exception(bad)], TODAY).errors, [], JSON.stringify(bad));
  assert.notDeepEqual(checkExceptions([exception(), exception()], TODAY).errors, [], 'a plugin listed twice');
  assert.notDeepEqual(checkExceptions({}, TODAY).errors, []);
  assert.equal(checkExceptions([exception({ expires: '2026-12-19' })], TODAY).active.size, 0, 'expired');
  assert.ok(checkExceptions([exception({ expires: TODAY })], TODAY).active.has('10038'), 'still applies on its expiry day');
  const clean = sanitizeReport(zap(alert('10038', 3)));
  assert.equal(evaluate(clean, checkExceptions([exception()], TODAY).active).ok, true);
  assert.equal(evaluate(clean, checkExceptions([exception({ expires: '2026-12-19' })], TODAY).active).ok, false);
});

test('NFR-18@beta criterion «Безпека» (C14a; CICD-08@cloud п. 2 stays open): the CLI writes only the sanitised report and the summary, and fails on a blocking alert', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zap-'));
  const p = (n) => path.join(dir, n);
  fs.writeFileSync(p('raw.json'), JSON.stringify(zap(alert('1', 3), alert('2', 1))));
  fs.writeFileSync(p('exc.json'), '[]');
  const run = (...a) => spawnSync('node', [new URL('../zap-report.mjs', import.meta.url).pathname, ...a], { encoding: 'utf8' });
  const r = run('evaluate', p('raw.json'), p('exc.json'), p('clean.json'), p('sum.md'));
  assert.equal(r.status, 1);
  assert.ok(!fs.readFileSync(p('clean.json'), 'utf8').includes('maria'));
  assert.match(fs.readFileSync(p('sum.md'), 'utf8'), /blocked/);
  fs.writeFileSync(p('raw.json'), JSON.stringify(zap(alert('2', 1))));
  assert.equal(run('evaluate', p('raw.json'), p('exc.json'), p('clean.json'), p('sum.md')).status, 0);
  assert.equal(run('check-target', 'http://app.example.org').status, 1);
  assert.equal(run('check-target', 'https://app.example.org').status, 0);
  fs.rmSync(p('clean.json'));
  fs.writeFileSync(p('raw.json'), JSON.stringify(zap({ ...alert('2', 1), name: 'Leak maria@example.org' })));
  assert.equal(run('evaluate', p('raw.json'), p('exc.json'), p('clean.json'), p('sum.md')).status, 1, 'a sanitised report that still holds an e-mail is not published');
  assert.equal(fs.existsSync(p('clean.json')), false);
  fs.rmSync(dir, { recursive: true });
});

test('NFR-18@beta criterion «Безпека»: the committed exception list is valid', () => {
  const list = JSON.parse(fs.readFileSync(new URL('../../../.github/zap/exceptions.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkExceptions(list, TODAY).errors, []);
});
