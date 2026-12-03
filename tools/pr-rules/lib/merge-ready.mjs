// Створено: 2026-11-27 · Оновлено: 2026-12-03
// Step 6 of the lead's merge checklist as one tool (owner, 2026-11-27, process review 35, item 2): one line per
// condition and a final READY / NOT READY. REST only, through `gh api` (GraphQL is blocked). `gh` is injected so
// the tests feed canned answers. `evaluate` writes nothing to GitHub; `syncConfirm` (`--sync-confirm`, process
// review 56, proposal 7) posts the lead's sync confirmation review when every condition of the checklist holds.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { STOP_LINE, verdictOf } from './daily.mjs';
import { classifyFiles } from './paths.mjs';
import { mainMergesOnly, realGit, sensitiveSync, unchanged } from './sync-confirm.mjs';

/** AGENTS.md step 5 (process review 56, proposal 13): added plus deleted lines above this need the label below. */
export const SIZE_LIMIT = 1500;
export const SIZE_EXCEPTION_LABEL = 'size-exception';
/** At most two rounds caused by findings: a third «Changes requested» round of one kind stops the merge. */
export const MAX_CHANGES_REQUESTED_ROUNDS = 2;
/**
 * The way out of the rounds limit (Рішення ведучого, 2026-12-03): the lead adds this label, and the limit is passed
 * only while the latest «Verdict: Ready» (and for a sensitive PR the latest «Security verdict: Ready») names the head.
 */
export const ROUNDS_OVERRIDE_LABEL = 'rounds-override';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TRANSIENT = /HTTP 50[23]|token store unavailable/;

/** `gh api <args>` → stdout. On 502/503 retries after 10 s, 30 s, 90 s (`.claude/references/github-errors.md`). */
export async function ghApi(args, { retryMs = Number(process.env.MERGE_READY_RETRY_MS ?? 10000) } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await run('gh', ['api', ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;
    } catch (e) {
      const text = `${e.stderr ?? ''}${e.message}`;
      if (!TRANSIENT.test(text) || attempt >= 3) throw new Error(`gh api ${args[0]}: ${text.slice(0, 300)}`);
      await sleepReal(retryMs * [1, 3, 9][attempt]);
    }
  }
}

const json = async (gh, args) => JSON.parse(await gh(args));
// --paginate --slurp: one array of pages.
const paged = async (gh, path) => (JSON.parse(await gh([path, '--paginate', '--slurp']))).flat();
const short = (s) => (s ?? '').slice(0, 7);

