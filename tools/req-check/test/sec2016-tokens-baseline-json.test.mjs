// Security review #2016: check 8 «tokens» findings are never accepted through baseline.json — the only allowance is
// token-baseline.txt, which CI keeps from growing (--check-token-baseline). Otherwise `--update-baseline` absorbs a new
// hex or px value and CI stays green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { applyBaseline, makeBaseline } from '../lib/baseline.mjs';
import { main } from '../index.mjs';

const tokenFinding = { id: 'tokens/token-literal/docs/requirements/cmp/CMP-40.md/#A1B2C3', check: 'tokens', rule: 'token-literal', severity: 'error', file: 'docs/requirements/cmp/CMP-40.md', line: 24, message: 'hex colour #A1B2C3 outside a token table' };
const otherFinding = { id: 'links/x/docs/requirements/cmp/CMP-40.md', check: 'links', rule: 'x', severity: 'error', file: 'docs/requirements/cmp/CMP-40.md', line: 1, message: 'm' };

test('sec2016: --update-baseline does not write a tokens finding into baseline.json', () => {
  const doc = makeBaseline([tokenFinding, otherFinding]);
  assert.deepEqual(doc.findings.map((f) => f.id), [otherFinding.id]);
});

test('sec2016: a tokens finding listed in baseline.json stays an error (and its entry is stale)', () => {
  const { findings, stale } = applyBaseline([tokenFinding, otherFinding], { findings: [{ id: tokenFinding.id }, { id: otherFinding.id }] });
  assert.equal(findings.find((f) => f.check === 'tokens').baselined, undefined);
  assert.equal(findings.find((f) => f.check === 'links').baselined, true);
  assert.deepEqual(stale, [tokenFinding.id]);
});

// Fail-closed base ref (non-blocking finding).
test('sec2016: --check-token-baseline fails closed when the base ref is unknown (shallow or missing fetch)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-ref-'));
  try {
    const file = path.join(root, 'tools/req-check/token-baseline.txt');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# header\na.md|4 px\n');
    const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'head');
    const logs = [];
    assert.equal(main(['--check-token-baseline', 'origin/no-such-branch', '--root', root], (l) => logs.push(l)), 1);
    assert.ok(logs.some((l) => l.includes('is not a commit')));
    git('tag', 'base');
    assert.equal(main(['--check-token-baseline', 'base', '--root', root], () => {}), 0, 'a known base without growth passes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

