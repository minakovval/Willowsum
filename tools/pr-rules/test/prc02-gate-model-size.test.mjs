// Створено: 2026-12-10
// Weekly review 57, proposals 6 and 14 (PR-B): merge-ready checks the model of the first «Security verdict» review
// for money/permissions/encryption/schema PRs created from the cutoff, and the size limit is 800 with an exception
// only when the owner put the label (issue events). Fake `gh api`; nothing calls GitHub.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODEL_CHECKED_CATEGORIES, MODEL_CHECK_CUTOFF, SIZE_LIMIT, evaluate, modelLine, moduleOf, needsSizeException, sizeLine } from '../lib/merge-ready.mjs';
import { SENSITIVE_PATHS } from '../lib/paths.mjs';

const A = 'a'.repeat(40);
const OWNER = { login: 'owner' };
const review = (id, body, user = OWNER, state = 'COMMENTED') => ({ id, commit_id: A, body, submitted_at: `2026-12-1${id}T10:00:00Z`, state, user });
const SEC = (model) => `${model === undefined ? '' : `Model: ${model}\n`}Security verdict: Ready`;
const NEW = '2026-12-10T00:00:00Z';

function fakeGh({ labels = [], reviews = [], events, created_at = NEW, additions = 10, deletions = 0, body = '' } = {}) {
  const eventCalls = [];
  const gh = async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ head: { sha: A }, base: { repo: { owner: OWNER } }, labels: labels.map((name) => ({ name })), body, mergeable_state: 'clean', additions, deletions, created_at });
    if (p.includes('/reviews')) return JSON.stringify([[review(1, 'Verdict: Ready'), ...reviews]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [{ name: 'web', status: 'completed', conclusion: 'success' }] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/files')) return JSON.stringify([[{ filename: 'apps/web/a.ts', additions, deletions }, { filename: 'docs/b.md', additions: 0, deletions: 0 }]]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    if (p.includes('/issues/') && p.includes('/events')) {
      eventCalls.push(p);
      if (events instanceof Error) throw events;
      return JSON.stringify([events ?? []]);
    }
    throw new Error(`unexpected ${p}`);
  };
  return { gh, eventCalls };
}
const run = (over) => {
  const f = fakeGh(over);
  return evaluate(5, { gh: f.gh, sleep: async () => {} }).then((r) => ({ ...r, ...f }));
};
const find = (r, re) => r.lines.find((l) => re.test(l));
const labeled = (login, label = 'size-exception', at = '2026-12-11T10:00:00Z', app = null) => ({ event: 'labeled', label: { name: label }, actor: { login }, created_at: at, performed_via_github_app: app });

// ---- proposal 6: the model of the first security review

test('model: Opus in the first Security verdict review passes for each checked category', async () => {
  for (const cat of ['money', 'permissions', 'encryption', 'schema']) {
    const r = await run({ labels: ['sensitive', `sensitive:${cat}`], reviews: [review(2, SEC('claude-opus-4-7'))] });
    assert.match(find(r, /model/), /^ok\s+model[^:]*: .*opus/i, cat);
  }
  assert.equal(modelLine([review(2, SEC('Claude OPUS'))], ['money'], NEW).ok, true); // case-insensitive
});

test('model: a non-Opus model, or a missing Model: line, fails closed with a clear reason', async () => {
  const sonnet = await run({ labels: ['sensitive:money'], reviews: [review(2, SEC('claude-sonnet-5'))] });
  assert.equal(sonnet.ready, false);
  assert.match(find(sonnet, /model/), /^FAIL model[^:]*: .*sonnet.*not Opus/i);
  const none = await run({ labels: ['sensitive:schema'], reviews: [review(2, SEC())] });
  assert.equal(none.ready, false);
  assert.match(find(none, /model/), /^FAIL model[^:]*: .*no «Model:» line/);
  const noReview = modelLine([], ['permissions'], NEW);
  assert.equal(noReview.ok, false);
  assert.match(noReview.text, /no Security verdict review/);
});