export async function checkRuns(gh, sha) {
  const pages = JSON.parse(await gh([`repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--paginate', '--slurp']));
  return pages.flatMap((p) => p.check_runs ?? []);
}

/**
 * CI on `sha`. `acceptCancelled` names jobs whose `cancelled` run counts as passed when a run of the same name on
 * the same head succeeded (a re-run or a concurrency cancel of `traceability`; automerge only).
 */
export function ciVerdict(runs, sha, { acceptCancelled = [] } = {}) {
  if (runs.length === 0) return { done: false, ok: false, text: `CI: no check runs yet on ${short(sha)} (not finished)` };
  const open = runs.filter((r) => r.status !== 'completed');
  if (open.length) return { done: false, ok: false, text: `CI: ${open.length} of ${runs.length} check runs not completed on ${short(sha)} (${open.map((r) => r.name).join(', ')})` };
  const twin = (r) => acceptCancelled.includes(r.name) && r.conclusion === 'cancelled' && runs.some((o) => o !== r && o.name === r.name && o.app?.id === r.app?.id && o.conclusion === 'success');
  const accepted = runs.filter(twin);
  const bad = runs.filter((r) => r.conclusion !== 'success' && r.conclusion !== 'skipped' && !accepted.includes(r));
  if (bad.length) return { done: true, ok: false, text: `CI: not green on ${short(sha)}: ${bad.map((r) => `${r.name}=${r.conclusion}`).join(', ')}` };
  const skipped = runs.filter((r) => r.conclusion === 'skipped').length;
  const extra = [skipped ? `${skipped} skipped` : '', accepted.length ? `cancelled ${accepted.map((r) => r.name).join(', ')} with a successful run of the same name` : ''].filter(Boolean).join('; ');
  return { done: true, ok: true, text: `CI: ${runs.length} check runs success/skipped on ${short(sha)}${extra ? ` (${extra})` : ''}` };
}

/** The latest review (by submitted_at) with a verdict line of `kind`: `{ verdict, commit, id }` or null. */
export function latestVerdict(reviews, kind) {
  const given = reviews
    .filter((r) => r.state !== 'DISMISSED' && r.state !== 'PENDING' && r.submitted_at)
    .map((r) => ({ verdict: verdictOf(r.body ?? '', kind), commit: r.commit_id, id: r.id, at: Date.parse(r.submitted_at) }))
    .filter((v) => v.verdict)
    .sort((a, b) => a.at - b.at || a.id - b.id);
  return given.at(-1) ?? null;
}

function verdictLine(reviews, kind, head) {
  const name = kind === 'security' ? 'Security verdict' : 'Verdict';
  const v = latestVerdict(reviews, kind);
  if (!v) return { ok: false, text: `${name}: none on the PR` };
  if (v.verdict !== 'Ready') return { ok: false, text: `${name}: latest is «${v.verdict}» (review ${v.id} on ${short(v.commit)})` };
  if (v.commit !== head) return { ok: false, text: `${name}: latest Ready is on ${short(v.commit)}, head is ${short(head)}` };
  return { ok: true, text: `${name}: Ready on ${short(head)} (review ${v.id})` };
}

/** The size limit of AGENTS.md step 5: `{ ok, text }` from the PR's `additions`, `deletions` and labels. */
export function sizeLine(pr, labels) {
  const { additions: a, deletions: d } = pr;
  if (!Number.isInteger(a) || !Number.isInteger(d)) return { ok: false, text: 'size: GitHub gave no additions/deletions for the PR' };
  const n = a + d;
  if (n <= SIZE_LIMIT) return { ok: true, text: `size: ${n} lines (+${a} −${d}), limit ${SIZE_LIMIT}` };
  if (labels.includes(SIZE_EXCEPTION_LABEL)) return { ok: true, text: `size: ${n} lines (+${a} −${d}) over ${SIZE_LIMIT}, label ${SIZE_EXCEPTION_LABEL}` };
  return { ok: false, text: `size: ${n} lines (+${a} −${d}) over the AGENTS.md step 5 limit of ${SIZE_LIMIT} without the label ${SIZE_EXCEPTION_LABEL} (split the PR or ask the lead)` };
}

/**
 * Review rounds of AGENTS.md step 5: the rounds that ended in «Changes requested», per kind, counted once per
 * reviewed commit. A third one means a third round caused by findings (after round 2 the reviewer supplies the fix).
 * Over the limit it passes only with `ROUNDS_OVERRIDE_LABEL` added by the lead (`overrideByLead`: the latest
 * `labeled` event of that label came from the owner's account, through which the lead works) and the latest
 * verdicts Ready on `head` (both kinds when `sensitive`).
 */
export function roundsLine(reviews, { labels = [], overrideByLead = false, head, sensitive = false } = {}) {
  const counted = { review: new Set(), security: new Set() };
  for (const r of reviews) {
    if (r.state === 'DISMISSED' || r.state === 'PENDING' || !r.submitted_at) continue;
    for (const kind of ['review', 'security']) if (verdictOf(r.body ?? '', kind) === 'Changes requested') counted[kind].add(r.commit_id);
  }
  const over = Object.entries(counted).filter(([, set]) => set.size > MAX_CHANGES_REQUESTED_ROUNDS);
  if (over.length) {
    const what = over.map(([kind, set]) => `${kind === 'security' ? 'Security verdict' : 'Verdict'} «Changes requested» on ${set.size} heads (${[...set].map(short).join(', ')})`).join('; ');
    const readyOnHead = (kind) => {
      const v = latestVerdict(reviews, kind);
      return Boolean(head) && v?.verdict === 'Ready' && v.commit === head;
    };
    if (labels.includes(ROUNDS_OVERRIDE_LABEL)) {
      const why = !overrideByLead ? `label ${ROUNDS_OVERRIDE_LABEL} not added by the lead (owner's account)`
        : !readyOnHead('review') ? `label ${ROUNDS_OVERRIDE_LABEL}, but the latest «Verdict» is not Ready on the head ${short(head)}`
        : sensitive && !readyOnHead('security') ? `label ${ROUNDS_OVERRIDE_LABEL}, but the latest «Security verdict» is not Ready on the head ${short(head)}`
        : '';
      if (!why) return { ok: true, text: `rounds: ${what}; passed by the label ${ROUNDS_OVERRIDE_LABEL} with the latest verdicts Ready on ${short(head)}` };
      return { ok: false, text: `rounds: third review round caused by findings: ${what}; ${why}` };
    }
    return { ok: false, text: `rounds: third review round caused by findings: ${what}; AGENTS.md step 5 allows two (ask the lead; way out: label ${ROUNDS_OVERRIDE_LABEL} with Ready on the head)` };
  }
  return { ok: true, text: `rounds: ${counted.review.size} «Changes requested» round(s), ${counted.security.size} security; limit ${MAX_CHANGES_REQUESTED_ROUNDS}` };
}

/** Whether the latest `labeled` event of `ROUNDS_OVERRIDE_LABEL` came from `owner` (fails closed). */
export async function overrideAddedBy(gh, n, owner) {
  if (!owner) return false;
  const events = await paged(gh, `repos/{owner}/{repo}/issues/${n}/events?per_page=100`);
  const added = events.filter((e) => e.event === 'labeled' && e.label?.name === ROUNDS_OVERRIDE_LABEL);
  return added.at(-1)?.actor?.login === owner;
}

/** The «sync only when needed» check: the checklist's node snippet. `mainFiles` = file names main changed. */
export function syncNeeded({ count, mainFiles, prFiles }) {
  const pr = new Set(prFiles);
  const mod = (f) => /^apps\/api\/src\/modules\/([^/]+)\//.exec(f)?.[1];
  const mods = new Set([...pr].map(mod).filter(Boolean));
  const why = (f) =>
    pr.has(f) ? 'PR file'
    : f.startsWith('packages/api-contract/') && !['packages/api-contract/openapi.json', 'packages/api-contract/src/schema.ts'].includes(f) ? 'api-contract'
    : f === 'apps/api/module-rules.json' ? 'module-rules'
    : f.includes('/migrations/') && mods.has(mod(f)) ? 'migration'
    : '';
  const bad = mainFiles.filter(why).map((f) => `${f} (${why(f)})`);
  if (!Number.isInteger(count) || count >= 300) return { needed: true, text: 'sync: no or truncated file list' };
  return bad.length ? { needed: true, text: `sync: ${bad.join(' ')}` } : { needed: false, text: 'no sync needed' };
}

async function syncLine(gh, head, prFileObjs) {
  const cmp = await json(gh, [`repos/{owner}/{repo}/compare/${head}...main`]);
  const files = cmp.files ?? [];
  const mainFiles = files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);
  const prFiles = prFileObjs.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);
  const r = syncNeeded({ count: files.length, mainFiles, prFiles });
  return { ok: !r.needed, text: r.text };
}

