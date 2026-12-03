// PRC-02@PoC: impact analysis by criteria and the pipeline facts behind the change process. The fixture is a
// chain A <- B <- C of PoC slices, an extension in PoC v2, two slices sharing a screen, and mentions in docs/ux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildModel } from '../lib/model.mjs';
import { computeImpact, renderImpact } from '../lib/impact.mjs';
import { makeRegistries } from '../lib/registries.mjs';
import { main } from '../index.mjs';
import { ownerApprovalNeeded, ownerDecisionFiles } from '../../pr-rules/lib/paths.mjs';
import { corpus, card, slice, req, generalAndArc } from './helpers.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const files = {
  ...generalAndArc(),
  'bud/BUD-01.md': card('BUD-01', ['PoC', 'PoC v2']),
  'bud/BUD-01.poc.md': slice('BUD-01', 'PoC', { Дизайн: ['S-121'], 'Спільні правила': ['П-17'], Сценарії: ['UC-BUD-99'] }),
  'bud/BUD-01.poc-v2.md': slice('BUD-01', 'PoC v2', { Розширює: ['BUD-01@PoC'] }),
  'bud/BUD-02.md': card('BUD-02', ['PoC']),
  'bud/BUD-02.poc.md': slice('BUD-02', 'PoC', { 'Залежить від': ['BUD-01@PoC'] }),
  'bud/BUD-03.md': card('BUD-03', ['PoC']),
  'bud/BUD-03.poc.md': slice('BUD-03', 'PoC', { 'Залежить від': ['BUD-02@PoC'] }),
  'bud/BUD-04.md': card('BUD-04', ['PoC']),
  'bud/BUD-04.poc.md': slice('BUD-04', 'PoC', { Дизайн: ['S-121'] }),
  'bud/BUD-05.md': card('BUD-05', ['PoC']),
  'bud/BUD-05.poc.md': slice('BUD-05', 'PoC', { 'Залежить від': ['BUD-04@PoC'] }),
  'bud/BUD-06.md': req('BUD-06', { release: '**Реліз:** PoC · **Пріоритет:** M' }),
};
const reg = makeRegistries({
  screens: ['S-121'],
  useCases: ['UC-BUD-99'],
  uxDocs: [
    { rel: 'docs/ux/screen-map.md', lines: ['| S-121 | screen | Бюджет | | | PoC | BUD-01, BUD-06 |'] },
    { rel: 'docs/ux/use-cases/UC-BUD.md', lines: ['x', 'Сценарій спирається на BUD-01.'] },
  ],
});
const model = buildModel(corpus(files));
const impact = (t) => computeImpact(model, reg, t);
const sids = (imp) => imp.slices.map((a) => a.slice.sid);

test('PRC-02@PoC AC1: a slice A with B depending on it and C depending on B: B is «Залежить від», C passed through B', () => {
  const imp = impact('BUD-01@PoC');
  const b = imp.slices.find((a) => a.slice.sid === 'BUD-02@PoC');
  const c = imp.slices.find((a) => a.slice.sid === 'BUD-03@PoC');
  assert.match(b.why, /Залежить від/);
  assert.match(c.why, /Залежить від/);
  assert.equal(c.via, 'BUD-02@PoC');
  assert.match(renderImpact(imp), /\| BUD-03@PoC \| PoC \| мігровано \| «Залежить від» BUD-02@PoC \| BUD-02@PoC \|/);
});

test('PRC-02@PoC AC2: the PoC v2 slice that extends the PoC slice is listed with the reason «Розширює»', () => {
  const ext = impact('BUD-01@PoC').slices.find((a) => a.slice.sid === 'BUD-01@PoC v2');
  assert.equal(ext.why, '«Розширює» BUD-01@PoC');
});

test('PRC-02@PoC AC3: a screen shared by two slices lists both, and the slices that depend on them', () => {
  const got = sids(impact('S-121'));
  for (const s of ['BUD-01@PoC', 'BUD-04@PoC', 'BUD-02@PoC', 'BUD-05@PoC']) assert.ok(got.includes(s), s);
});

test('PRC-02@PoC AC4: a general rule lists the slice that cites it and reminds about the traceability files and the release-features table', () => {
  const imp = impact('П-17');
  assert.ok(sids(imp).includes('BUD-01@PoC'));
  const md = renderImpact(imp);
  assert.match(md, /not committed; to look at them, generate on demand: node tools\/req-check\/index\.mjs --traceability/);
  assert.match(md, /Release-features Google Sheet/);
});