test('model: only the first Security verdict review counts; a later Opus one does not rescue it', () => {
  const rs = [review(2, SEC('sonnet')), review(3, SEC('opus'))];
  assert.equal(modelLine(rs, ['money'], NEW).ok, false);
  assert.equal(modelLine([review(2, SEC('opus')), review(3, SEC('sonnet'))], ['money'], NEW).ok, true);
});

test('model: a Model: line in code, a quote or a comment, or in a plain verdict-less review, is not read', () => {
  const fake = '> Model: opus\n```\nModel: opus\n```\n<!-- Model: opus -->\nSecurity verdict: Ready';
  assert.equal(modelLine([review(2, fake)], ['money'], NEW).ok, false);
  assert.equal(modelLine([review(2, 'Model: opus\nVerdict: Ready'), review(3, SEC('sonnet'))], ['money'], NEW).ok, false);
});

test('model: sensitive:pipeline is not checked', async () => {
  const r = await run({ labels: ['sensitive', 'sensitive:pipeline'], reviews: [review(2, SEC('claude-sonnet-5'))] });
  assert.equal(find(r, /model/), undefined);
});

// Owner decision 2026-12-26: ordinary reviews Sonnet, security reviews Opus.
test('model: auth and infrastructure need an Opus security review; the list names only paths.mjs categories', async () => {
  for (const cat of ['auth', 'infrastructure']) {
    const bad = await run({ labels: ['sensitive', `sensitive:${cat}`], reviews: [review(2, SEC('claude-sonnet-5'))] });
    assert.equal(bad.ready, false, cat);
    assert.match(find(bad, /model/), /^FAIL model[^:]*: .*not Opus/, cat);
    const ok = await run({ labels: ['sensitive', `sensitive:${cat}`], reviews: [review(2, SEC('claude-opus-4-7'))] });
    assert.match(find(ok, /model/), /^ok\s+model/, cat);
  }
  assert.deepEqual([...MODEL_CHECKED_CATEGORIES].sort(), [...Object.keys(SENSITIVE_PATHS).filter((c) => c !== 'pipeline'), 'unlisted'].sort());
});

test('model: PRs created before the cutoff are exempt; at the cutoff checked; no created_at fails closed', async () => {
  assert.equal(MODEL_CHECK_CUTOFF, '2026-12-10T00:00:00Z');
  const old = await run({ labels: ['sensitive:money'], reviews: [review(2, SEC())], created_at: '2026-12-09T23:59:59Z' });
  assert.match(find(old, /model/), /^ok\s+model[^:]*: .*created before 2026-12-10/);
  assert.equal(modelLine([review(2, SEC())], ['money'], NEW).ok, false);
  assert.equal(modelLine([review(2, SEC())], ['money'], undefined).ok, false);
  assert.equal(modelLine([review(2, SEC())], ['money'], 'garbage').ok, false);
});

test('model: reviews of other accounts are not counted by evaluate', async () => {
  const r = await run({ labels: ['sensitive:money'], reviews: [review(2, SEC('opus'), { login: 'mallory' })] });
  assert.equal(r.ready, false);
  assert.match(find(r, /model/), /^FAIL model[^:]*: .*no Security verdict review/);
});

// ---- proposal 14: size 800, exception only from the owner

const F = (filename, additions, deletions = 0) => ({ filename, additions, deletions });

test('size: the limit is 800 counted as added plus deleted, over it needs the label only in more than one module', () => {
  assert.equal(SIZE_LIMIT, 800);
  assert.equal(sizeLine([F('apps/web/a.ts', 500, 300), F('docs/b.md', 0)], []).ok, true);
  const over = sizeLine([F('apps/web/a.ts', 500, 301), F('docs/b.md', 0)], []);
  assert.equal(over.ok, false);
  assert.match(over.text, /^size: 801 lines \(\+500 −301\) in 2 module\(s\).* over the AGENTS\.md step 1 limit of 800 in more than one module without the label size-exception/);
});