/** `mergeable_state` with `unknown` asked again a few times. */
async function mergeState(gh, n, sleep, tries = 4) {
  let state;
  for (let i = 0; i < tries; i++) {
    state = (await json(gh, [`repos/{owner}/{repo}/pulls/${n}`])).mergeable_state;
    if (state !== 'unknown') break;
    if (i < tries - 1) await sleep(5000);
  }
  return state;
}

/** What every check reads about a PR: the PR, its head, labels, files, sensitivity and the owner's reviews. */
export async function prContext(gh, n) {
  const pr = await json(gh, [`repos/{owner}/{repo}/pulls/${n}`]);
  const head = pr.head.sha;
  const labels = (pr.labels ?? []).map((l) => l.name);
  const prFileObjs = await paged(gh, `repos/{owner}/{repo}/pulls/${n}/files?per_page=100`);
  // Sensitive by label or by paths (as the daily check): a removed or not yet applied label does not drop the security verdict.
  const sensitive = labels.some((l) => l === 'sensitive' || l.startsWith('sensitive:')) || classifyFiles(prFileObjs, { truncated: prFileObjs.length >= 3000 }).sensitive;
  // Reviews are written from the owner's account (ADR-0008, as lib/daily.mjs): a review from any other account is no
  // verdict and does not move the «since the last review» window. No known owner → no verdict (fail closed).
  const owner = pr.base?.repo?.owner?.login;
  const reviews = (await paged(gh, `repos/{owner}/{repo}/pulls/${n}/reviews?per_page=100`)).filter((r) => owner && r.user?.login === owner);
  return { pr, head, labels, prFileObjs, sensitive, owner, reviews };
}