test('PRC-02@PoC AC5: an unknown target is null in the library and an error naming the target on the command line', () => {
  assert.equal(impact('NOPE-99'), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prc02-'));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const p = path.join(root, 'docs/requirements', rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }
    assert.throws(() => main(['--root', root, '--impact', 'NOPE-99'], () => {}), /NOPE-99.*not a known/s);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('PRC-02@PoC AC6: mentions of a requirement in the screen map and in a use case are listed with file and line', () => {
  const imp = impact('BUD-01');
  assert.deepEqual(imp.mentions.map((m) => [m.file, m.line]), [['docs/ux/screen-map.md', 1], ['docs/ux/use-cases/UC-BUD.md', 2]]);
  const md = renderImpact(imp);
  assert.match(md, /docs\/ux\/screen-map\.md:1 — BUD-01/);
  assert.match(md, /docs\/ux\/use-cases\/UC-BUD\.md:2 — BUD-01/);
});

test('PRC-02@PoC FR 2: impact is computed for a slice, requirement, screen, board, rule, scenario and module, and tests and modules of the affected slices are named', () => {
  const kinds = ['BUD-01@PoC', 'BUD-01', 'S-121', 'П-17', 'UC-BUD-99', 'budget'].map((t) => [t, impact(t)?.kind]);
  for (const [t, k] of kinds) assert.ok(k, t);
  assert.equal(new Set(kinds.map(([, k]) => k)).size, 6);
  assert.deepEqual(impact('budget').modules, ['budget']);
});

test('PRC-02@PoC FR 3: the report lists affected slices with the reason and the path, files, screens, scenarios and mentions', () => {
  const md = renderImpact(impact('BUD-01'));
  assert.match(md, /^# Impact of BUD-01 \(requirement\)/);
  assert.match(md, /BUD-01@PoC v2/);
  assert.match(md, /UC-BUD-99/);
  assert.match(md, /S-121/);
});

test('PRC-02@PoC FR 8: a requirement that is not migrated is listed separately as «не мігровано» and checked by hand', () => {
  const imp = impact('BUD-06');
  assert.deepEqual(imp.notMigrated, ['BUD-06']);
  assert.match(renderImpact(imp), /не мігровано/);
});

test('PRC-02@PoC FR 9: generated views are regenerated and committed, traceability and the report are generated and never committed', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  assert.match(wf, /--quiet --views --traceability --report/);
  assert.match(wf, /git ls-files -- docs\/traceability docs\/validation\/req-check-report\.md/);
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /docs\/traceability/);
  assert.match(ignore, /req-check-report\.md/);
});

test('PRC-02@PoC FR 10: a PR that changes a requirement needs the decision line in the body: the label owner-decision is set from the file paths', () => {
  assert.deepEqual(ownerDecisionFiles([{ filename: 'docs/requirements/bud/BUD-16.md' }]), ['docs/requirements/bud/BUD-16.md']);
  assert.deepEqual(ownerDecisionFiles([{ filename: 'apps/web/src/a.ts' }]), []);
});

test('PRC-02@PoC AC9: a PR that changes a deploy workflow needs the approval of the owner; an application file does not', () => {
  const deploy = ownerApprovalNeeded([{ filename: '.github/workflows/deploy-production.yml' }]);
  assert.equal(deploy.required, true);
  assert.ok(deploy.reasons.length > 0);
  assert.equal(ownerApprovalNeeded([{ filename: 'apps/web/src/a.ts' }]).required, false);
});

test('PRC-02@PoC EC1: a deleted board: impact by the board name lists every slice that names it', () => {
  const boardFiles = {
    ...files,
    'bud/BUD-04.poc.md': slice('BUD-04', 'PoC', { Дизайн: ['PocPlanBudget'] }),
    'bud/BUD-05.poc.md': slice('BUD-05', 'PoC', { Дизайн: ['PocPlanBudget'] }),
  };
  const imp = computeImpact(buildModel(corpus(boardFiles)), reg, 'PocPlanBudget');
  assert.deepEqual(sids(imp), ['BUD-04@PoC', 'BUD-05@PoC']);
});

test('PRC-02@PoC EC2: a change that touches only a not migrated requirement shows it as «не мігровано» and still searches mentions in docs/ux', () => {
  const imp = impact('BUD-06');
  assert.deepEqual(imp.notMigrated, ['BUD-06']);
  assert.deepEqual(imp.mentions.map((m) => m.file), ['docs/ux/screen-map.md']);
});

test('PRC-02@PoC EC3: impact is computed for a wording-only change too, and a slice whose text does not cite the target is not listed', () => {
  const imp = impact('BUD-02@PoC');
  assert.deepEqual(sids(imp), ['BUD-02@PoC', 'BUD-03@PoC']);
  assert.ok(!sids(imp).includes('BUD-01@PoC'));
});
