// Створено: 2026-12-04
// req-check reads the requirement tree AFTER the release migration (relkeys-2; lead decision on #1012, review B1):
// slices, references, «Реліз:» lines, tags, fingerprints and test mentions carry the keys of docs/plans/releases.md
// (`poc`, `accounts` …) instead of the old values. Criterion (1): a copy of docs/requirements migrated by
// migrate-releases.mjs passes every check with the same item counts as the unmigrated copy. Criterion (2): the real tree
// is never migrated here (copies in the OS temp folder only) and still passes unchanged. Never writes under docs/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main as reqCheck } from '../index.mjs';
import { main as migrate } from '../migrate-releases.mjs';
import { SLICE_RELEASES, PLAN_RELEASE_KEYS, KEYS_BEFORE_POC_V2, MODEL_RELEASES, RELEASE_KEY } from '../lib/config.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
/** The old slice values → one key each (the shape of the owner's map; the test only needs a valid one). Valid means in
 * build order and not after a key the tree already names: ANL-01@analytics depends on LEG-01@v2 (old values come before
 * the keys), so v1 and v2 map before `analytics`. */
const KEY_OF = { 'PoC v2': 'accounts', MVP: 'budget', 'v1-mobile': 'web-mobile', v1: 'capital-1', v2: 'capital-2' };
const OLD_OF_FILE = { 'poc-v2': 'PoC v2', mvp: 'MVP', 'v1-mobile': 'v1-mobile', v1: 'v1', v2: 'v2' };

/** The build order of the releases, composed here from the config's primitives (not read from MODEL_RELEASES, so a broken
 * MODEL_RELEASES fails the tests): PoC, the keys built before «PoC v2», the other old values, the other plan keys. */
const BUILD_ORDER = [
  SLICE_RELEASES[0], ...KEYS_BEFORE_POC_V2, ...SLICE_RELEASES.slice(1),
  ...PLAN_RELEASE_KEYS.filter((k) => k !== 'poc' && !KEYS_BEFORE_POC_V2.includes(k)),
];