test('size: one module over 800 lines is ok without the label', () => {
  const r = sizeLine([F('apps/api/src/modules/budget/a.ts', 900), F('apps/api/src/modules/budget/b.ts', 100)], []);
  assert.equal(r.ok, true);
  assert.match(r.text, /one module/);
});

test('size: two modules over 800 counted lines need the label from the owner', () => {
  const files = [F('apps/api/src/modules/budget/a.ts', 500), F('apps/web/b.ts', 400)];
  assert.equal(sizeLine(files, []).ok, false);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: false }).ok, true);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'x' }).ok, false);
  assert.equal(needsSizeException(files), true);
});

test('size: tests and the generated contract are not counted (900 test lines + 100 code in 2 modules is ok)', () => {
  const files = [
    F('apps/api/src/modules/budget/a.ts', 100),
    F('apps/web/b.ts', 0),
    F('apps/api/src/modules/budget/a.test.ts', 300),
    F('apps/api/test/x.ts', 200),
    F('apps/web/__tests__/y.ts', 100),
    F('apps/web/c.spec.ts', 100),
    F('apps/web/e2e/z.ts', 100),
    F('packages/api-contract/openapi.json', 5000),
    F('packages/api-contract/src/schema.ts', 5000),
  ];
  const r = sizeLine(files, []);
  assert.equal(r.ok, true);
  assert.match(r.text, /^size: 100 lines/);
  assert.equal(needsSizeException(files), false);
});

test('size: a missing, truncated (3000 files) or count-less list fails closed', () => {
  assert.equal(sizeLine(undefined, []).ok, false);
  assert.equal(sizeLine(null, ['size-exception'], { owner: 'o', actor: 'o', viaApp: false }).ok, false);
  assert.equal(sizeLine(Array.from({ length: 3000 }, (_, i) => F(`docs/x${i}.md`, 1)), []).ok, false);
  assert.equal(sizeLine([{ filename: 'apps/web/a.ts' }], []).ok, false);
  assert.equal(needsSizeException(null), true);
});

test('size: moduleOf names api modules and top-level areas', () => {
  assert.equal(moduleOf('apps/api/src/modules/budget/a.ts'), 'apps/api/src/modules/budget');
  assert.equal(moduleOf('apps/web/src/a.ts'), 'apps/web');
  assert.equal(moduleOf('packages/ui/a.ts'), 'packages/ui');
  assert.equal(moduleOf('tools/pr-rules/a.mjs'), 'tools/pr-rules');
  assert.equal(moduleOf('docs/a/b.md'), 'docs');
  assert.equal(moduleOf('AGENTS.md'), '.');
});

test('size: size-exception put by the owner passes', async () => {
  const r = await run({ additions: 900, labels: ['size-exception'], events: [labeled('owner')] });
  assert.match(find(r, /size/), /^ok\s+size: 900 lines .*over 800.*owner/);
  assert.equal(r.eventCalls.length, 1);
});

const APP = { slug: 'claude' };
const DECISION = 'Рішення власника (2026-12-12): схвалено варіант «б», мітку size-exception ставить ведучий. Відповідь власника: «б».';

test('size: size-exception put via an app counts only with the owner-decision line that mentions it', async () => {
  const events = [labeled('owner', 'size-exception', '2026-12-11T10:00:00Z', APP)];
  const ok = await run({ additions: 900, labels: ['size-exception'], events, body: `text\n${DECISION}\n` });
  assert.match(find(ok, /size/), /^ok\s+size: .*via an app.*owner/);
  const none = await run({ additions: 900, labels: ['size-exception'], events, body: 'no line' });
  assert.match(find(none, /size/), /^FAIL size: .*via an app.*no «Рішення власника/);
  const other = await run({ additions: 900, labels: ['size-exception'], events, body: 'Рішення власника (2026-12-12): інше рішення' });
  assert.match(find(other, /size/), /^FAIL size: .*via an app/);
  const notOwner = await run({ additions: 900, labels: ['size-exception'], events: [labeled('mallory', 'size-exception', '2026-12-11T10:00:00Z', APP)], body: DECISION });
  assert.match(find(notOwner, /size/), /^FAIL size: .*mallory.*not the owner/);
  const noField = await run({ additions: 900, labels: ['size-exception'], events: [{ ...labeled('owner'), performed_via_github_app: undefined }], body: DECISION });
  assert.match(find(noField, /size/), /^FAIL size: .*performed_via_github_app unreadable/);
});