/**
 * Evaluate one PR. Returns `{ ready, lines, head }`; every line is `ok`, `FAIL` or `READ` (information for the lead).
 * `ci` goes to `ciVerdict` (automerge passes `acceptCancelled`).
 */
export async function evaluate(n, { gh, sleep = sleepReal, ci: ciOptions = {} } = {}) {
  const { pr, head, labels, prFileObjs, sensitive, owner, reviews } = await prContext(gh, n);
  const lines = [];
  const add = (ok, text) => lines.push({ ok, text });
  add(true, `head ${head}${sensitive ? ' (sensitive)' : ''}`);

  const ci = ciVerdict(await checkRuns(gh, head), head, ciOptions);
  add(ci.ok, ci.text);
  const v = verdictLine(reviews, 'review', head);
  add(v.ok, v.text);
  if (sensitive) {
    const s = verdictLine(reviews, 'security', head);
    add(s.ok, s.text);
  }
  if (labels.includes('owner-decision')) {
    const has = /^.*Рішення власника \(/m.test(pr.body ?? '');
    add(has, has ? 'owner-decision: body has a «Рішення власника (» line (the decision log: lead checks)' : 'owner-decision: body has no «Рішення власника (» line');
  }
  const state = await mergeState(gh, n, sleep);
  add(typeof state === 'string' && !['dirty', 'unknown', 'draft'].includes(state), `mergeable_state: ${state}${state === 'dirty' ? ' (conflict; CI does not run on it)' : state === 'unknown' ? ' (still unknown, ask again)' : ''}`);
  const sync = await syncLine(gh, head, prFileObjs);
  add(sync.ok, sync.text);
  const size = sizeLine(pr, labels);
  add(size.ok, size.text);
  const overrideByLead = labels.includes(ROUNDS_OVERRIDE_LABEL) ? await overrideAddedBy(gh, n, owner) : false;
  const rounds = roundsLine(reviews, { labels, overrideByLead, head, sensitive });
  add(rounds.ok, rounds.text);

  // Comments since the last review: the lead reads them (owner «stop», questions).
  const comments = await paged(gh, `repos/{owner}/{repo}/issues/${n}/comments?per_page=100`);
  const lastReview = Math.max(0, ...reviews.filter((r) => r.submitted_at).map((r) => Date.parse(r.submitted_at)));
  // Owner «stop» lines are listed whenever they were written: a later review does not hide them.
  const fresh = comments.filter((c) => Date.parse(c.created_at) > lastReview || (c.user?.login === owner && STOP_LINE.test(c.body ?? '')));
  const ready = lines.every((l) => l.ok);
  const out = lines.map((l) => `${l.ok ? 'ok  ' : 'FAIL'} ${l.text}`);
  out.push(fresh.length ? `READ ${fresh.length} comment(s) since the last review or owner «stop» (read them; owner «stop» or questions block the merge):` : 'READ no comments since the last review');
  for (const c of fresh) out.push(`     ${c.user?.login}\t${c.created_at}\t${(c.body ?? '').slice(0, 200).replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?')}`);
  out.push(ready ? 'READY' : 'NOT READY');
  // For automerge, which merges without the lead reading the `READ` lines: an owner «stop» at any time, and every
  // comment by time (a comment posted while automerge waited for CI was never read).
  const stop = comments.some((c) => owner && c.user?.login === owner && STOP_LINE.test(c.body ?? ''));
  return { ready, lines: out, head, stop, comments: fresh };
}

/** The line the checklist adds to a `sensitive` PR's body after the lead's own sync confirmation. */
export const SENSITIVE_SYNC_BODY_LINE = (neu) => `Синхронізацію підтвердив ведучий: механічна, patch-id незмінний, без перетину, без файлів фундаменту, CI зелена (\`${neu}\`)`;

/**
 * `--sync-confirm` (process review 56, proposal 7): the lead's confirmation of a sync, in the merge checklist's
 * form («The lead confirms a sync itself»). It posts only when the latest verdicts are Ready on one older head
 * `old`, every commit since `old` is a mechanical merge of `main` (`mainMergesOnly`), CI is green on the head, the
 * PR's diff is `unchanged` and, for a `sensitive` PR, `sensitiveSync` gives `ok`. Otherwise it posts nothing and
 * says why (→ a confirmation round by a reviewer agent). Returns `{ posted, lines }`.
 */
export async function syncConfirm(n, { gh, git = realGit(ROOT), base = 'origin/main', fetch = true, foundationMd, ci: ciOptions = {} } = {}) {
  const { head, sensitive, reviews, pr } = await prContext(gh, n);
  const say = (text) => ({ posted: 0, lines: [`sync-confirm: ${text}`] });
  const rv = latestVerdict(reviews, 'review');
  const sv = sensitive ? latestVerdict(reviews, 'security') : null;
  if (!rv || rv.verdict !== 'Ready') return say('no latest «Verdict: Ready» to carry over; nothing posted');
  if (sensitive && (!sv || sv.verdict !== 'Ready')) return say('sensitive PR without a latest «Security verdict: Ready»; nothing posted');
  if (sensitive && sv.commit !== rv.commit) return say(`the two verdicts name different heads (${short(rv.commit)}, ${short(sv.commit)}); nothing posted`);
  const old = rv.commit;
  if (old === head) return say(`verdicts already on the head ${short(head)}; nothing posted`);
  if (fetch) {
    git(['fetch', '-q', 'origin', 'main']);
    git(['fetch', '-q', 'origin', `pull/${n}/head`]);
  }
  const merges = mainMergesOnly(git, old, head, base);
  if (merges.length) return say(`not only mechanical merges of main since ${short(old)}: ${merges.join(' ')}; nothing posted (a reviewer agent confirms)`);
  const ci = ciVerdict(await checkRuns(gh, head), head, ciOptions);
  if (!ci.ok) return say(`${ci.text}; nothing posted`);
  const same = unchanged(git, old, head, base);
  if (same !== 'unchanged') return say(`the PR's diff ${same} by the sync; nothing posted (a reviewer agent confirms)`);
  const sens = sensitive ? sensitiveSync(git, old, head, { base, foundationMd }) : null;
  if (sensitive && sens !== 'ok') return say(`sensitive sync conditions failed: ${sens}; nothing posted (full re-review)`);

  const mergeShas = git(['rev-list', '--first-parent', '--merges', `${old}..${head}`]).split('\n').filter(Boolean).map((m) => `\`${m}\``).join(', ');
  const body = (verdict) => [
    `Reviewed head: ${head}`,
    '',
    `Синхронізацію з \`main\` підтверджує ведучий (merge checklist, «The lead confirms a sync itself»), \`node tools/pr-rules/merge-ready.mjs --sync-confirm ${n}\`.`,
    '',
    `- Reviewed head before the sync: \`${old}\``,
    `- Head after the sync: \`${head}\``,
    `- Since \`${old}\`: only merges of \`main\`, each mechanical (\`git merge-tree --write-tree\` of its parents = its tree): ${mergeShas}`,
    `- ${ci.text}`,
    `- \`node tools/pr-rules/merge-ready.mjs --sync-check ${old} ${head}${sensitive ? ' --sensitive' : ''}\` → \`${same}\`${sensitive ? `, \`${sens}\`` : ''}`,
    '',
    verdict,
  ].join('\n');
  const post = (text) => gh(['-X', 'POST', `repos/{owner}/{repo}/pulls/${n}/reviews`, '-f', `commit_id=${head}`, '-f', 'event=COMMENT', '-f', `body=${text}`]);
  await post(body('Verdict: Ready'));
  if (!sensitive) return { posted: 1, lines: [`sync-confirm: posted «Verdict: Ready» on ${short(head)} (sync of ${short(old)})`] };
  await post(body('Security verdict: Ready'));
  const line = SENSITIVE_SYNC_BODY_LINE(head);
  await gh(['-X', 'PATCH', `repos/{owner}/{repo}/pulls/${n}`, '-f', `body=${(pr.body ?? '').replace(/\s*$/, '')}\n\n${line}\n`]);
  return { posted: 2, lines: [`sync-confirm: posted «Verdict: Ready» and «Security verdict: Ready» on ${short(head)} (sync of ${short(old)}); body line added`] };
}

/** `--wait`: poll every 60 s until the CI of every PR has finished (no check runs yet = not finished). */
export async function waitCi(numbers, { gh, sleep = sleepReal, log = () => {}, intervalMs = 60000 } = {}) {
  for (;;) {
    let left = 0;
    for (const n of numbers) {
      try {
        const head = (await json(gh, [`repos/{owner}/{repo}/pulls/${n}`])).head.sha;
        if (!ciVerdict(await checkRuns(gh, head), head).done) left++;
      } catch {
        left++;
      }
    }
    if (left === 0) return;
    log(`waiting for CI of ${left} of ${numbers.length} PR(s)…`);
    await sleep(intervalMs);
  }
}

/** CLI body. Returns the exit code: 0 all READY, 1 some NOT READY, 2 usage. `--sync-confirm` runs `syncConfirm` first. */
export async function main(argv, { gh = ghApi, git, sleep = sleepReal, out = (s) => console.log(s), err = (s) => console.error(s), intervalMs = 60000, syncOptions = {} } = {}) {
  const wait = argv.includes('--wait');
  const confirm = argv.includes('--sync-confirm');
  const numbers = argv.filter((a) => a !== '--wait' && a !== '--sync-confirm');
  if (!numbers.length || !numbers.every((a) => /^\d+$/.test(a))) {
    err('usage: node tools/pr-rules/merge-ready.mjs [--wait] [--sync-confirm] <PR> [<PR>…]');
    return 2;
  }
  if (wait) await waitCi(numbers, { gh, sleep, log: err, intervalMs });
  let all = true;
  for (const n of numbers) {
    if (numbers.length > 1) out(`== PR #${n}`);
    if (confirm) (await syncConfirm(n, { gh, ...(git ? { git } : {}), ...syncOptions })).lines.forEach((l) => out(l));
    const r = await evaluate(n, { gh, sleep });
    r.lines.forEach((l) => out(l));
    all &&= r.ready;
  }
  return all ? 0 : 1;
}
