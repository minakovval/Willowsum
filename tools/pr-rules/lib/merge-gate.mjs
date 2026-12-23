// Створено: 2026-12-12 · Оновлено: 2026-12-23
// A light PR needs no review verdict (owner, 2026-12-23; lib/light.mjs).
// PRC-02, automation 5 (owner, 2026-12-12: «роби всі автоматизації»): the merge conditions of merge-ready that need
// no write access, as one GitHub check (`merge-gate`), so that a manual «Merge» click on an unready PR is red.
// Reuses merge-ready's functions; CI of the other checks, mergeable_state and sync are NOT part of it (the gate
// would wait on itself; the lead's merge-ready and automerge still run them). REST only, read-only token.
import { latestVerdict, lightContext, modelLine, ownerDecisionLine, prContext, roundsCheck, securityBlock, sensitiveCategories, sizeCheck, verdictLine } from './merge-ready.mjs';

const short = (s) => (s ?? '').slice(0, 7);

/**
 * Evaluate PR `n` on its exact head. `eventHead` = the head SHA the workflow event names (a run for an older head
 * is red: a newer run decides). Returns `{ state: 'ready' | 'notready' | 'draft', lines, head }`; a draft PR is
 * `draft` (the caller exits 0 with a notice). Throws on an API error (the caller fails closed).
 */
export async function evaluateGate(n, { gh, eventHead } = {}) {
  const { pr, head, labels, prFileObjs, sensitive, owner, reviews } = await prContext(gh, n);
  const lines = [];
  const add = (ok, text) => lines.push({ ok, text });
  if (pr.draft === true) return { state: 'draft', lines: [{ ok: true, text: `draft PR: the gate is pending until «Ready for review» (head ${short(head)})` }], head };

  add(true, `head ${head}${sensitive ? ' (sensitive)' : ''}`);
  if (eventHead && eventHead !== head) add(false, `stale run: the event names ${short(eventHead)}, the PR head is ${short(head)} (the run for the new head decides)`);
  const v = verdictLine(reviews, 'review', head, lightContext({ pr, labels, prFileObjs, owner, reviews }));
  add(v.ok, v.text);
  if (sensitive) {
    const s = verdictLine(reviews, 'security', head);
    add(s.ok, s.text);
    const rv = latestVerdict(reviews, 'review');
    const sv = latestVerdict(reviews, 'security');
    if (rv && sv && rv.commit !== sv.commit) add(false, `the two verdicts name different heads (${short(rv.commit)}, ${short(sv.commit)})`);
  } else {
    const s = securityBlock(reviews);
    if (s) add(false, s);
  }
  if (labels.includes('owner-decision')) {
    const od = ownerDecisionLine(pr);
    add(od.ok, od.text);
  }
  const size = await sizeCheck(gh, n, pr, prFileObjs, labels, owner);
  add(size.ok, size.text);
  const model = modelLine(reviews, sensitiveCategories(labels, prFileObjs), pr.created_at);
  if (model) add(model.ok, model.text);
  const rounds = await roundsCheck(gh, n, pr, labels, owner, reviews);
  add(rounds.ok, rounds.text);
  return { state: lines.every((l) => l.ok) ? 'ready' : 'notready', lines, head };
}

/** CLI: `merge-gate.mjs <PR> [--head <sha>]`. Prints the lines and, on GitHub Actions, a notice or an error annotation. Exit 0 ready or draft, 1 not ready or an API error, 2 usage. */
export async function main(argv, { gh, out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  const n = Number(argv[0]);
  const hi = argv.indexOf('--head');
  const eventHead = hi >= 0 ? argv[hi + 1] : undefined;
  if (!Number.isInteger(n) || n <= 0 || (hi >= 0 && !/^[0-9a-f]{40}$/.test(eventHead ?? ''))) {
    err('usage: node tools/pr-rules/merge-gate.mjs <PR> [--head <40-hex sha>]');
    return 2;
  }
  let r;
  try {
    r = await evaluateGate(n, { gh, eventHead });
  } catch (e) {
    err(`::error::merge-gate: cannot read the PR (${String(e.message ?? e).slice(0, 200)}); failing closed`);
    return 1;
  }
  for (const l of r.lines) out(`${l.ok ? 'ok  ' : 'FAIL'} ${l.text}`);
  if (r.state === 'draft') {
    out('::notice::merge-gate: draft PR, pending (not red); it is evaluated again at «Ready for review»');
    return 0;
  }
  if (r.state === 'ready') {
    out('MERGE-GATE READY');
    return 0;
  }
  err('::error::merge-gate: NOT READY, see the FAIL lines above');
  return 1;
}