test('size: sizeLine with an app needs the body line; without an app the owner alone counts', () => {
  const files = [{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }];
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: false }).ok, true);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: true, body: DECISION }).ok, true);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: true, body: 'x' }).ok, false);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: true }).ok, false);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'x', viaApp: true, body: DECISION }).ok, false);
  assert.equal(sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: null, body: DECISION }).ok, false);
});

test('size: size-exception put by another actor fails; the last labeled event decides', async () => {
  const other = await run({ additions: 900, labels: ['size-exception'], events: [labeled('mallory')] });
  assert.match(find(other, /size/), /^FAIL size: .*mallory.*not the owner/);
  const readded = await run({ additions: 900, labels: ['size-exception'], events: [labeled('owner', 'size-exception', '2026-12-11T10:00:00Z'), labeled('mallory', 'size-exception', '2026-12-12T10:00:00Z')] });
  assert.match(find(readded, /size/), /^FAIL/);
  const otherLabel = await run({ additions: 900, labels: ['size-exception'], events: [labeled('owner', 'sensitive')] });
  assert.match(find(otherLabel, /size/), /^FAIL size: .*no «labeled» event/);
});

test('size: events that cannot be read fail closed with the error shown; events are not read when not needed', async () => {
  const bad = await run({ additions: 900, labels: ['size-exception'], events: new Error('HTTP 500') });
  assert.match(find(bad, /size/), /^FAIL size: .*events.*HTTP 500/);
  const small = await run({ additions: 10, labels: ['size-exception'], events: new Error('x') });
  assert.equal(small.eventCalls.length, 0);
  assert.match(find(small, /size/), /^ok/);
  const unlabeled = await run({ additions: 900, events: [labeled('owner')] });
  assert.equal(unlabeled.eventCalls.length, 0);
  assert.match(find(unlabeled, /size/), /^FAIL size: .*without the label/);
});

test('size: the label check reads every page of the issue events (a PR with more than 100 events)', async () => {
  const filler = Array.from({ length: 100 }, (_, i) => ({ event: 'commented', created_at: `2026-12-10T0${i % 10}:00:00Z` }));
  const pages = [[labeled('owner', 'size-exception', '2026-12-10T12:00:00Z'), ...filler.slice(1)], [labeled('mallory', 'size-exception', '2026-12-11T12:00:00Z')]];
  const gh = async (args) => (args[0].includes('/issues/') ? JSON.stringify(pages) : fakeGh({ additions: 900, labels: ['size-exception'] }).gh(args));
  const r = await evaluate(5, { gh, sleep: async () => {} });
  assert.match(find(r, /size/), /^FAIL size: .*mallory.*not the owner/);
});


test('size (sec1603): via an app, only a prose «Рішення власника (…)» line that names size-exception counts', () => {
  const files = [{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }];
  const viaApp = (body) => sizeLine(files, ['size-exception'], { owner: 'o', actor: 'o', viaApp: true, body }).ok;
  assert.equal(viaApp(DECISION), true);
  // A mention of the label outside an owner-decision line is no decision.
  assert.equal(viaApp('Ведучий поставив size-exception: власник погодив у чаті.'), false);
  assert.equal(viaApp('- Follow-ups: size-exception for the next PR'), false);
  // The decision line inside code, a quote or an HTML comment does not count.
  assert.equal(viaApp('```\n' + DECISION + '\n```'), false);
  assert.equal(viaApp('> ' + DECISION), false);
  assert.equal(viaApp('<!--\n' + DECISION + '\n-->'), false);
});
