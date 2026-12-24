// Створено: 2026-12-23 · Оновлено: 2026-12-23
// A documents-only PR is nearly free (owner, 2026-12-23): which documents still need a review, the short
// description, and no heavy CI job.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiIntegrationNeeded, heavyDeferred, jobsToRun } from '../lib/ci-paths.mjs';
import { checkDescription } from '../lib/description.mjs';
import { isLightPr } from '../lib/light.mjs';
import { isDocumentsOnly, reviewedDocFiles } from '../lib/paths.mjs';

const files = (...names) => names.map((filename) => ({ filename, patch: '+x' }));

const REVIEWED = [
  'AGENTS.md', 'apps/api/AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', '.claude/skills/review-pr/SKILL.md', 'evaluator/README.md',
  'docs/requirements/acc/ACC-10.md', 'docs/requirements/vlt/VLT-01.poc.md', 'docs/requirements/cicd/CICD-01.md',
  'docs/requirements/nfr/NFR-01.md', 'docs/requirements/nfr/NFR-02.md', 'docs/requirements/00-general.md',
  'docs/requirements/arc/ARC-03.md', 'docs/requirements/arc/ARC-06.beta.md', 'docs/requirements/prc/PRC-02.md',
  'docs/requirements/adm/ADM-05.md', 'docs/requirements/adv/ADV-03.md', 'docs/requirements/adv/ADV-04.md',
  'docs/requirements/ai/AI-04.md', 'docs/requirements/leg/LEG-01.md', 'docs/requirements/int/INT-01.md',
  ...['12', '14', '15', '17'].map((n) => `docs/requirements/nfr/NFR-${n}.md`),
  ...['01', '02', '03', '04', '30', '32', '48', '50', '56', '57', '58'].map((n) => `docs/requirements/flw/FLW-${n}.md`),
];
const FREE = ['docs/requirements/bud/BUD-03.md', 'docs/requirements/arc/ARC-01.md', 'docs/requirements/nfr/NFR-07.md', 'docs/requirements/flw/FLW-05.md', 'docs/ops/integrations.md', 'README.md'];

test('the documents that still need a review', () => {
  for (const n of REVIEWED) {
    assert.deepEqual(reviewedDocFiles(files(n)), [n], n);
    assert.equal(isLightPr({ files: files(n) }), false, n);
  }
  for (const n of FREE) {
    assert.deepEqual(reviewedDocFiles(files(n)), [], n);
    assert.equal(isLightPr({ files: files(n), labels: n.startsWith('docs/requirements/') ? ['owner-decision'] : [] }), true, n);
  }
});

test('a reviewed path counts in any letter case and under either name of a rename', () => {
  assert.equal(isLightPr({ files: files('Docs/Requirements/ACC/ACC-10.md') }), false);
  for (const [filename, previous_filename] of [['docs/x.md', 'docs/requirements/acc/ACC-10.md'], ['docs/requirements/vlt/VLT-01.md', 'docs/x.md']]) {
    assert.equal(isLightPr({ files: [{ filename, previous_filename, status: 'renamed' }] }), false, filename);
  }
});

test('owner-decision: a label no file explains (set by hand) keeps the full rule', () => {
  assert.equal(isLightPr({ files: files('docs/ops/x.md'), labels: ['owner-decision'] }), false);
  assert.equal(isLightPr({ files: files('docs/requirements/bud/BUD-03.md'), labels: ['owner-decision', 'sensitive'] }), false);
});

test('what counts as a document', () => {
  for (const names of [['docs/a.md'], ['AGENTS.md', 'docs/requirements/arc/ARC-01.md'], ['design/canvas/a.png', 'docs/a.svg', 'docs/process/change-log.jsonl'], ['apps/api/README.md', '.github/pull_request_template.md'], ['docs/requirements/bud/BUD-03.md', 'docs/requirements/bud/BUD-03.fingerprints.json']]) {
    assert.equal(isDocumentsOnly(files(...names)), true, names.join());
  }
  for (const n of [
    'apps/web/src/App.tsx', 'apps/web/public/logo.png', 'docs/process/directions.json', 'docs/BUD-03.fingerprints.json',
    'apps/api/test/fixtures/a.md', 'design/canvas/x.json', 'tools/x/a.jsonl', 'docs/build.mjs',
  ]) {
    assert.equal(isDocumentsOnly(files('docs/a.md', n)), false, n);
  }
  assert.equal(isDocumentsOnly([{ filename: 'docs/a.md', previous_filename: 'apps/api/a.ts' }]), false);
  assert.equal(isDocumentsOnly([]), false);
  assert.equal(isDocumentsOnly(undefined), false);
  assert.equal(isDocumentsOnly(files('docs/a.md'), { truncated: true }), false);
});