/** The releases that have a slice file in the tree, in build order (read from the file names, not from req-check). */
function presentReleases(root) {
  const byKey = Object.fromEntries(Object.entries(RELEASE_KEY).map(([release, key]) => [key, release]));
  const found = new Set();
  const req = path.join(root, 'docs/requirements');
  for (const f of fs.readdirSync(req, { recursive: true })) {
    const m = /^[A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?\.([a-z0-9-]+)\.md$/.exec(path.basename(f));
    if (m && byKey[m[1]]) found.add(byKey[m[1]]);
  }
  return BUILD_ORDER.filter((r) => found.has(r));
}

/** Copy what req-check and the migration read: requirements, the release plan, docs/ux, every test file, and every
 * other path a «Перевіряється» line names (link-unknown-test checks that each exists). */
function copyTree() {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'relkeys2-'));
  for (const rel of ['docs/requirements', 'docs/ux', 'docs/plans/releases.md', 'tools/req-check/token-baseline.txt']) fs.cpSync(path.join(ROOT, rel), path.join(dst, rel), { recursive: true });
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name)) {
        fs.mkdirSync(path.dirname(path.join(dst, r)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, r), path.join(dst, r));
      }
    }
  };
  for (const top of ['apps', 'packages', 'tools']) walk(top);
  const req = path.join(ROOT, 'docs/requirements');
  for (const dir of fs.readdirSync(req, { recursive: true })) {
    if (!dir.endsWith('.md')) continue;
    for (const line of fs.readFileSync(path.join(req, dir), 'utf8').split('\n')) {
      if (!line.includes('Перевіряється:')) continue;
      for (const r of line.split('Перевіряється:')[1].split(',')) {
        const rel = r.trim().replace(/`/gu, '').replace(/^\.?\//u, '');
        if (!rel || rel === '—' || rel.includes('..')) continue;
        if (fs.existsSync(path.join(ROOT, rel)) && !fs.existsSync(path.join(dst, rel))) fs.cpSync(path.join(ROOT, rel), path.join(dst, rel), { recursive: true });
      }
    }
  }
  return dst;
}

/** The migration map of a tree: every non-PoC slice file → the key of its old value. */
function mapOf(root) {
  const slices = {};
  const req = path.join(root, 'docs/requirements');
  for (const dir of fs.readdirSync(req, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    for (const name of fs.readdirSync(path.join(req, dir.name))) {
      const m = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.(poc-v2|mvp|v1-mobile|v1|v2)\.md$/.exec(name);
      if (m) slices[`${m[1]}@${OLD_OF_FILE[m[2]]}`] = KEY_OF[OLD_OF_FILE[m[2]]];
    }
  }
  return { slices, rules: {} };
}

/** Run req-check in process on `root`; its exit code and printed lines. */
function run(root, ...args) {
  const lines = [];
  const code = reqCheck(['--root', root, ...args], (l) => lines.push(String(l)));
  return { code, lines, text: lines.join('\n') };
}

/** Every number a tree's checks report: the summary line, the views, mentions, fingerprints and coverage. */
function measure(root) {
  const check = run(root, '--views', '--traceability', '--traceability-dir', 'out/trace');
  const fp = run(root, '--check-fingerprints', '--coverage-json', 'out/cov.json', '--check-mentions');
  const cov = JSON.parse(fs.readFileSync(path.join(root, 'out/cov.json'), 'utf8'));
  const trace = (name) => fs.readFileSync(path.join(root, 'out/trace', name), 'utf8');
  return {
    check,
    fp,
    summary: check.lines.find((l) => /requirement files, \d+ slice files/.test(l)),
    views: check.lines.find((l) => l.includes('views written')),
    fingerprinted: /(\d+) fingerprinted items checked/.exec(fp.text)?.[1],
    releases: cov.releases,
    untestable: cov.untestable.map((u) => u.total),
    distinct: cov.distinct,
    itemKeys: cov.itemKeys,
    matrixRows: trace('matrix.md').split('\n').filter((l) => l.startsWith('| [')).length,
    traceFiles: fs.readdirSync(path.join(root, 'out/trace')).sort(),
  };
}

let fixture;
/** One unmigrated copy and one migrated copy of the real tree, measured once for the tests below. */
function trees() {
  if (fixture) return fixture;
  const before = copyTree();
  const after = copyTree();
  fs.writeFileSync(path.join(after, 'map.json'), JSON.stringify(mapOf(after)));
  const out = [];
  const migrated = migrate(['--map', path.join(after, 'map.json'), '--root', after, '--write'], { log: (l) => out.push(l), err: (l) => out.push(l) });
  fixture = { before, after, migrated, migrationLog: out.join('\n'), b: measure(before), a: measure(after) };
  return fixture;
}

test.after(() => {
  if (fixture) for (const d of [fixture.before, fixture.after]) fs.rmSync(d, { recursive: true, force: true });
});

test('relkeys-2 criterion (1): migrate-releases.mjs renames the slice files of a copy of docs/requirements to release keys', () => {
  const { after, migrated } = trees();
  assert.equal(migrated, 0);
  const bud = fs.readdirSync(path.join(after, 'docs/requirements/bud')).filter((n) => n.startsWith('BUD-16.'));
  assert.ok(bud.includes('BUD-16.budget.md') && bud.includes('BUD-16.family.md') && bud.includes('BUD-16.poc.md'), bud.join(', '));
  assert.ok(!bud.some((n) => /\.(poc-v2|mvp|v1)\.md$/.test(n)), bud.join(', '));
  assert.match(fs.readFileSync(path.join(after, 'docs/requirements/bud/BUD-16.md'), 'utf8'), /- Зрізи: BUD-16@poc, BUD-16@budget, /u);
});

test('relkeys-2 criterion (1): after the migration req-check (check run, --views) reports 0 errors and 0 warnings and exits 0', () => {
  const { a } = trees();
  assert.equal(a.check.code, 0, a.check.lines.filter((l) => /^(ERROR|WARNING)/.test(l)).slice(0, 10).join('\n'));
  assert.match(a.summary, / 0 new errors \(/);
  assert.match(a.summary, /; 0 warnings;/);
  assert.match(a.views, /\(0 files changed, 0 removed\)/);
});

test('relkeys-2 criterion (1): after the migration --check-mentions and --check-fingerprints report 0 errors and exit 0', () => {
  const { a } = trees();
  assert.equal(a.fp.code, 0, a.fp.lines.filter((l) => /^ERROR/.test(l)).slice(0, 10).join('\n'));
  assert.match(a.fp.text, /0 test mentions name no item\./);
  assert.match(a.fp.text, /0 test mentions name an item marked «не тестується»/);
  assert.match(a.fp.text, /fingerprinted items checked, 0 changed items; 0 items named by tests have no fingerprint yet .*; 0 errors\./);
});

test('relkeys-2 criterion (1): the same counts before and after — files, slices, fingerprinted items, coverage per release, traceability rows', () => {
  const { a, b, after } = trees();
  assert.equal(a.summary, b.summary);
  assert.equal(a.fingerprinted, b.fingerprinted);
  const rename = (r) => KEY_OF[r] ?? r; // the old values get their key; PoC and the keys already in the tree stay
  assert.deepEqual(a.releases, b.releases.map((r) => ({ ...r, release: rename(r.release) })));
  assert.deepEqual(a.releases.map((r) => r.release), presentReleases(after));
  assert.deepEqual(a.untestable, b.untestable);
  assert.deepEqual(a.distinct, b.distinct);
  assert.deepEqual(a.itemKeys, b.itemKeys);
  assert.equal(a.matrixRows, b.matrixRows);
  const files = ['README.md', 'coverage.md', 'matrix.md', ...presentReleases(after).map((r) => `release-${RELEASE_KEY[r]}.md`)];
  assert.deepEqual(a.traceFiles, files.sort());
});

test('relkeys-2 criterion (2): the unmigrated copy passes every check unchanged, and the real tree keeps its old slice files', () => {
  const { b, before } = trees();
  assert.equal(b.check.code, 0);
  assert.equal(b.fp.code, 0);
  assert.match(b.summary, / 0 new errors \(.*; 0 warnings;/);
  const present = presentReleases(before);
  assert.ok(present.includes('PoC') && present.includes('accounts'), present.join(', '));
  assert.deepEqual(b.releases.map((r) => r.release), present);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/requirements/bud/BUD-16.budget.md')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'docs/requirements/bud/BUD-16.accounts.md')));
});

test('relkeys-2 criterion (1): --views on the migrated copy removes a stale view named by a key that is not a slice of its source', () => {
  const { after } = trees();
  const p = path.join(after, 'docs/requirements/bud/BUD-16.accounts.md');
  fs.writeFileSync(p, '# stale\n');
  const r = run(after, '--views');
  assert.equal(r.code, 0);
  assert.ok(!fs.existsSync(p));
  assert.ok(r.lines.some((l) => /views written from \d+ sources \(0 files changed, 1 removed\)/.test(l)), r.lines.join('\n'));
});

test('relkeys-2 CLI exit code: a wrong «Розширює» in the migrated copy fails --views with exit 1 and names the key form', () => {
  const { after } = trees();
  const p = path.join(after, 'docs/requirements/bud/BUD-16.md');
  const text = fs.readFileSync(p, 'utf8');
  assert.ok(text.includes('Розширює: BUD-16@poc\n'), 'the migrated card extends BUD-16@poc');
  try {
    fs.writeFileSync(p, text.replace('Розширює: BUD-16@poc\n', 'Розширює: BUD-16@budget\n'));
    const r = run(after, '--views');
    assert.equal(r.code, 1);
    assert.ok(r.lines.some((l) => l.includes('[extends-invalid]') && l.includes('must be exactly BUD-16@poc,')), r.lines.filter((l) => l.startsWith('ERROR')).join('\n'));
  } finally {
    fs.writeFileSync(p, text);
    run(after, '--views');
  }
});

test('MODEL_RELEASES is the build order: PoC, KEYS_BEFORE_POC_V2, the other old values, the other plan keys, each once', () => {
  assert.deepEqual(MODEL_RELEASES, BUILD_ORDER);
  assert.equal(new Set(MODEL_RELEASES).size, MODEL_RELEASES.length);
});

test('MODEL_RELEASES lists the plan keys of docs/plans/releases.md in the row order of its release table', () => {
  const rows = fs.readFileSync(path.join(ROOT, 'docs/plans/releases.md'), 'utf8').split('\n')
    .map((l) => /^\| (\d+) \| ([a-z0-9-]+) \|/.exec(l)).filter(Boolean).map((m) => m[2]);
  assert.ok(rows.length > 2, rows.join(', '));
  assert.deepEqual(MODEL_RELEASES.map((r) => RELEASE_KEY[r]).filter((k) => rows.includes(k)), rows); // «PoC» is the key `poc`
});
