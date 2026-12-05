// Survivors of the PR #1066 security review mutants (owner decision 2026-12-04, answer а): the sca CLI is fail-closed
// when pnpm audit gives no output; dev-only classification keys on advisory and package; annotations escape CR and
// property separators; error text from the registry cannot start a workflow command; an unknown severity or an empty
// production run fails the job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSca, summarize } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'index.mjs');
const CLEAN = readFileSync(join(HERE, 'fixtures', 'audit', 'prod-clean.json'), 'utf8');
const list = () => ({ sast: [], sca: [] });
const adv = (id, pkg, severity, versions, title = 't') => ({
  github_advisory_id: id,
  module_name: pkg,
  severity,
  title,
  url: 'u',
  findings: versions.map((version) => ({ version, paths: [`.>${pkg}`] })),
});
const meta = (n) => ({ metadata: { totalDependencies: n } });

// Runs `index.mjs sca` with a fake pnpm on PATH: `prod` / `full` are the stdout of the two runs (null: none), both exit 1.
function scaWith(prod, full) {
  const dir = mkdtempSync(join(tmpdir(), 'ws-pnpm-audit-'));
  try {
    if (prod !== null) writeFileSync(join(dir, 'prod.out'), prod);
    if (full !== null) writeFileSync(join(dir, 'full.out'), full);
    const fake = join(dir, 'pnpm');
    writeFileSync(
      fake,
      `#!/bin/sh\ncase " $* " in *" --prod "*) f="${dir}/prod.out" ;; *) f="${dir}/full.out" ;; esac\n[ -f "$f" ] && cat "$f"\nexit 1\n`,
    );
    chmodSync(fake, 0o755);
    return spawnSync(process.execPath, [CLI, 'sca'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the sca CLI fails when pnpm audit --prod exits non-zero with no output', () => {
  const run = scaWith(null, CLEAN);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /::error::pnpm audit --prod: unexpected output/);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the sca CLI fails when the all-dependencies run exits non-zero with no output', () => {
  const run = scaWith(CLEAN, null);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /::error::pnpm audit \(all dependencies\): unexpected output/);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the sca CLI reads both runs when they give a report (the harness reaches the audit)', () => {
  const run = scaWith(CLEAN, CLEAN);
  assert.doesNotMatch(run.stdout, /unexpected output/);
  assert.match(run.stdout, /SCA: 0 blocking/);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: one advisory over two packages — the version of the other package seen only in dev warns', () => {
  const prod = { advisories: { 1: adv('GHSA-aaaa-bbbb-cccc', 'ws-fake-a', 'high', ['1.0.0']) } };
  const full = { advisories: { 1: adv('GHSA-aaaa-bbbb-cccc', 'ws-fake-a', 'high', ['1.0.0']), 2: adv('GHSA-aaaa-bbbb-cccc', 'ws-fake-b', 'high', ['1.0.0']) } };
  const r = evaluateSca(prod, list(), { full });
  assert.deepEqual(r.blocking.map((f) => f.package), ['ws-fake-a']);
  assert.deepEqual(r.devOnly.map((f) => f.package), ['ws-fake-b']);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: a carriage return or a property separator from the registry stays escaped', () => {
  const a = adv('GHSA-x:y,z', 'ws-fake', 'high', ['1.0.0'], 'x\r::error::forged');
  const s = summarize('sca', evaluateSca({ advisories: {} }, list(), { full: { advisories: { 1: a } } }), []);
  assert.equal(s.warnings.length, 1);
  assert.doesNotMatch(s.warnings[0], /\r/);
  assert.match(s.warnings[0], /^::warning title=GHSA-x%3Ay%2Cz \(high%2C dev-only\)::/);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: registry error text with a newline cannot start a new workflow command', () => {
  const bad = { error: { code: 'ERR_PNPM_AUDIT_BAD_RESPONSE', message: 'x\n::warning::forged' } };
  const s = summarize('sca', evaluateSca(bad, list(), { full: { advisories: {} } }), []);
  assert.equal(s.ok, false);
  for (const a of s.annotations) assert.doesNotMatch(a, /\n/);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: an advisory with an unknown severity fails the job instead of passing as below High', () => {
  for (const severity of ['HIGH', 'severe', undefined]) {
    const prodBad = summarize('sca', evaluateSca({ advisories: { 1: adv('GHSA-1111-2222-3333', 'ws-fake', severity, ['1.0.0']) } }, list(), { full: { advisories: {} } }), []);
    assert.equal(prodBad.ok, false, String(severity));
    const fullBad = summarize('sca', evaluateSca({ advisories: {} }, list(), { full: { advisories: { 1: adv('GHSA-1111-2222-3333', 'ws-fake', severity, ['1.0.0']) } } }), []);
    assert.equal(fullBad.ok, false, String(severity));
  }
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: a production run that audited nothing fails instead of turning production Highs into dev-only warnings', () => {
  const full = { advisories: { 1: adv('GHSA-1111-2222-3333', 'ws-fake', 'high', ['1.0.0']) }, ...meta(423) };
  for (const n of [0, 500]) {
    const s = summarize('sca', evaluateSca({ advisories: {}, ...meta(n) }, list(), { full }), []);
    assert.equal(s.ok, false, String(n));
    assert.match(s.annotations.join('\n'), /production run is not trustworthy/);
  }
  assert.equal(summarize('sca', evaluateSca({ advisories: {}, ...meta(108) }, list(), { full }), []).ok, true);
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the sca CLI fails when either run gives a report without a dependency count', () => {
  const noCount = JSON.stringify({ advisories: {} });
  for (const [prod, full] of [[noCount, CLEAN], [CLEAN, noCount]]) {
    const run = scaWith(prod, full);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /::error::pnpm audit .*has no dependency count/);
  }
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the sca CLI fails when a dependency count is not an integer', () => {
  const withCount = (n) => JSON.stringify({ advisories: {}, metadata: { totalDependencies: n } });
  for (const bad of ['108', 1.5]) {
    for (const [prod, full] of [[withCount(bad), withCount(200)], [withCount(100), withCount(bad)]]) {
      const run = scaWith(prod, full);
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stdout, /::error::pnpm audit .*has no dependency count/);
    }
  }
});

test('CICD-02@PoC FR 14 «Вразливості залежностей»: the dependency-count error names only the run whose count is bad, and a good pair is not flagged', () => {
  const withCount = (n) => JSON.stringify({ advisories: {}, metadata: { totalDependencies: n } });
  const countErrors = (run) => run.stdout.split('\n').filter((l) => /has no dependency count/.test(l));
  for (const bad of ['108', 1.5]) {
    const inProd = countErrors(scaWith(withCount(bad), withCount(200)));
    assert.equal(inProd.length, 1, inProd.join('\n'));
    assert.match(inProd[0], /pnpm audit --prod:/);
    const inFull = countErrors(scaWith(withCount(100), withCount(bad)));
    assert.equal(inFull.length, 1, inFull.join('\n'));
    assert.match(inFull[0], /pnpm audit \(all dependencies\):/);
  }
  assert.deepEqual(countErrors(scaWith(withCount(100), withCount(200))), []);
});