const ids = new Set(['BUD-03']);
const OWNER = 'Рішення власника (2026-12-23): «так»';
const check = (names, body = 'Fix a typo.', over = {}) =>
  checkDescription({ title: 'BUD-03: text', body, ids, files: files(...names), createdAt: '2026-12-23T00:00:00Z', ...over });

test('documents-only PR: a title and one sentence are enough', () => {
  assert.deepEqual(check(['docs/ops/a.md']), []);
  assert.deepEqual(check(['docs/ops/a.md'], ''), []);
  assert.match(check(['docs/ops/a.md'], 'x', { title: 'Fix a typo' }).join('\n'), /requirement ID/);
  assert.match(check(['docs/ops/a.md'], 'x', { title: 'BUD-99: x' }).join('\n'), /no file/);
});

test('documents-only PR: requirements and rules still record the owner decision', () => {
  for (const n of ['docs/requirements/bud/BUD-03.md', 'docs/requirements/acc/ACC-10.md']) {
    assert.match(check([n]).join('\n'), /Рішення власника/);
    assert.deepEqual(check([n], OWNER), []);
  }
  assert.match(check(['docs/a.md'], 'x', { labels: ['owner-decision'] }).join('\n'), /Рішення власника/);
});

test('documents-only PR: updated text fingerprints still need the reason why tests and code match', () => {
  const names = ['docs/requirements/bud/BUD-03.md', 'docs/requirements/bud/BUD-03.fingerprints.json'];
  const problems = check(names, OWNER);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Why the tests and code still match/);
  assert.deepEqual(check(names, `${OWNER}\n\n## Why the tests and code still match\n\nOnly a repeat was cut; FR 2 keeps its values.\n`), []);
});

test('documents-only PR: a line that is present is still validated', () => {
  for (const [line, problem] of [
    ['SP: two', /SP/], ['Вид роботи: docs', /Вид роботи/], ['Напрям: щось', /Напрям/],
    ['Рядок плану: колись', /plan line/], ['PR-продовження: 5', /PR-продовження/],
  ]) {
    assert.match(check(['docs/ops/a.md'], line).join('\n'), problem, line);
  }
  assert.deepEqual(check(['docs/ops/a.md'], 'SP: 2 (P10 100 · P50 200 · P90 400 рядків)\nВид роботи: накладні\nРядок плану: поза планом'), []);
});

test('full template as before: unknown, truncated or empty file list, or any other file', () => {
  for (const over of [{ files: undefined }, { files: [] }, { filesTruncated: true }, { files: files('docs/a.md', 'apps/web/src/App.tsx') }]) {
    const problems = check(['docs/ops/a.md'], 'x', over).join('\n');
    assert.match(problems, /no «## Requirement» section/);
    assert.match(problems, /Every PR is estimated/);
    assert.match(problems, /Вид роботи/);
  }
});

test('documents-only PR: the process change log is asked only for agent rules', () => {
  assert.deepEqual(check(['docs/process/sp.md']), []);
  for (const n of ['AGENTS.md', '.claude/skills/x/SKILL.md']) assert.match(check([n], OWNER).join('\n'), /change-log\.jsonl/, n);
  const log = { filename: 'docs/process/change-log.jsonl', status: 'modified', patch: '+not json' };
  assert.match(check([], 'x', { files: [log] }).join('\n'), /not valid JSON/);
});

test('documents-only PR: no web, api, integration or e2e job, and a draft does not wait for one', () => {
  const list = files('docs/requirements/bud/BUD-03.md', 'docs/requirements/acc/ACC-10.md', 'AGENTS.md', '.claude/x.md', 'design/a.png', '.github/pull_request_template.md');
  const run = jobsToRun(list);
  assert.deepEqual(Object.entries(run).filter(([, v]) => v), []);
  assert.equal(apiIntegrationNeeded(list), false);
  const draft = { draft: true, head: { ref: 'x', repo: { id: 1 } }, base: { repo: { id: 1 } } };
  assert.equal(heavyDeferred({ event: draft, live: draft, needed: run.e2e || apiIntegrationNeeded(list) }), false);
});
