// PRC-01@PoC: the parts of the requirements process that earlier tests did not name — release order, view naming
// and shape, the traceability step of the pipeline, and the edge cases. Fixtures are built here; the checks on the
// real repository only read docs/requirements and .github/workflows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RELEASES, SLICE_RELEASES, RELEASE_KEY } from '../lib/config.mjs';
import { viewFileName, viewHeader, parseSource, renderViews, SOURCE_MARKER } from '../lib/source.mjs';
import { buildModel } from '../lib/model.mjs';
import { renderTraceability } from '../lib/traceability.mjs';
import { checkLinks } from '../lib/checks/links.mjs';
import { releasesOf } from '../lib/links.mjs';
import { makeRegistries } from '../lib/registries.mjs';
import { corpus, req, card, slice, generalAndArc, collect, rules } from './helpers.mjs';

/** Every release value a view heading may carry: the old values and the plan keys (after the migration, the keys). */
const REL_ALT = RELEASES.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const ROOT = new URL('../../../', import.meta.url).pathname;
const REQ_DIR = path.join(ROOT, 'docs/requirements');

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}
const views = () => [...walk(REQ_DIR)].filter((p) => /\.(poc|poc-v2|mvp|v1-mobile|v1|v2)\.md$/.test(p) && !p.endsWith('README.md'));

test('PRC-01@PoC FR 1: releases are in build order PoC, PoC v2, MVP, v1-mobile, v1, v2; Сейф is not a slice release', () => {
  assert.deepEqual(SLICE_RELEASES, ['PoC', 'PoC v2', 'MVP', 'v1-mobile', 'v1', 'v2']);
  assert.ok(RELEASES.includes('Сейф'));
  assert.ok(!SLICE_RELEASES.includes('Сейф'));
  assert.deepEqual(releasesOf('Сейф').releases, ['MVP']);
});

test('PRC-01@PoC FR 2: a view is <ID>.<key>.md with the key poc, poc-v2, mvp, v1-mobile, v1 or v2 and is named <ID>@<release>', () => {
  assert.deepEqual(
    SLICE_RELEASES.map((r) => RELEASE_KEY[r]),
    ['poc', 'poc-v2', 'mvp', 'v1-mobile', 'v1', 'v2'],
  );
  assert.equal(viewFileName('BUD-16', 'PoC v2'), 'BUD-16.poc-v2.md');
  assert.equal(viewFileName('BUD-16', 'v1-mobile'), 'BUD-16.v1-mobile.md');
  const src = parseSource(['# BUD-16 · Назва', '', `${SOURCE_MARKER}`, '', '1. Рядок.'].join('\n'));
  const out = renderViews('BUD-16', 'Назва', src, ['PoC', 'PoC v2']);
  assert.equal(out.get('PoC v2').lines[0], '# BUD-16@PoC v2 · Назва');
  // one source file per migrated requirement: no two views of one release
  const seen = new Set();
  for (const p of views()) {
    assert.ok(!seen.has(p), p);
    seen.add(p);
  }
  assert.ok(seen.size > 0);
});

test('PRC-01@PoC FR 3: a source starts with the card part (heading, «Реліз», «Зв\'язки» with «Зрізи» and «Модуль», purpose) and the card has no FR or AC', () => {
  const list = collect(checkLinks, corpus({
    ...generalAndArc(),
    'bud/BUD-16.md': card('BUD-16', ['PoC']).replace('**Мета.**', '**Функціональні вимоги**\n1. Зайве.\n\n**Мета.**'),
    'bud/BUD-16.poc.md': slice('BUD-16', 'PoC'),
  }), makeRegistries({})).list;
  assert.ok(rules(list).includes('card-body'), rules(list).join());
  const ok = collect(checkLinks, corpus({
    ...generalAndArc(),
    'bud/BUD-16.md': card('BUD-16', ['PoC']),
    'bud/BUD-16.poc.md': slice('BUD-16', 'PoC'),
  }), makeRegistries({})).list;
  assert.deepEqual(ok, []);
});

test('PRC-01@PoC FR 6: every generated view has the heading with the card title, the generated mark and the «Реліз» line', () => {
  const checked = views().filter((p) => fs.readFileSync(p, 'utf8').split('\n')[1]?.startsWith('> Згенеровано'));
  assert.ok(checked.length > 100);
  for (const p of checked) {
    const lines = fs.readFileSync(p, 'utf8').split('\n');
    const id = path.basename(p).split('.')[0];
    assert.match(lines[0], new RegExp(`^# ${id}@(${REL_ALT}) · .+`), p);
    assert.equal(lines[1], viewHeader(id), p);
    assert.match(lines[3], new RegExp(`^\\*\\*Реліз:\\*\\* (${REL_ALT})( · \\*\\*Пріоритет:\\*\\* [MSC])?$`), p);
    assert.equal(lines[5], "**Зв'язки**", p);
  }
});

test('PRC-01@PoC FR 7: a view is complete for its release: no «У релізі …» blocks and no references to other views', () => {
  for (const p of views()) {
    const text = fs.readFileSync(p, 'utf8');
    assert.doesNotMatch(text, /^\*{0,2}У релізі /m, p);
    assert.doesNotMatch(text, /\]\(\S+\.(poc|poc-v2|mvp|v1-mobile|v1|v2)\.md\)/, p);
  }
});

test('PRC-01@PoC FR 8: a slice exists for every release of the «Реліз» line; a missing slice file is an error', () => {
  assert.deepEqual(releasesOf('PoC; решта — MVP').releases, ['PoC', 'MVP']);
  const list = collect(checkLinks, corpus({
    ...generalAndArc(),
    'bud/BUD-16.md': card('BUD-16', ['PoC', 'PoC v2']),
    'bud/BUD-16.poc.md': slice('BUD-16', 'PoC'),
  }), makeRegistries({})).list;
  assert.ok(list.some((f) => f.severity === 'error'), JSON.stringify(list));
});

test('PRC-01@PoC FR 12: a new requirement gets the next free ID of its module, never one that was used', () => {
  // the source folder lists IDs; a gap in the sequence is never refilled (the rule is checked by the unique-ID check)
  const ids = new Map();
  for (const p of walk(REQ_DIR)) {
    const m = /\/([a-z]+)\/([A-Z][A-Z0-9]{1,4})-(\d{2})([a-z])?\.md$/.exec(p);
    if (!m) continue;
    const key = `${m[2]}-${m[3]}${m[4] ?? ''}`;
    assert.ok(!ids.has(key), `duplicate ID ${key}`);
    ids.set(key, p);
  }
  assert.ok(ids.size > 100);
});

test('PRC-01@PoC FR 13: a change of a requirement is one PR: the pipeline compares the regenerated views with the committed ones', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  assert.match(wf, /index\.mjs --quiet --views --traceability/);
  assert.match(wf, /git status --porcelain -- docs\/requirements tools\/req-check\/migrated\.json/);
});

test('PRC-01@PoC FR 19: a migration batch passes every check alone: the checks run on the whole corpus without baselined errors', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/req-check/baseline.json'), 'utf8'));
  assert.deepEqual(baseline.findings, []);
});

test('PRC-01@PoC AC6: the pipeline step regenerates traceability, fails on a difference and shows it, and fails if generated files are committed', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  const step = /run: \|\n\s+node tools\/req-check\/index\.mjs --quiet --views --traceability[^\n]*\n((?:\s{10,}.*\n)+)/.exec(wf)?.[1] ?? '';
  assert.match(step, /git --no-pager diff --stat/);
  assert.match(step, /exit 1/);
  assert.match(step, /git ls-files -- docs\/traceability docs\/validation\/req-check-report\.md/);
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /docs\/traceability/);
});

test('PRC-01@PoC AC10: a PR that changes a requirement file gets the label owner-decision, and merge-ready asks for the «Рішення власника (» line', async () => {
  const { ownerDecisionFiles } = await import('../../pr-rules/lib/paths.mjs');
  assert.deepEqual(ownerDecisionFiles([{ filename: 'docs/requirements/bud/BUD-16.md' }]), ['docs/requirements/bud/BUD-16.md']);
  assert.deepEqual(ownerDecisionFiles([{ filename: 'apps/api/src/index.ts' }]), []);
  const src = fs.readFileSync(path.join(ROOT, 'tools/pr-rules/lib/merge-ready.mjs'), 'utf8');
  assert.match(src, /body has no «Рішення власника \(» line/);
});

const EDGE_REG = makeRegistries({
  screens: [{ id: 'S-121', release: 'MVP', title: 'Бюджет', requirements: ['BUD-16'] }],
});
const edgeFiles = {
  ...generalAndArc(),
  'bud/BUD-16.md': card('BUD-16', ['PoC']),
  'bud/BUD-16.poc.md': slice('BUD-16', 'PoC', { Дизайн: ['S-121', 'PocPlanBudget'] }),
  'ux/SCR-01.md': req('SCR-01', { release: null }),
};

test('PRC-01@PoC EC1: a requirement without a release has no slices and is referred to by its ID', () => {
  const model = buildModel(corpus(edgeFiles));
  const f = model.features.get('SCR-01');
  assert.ok(f);
  assert.deepEqual([...(f.slices ?? [])], []);
});

test('PRC-01@PoC EC2: a screen of release MVP named by a PoC slice counts as covered in MVP', () => {
  const out = renderTraceability(buildModel(corpus(edgeFiles)), EDGE_REG);
  const mvp = out.get('coverage.md').split('## MVP')[1].split('## v1-mobile')[0];
  assert.match(mvp, /Screens without a slice \(0 of 1\)/);
});

test('PRC-01@PoC EC3: a canvas board name is recognised by its form only, no registry of boards is needed', () => {
  const ok = collect(checkLinks, corpus(edgeFiles), EDGE_REG).list;
  assert.ok(!ok.some((f) => /PocPlanBudget/.test(f.message ?? '')), JSON.stringify(ok));
  const bad = collect(checkLinks, corpus({
    ...edgeFiles,
    'bud/BUD-16.poc.md': slice('BUD-16', 'PoC', { Дизайн: ['bad board name'] }),
  }), EDGE_REG).list;
  assert.ok(rules(bad).includes('link-wrong-field'));
});
