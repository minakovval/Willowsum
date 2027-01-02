// Створено: 2026-11-27 · Оновлено: 2026-12-31
// Step 6 of the lead's merge checklist as one tool (owner, 2026-11-27, process review 35, item 2): one line per
// condition and a final READY / NOT READY. REST only, through `gh api` (GraphQL is blocked). `gh` is injected so
// the tests feed canned answers. `evaluate` writes nothing to GitHub; `syncConfirm` (`--sync-confirm`, process
// review 56, proposal 7) posts the lead's sync confirmation review when every condition of the checklist holds.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hasOwnerDecisionLine, hasExceptionDecisionLine } from './decision-lines.mjs';
import { STOP_LINE, prose, unreadVerdict, verdictOf } from './daily.mjs';
import { HEAVY_DEFERRED_JOB, heavyState, heavyStillDeferred, olderPrRun } from './ci-paths.mjs';
import { isLightPr } from './light.mjs';
import { classifyFiles } from './paths.mjs';
import { patchCase } from './patch-confirm.mjs';
import { mainMergesOnly, realGit, sensitiveSync, unchanged } from './sync-confirm.mjs';
import { TEXT_CATALOGUES, textsMerge } from './texts-merge.mjs';

/**
 * AGENTS.md step 1 (process review 56, proposal 13; weekly review 57, proposal 14): added plus deleted lines above
 * this need the label below, and the label counts only when the repo owner put it (issue events).
 */
export const SIZE_LIMIT = 800;
export const SIZE_EXCEPTION_LABEL = 'size-exception';
/** One-time owner gate exception (owner 2026-12-17): lifts only the truncated files list of `sizeLine` and the third round of `roundsLine`. */
export const GATE_EXCEPTION_LABEL = 'gate-exception';
/** The only PRs the one-time gate exception applies to (owner 2026-12-17, «зробити виключення для цього разу»: #1857 alone). */
export const GATE_EXCEPTION_PRS = Object.freeze([1857]);
/** At most two rounds caused by findings: a third «Changes requested» round of one kind stops the merge. */
export const MAX_CHANGES_REQUESTED_ROUNDS = 2;
/**
 * Weekly review 57, proposal 6 (owner Q1 «б»), and the owner's decision of 2026-12-26 (ordinary reviews Sonnet, security
 * reviews Opus): these categories need an Opus security review; only `pipeline` does not.
 */
export const MODEL_CHECKED_CATEGORIES = ['auth', 'permissions', 'encryption', 'money', 'import', 'schema', 'infrastructure', 'unlisted'];
/** Only PRs created at or after this moment are checked (the merge day of this change); older ones are exempt. */
export const MODEL_CHECK_CUTOFF = '2026-12-10T00:00:00Z';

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
 * sec1563: the workflow run behind each check suite on `sha` → `{ path, created }` (the workflow file and the time of
 * the event that started it; a re-run keeps both). Check runs carry no workflow, so `ciVerdict` needs this map to tell
 * two runs of one job from two jobs with one name in different workflows, and to order runs by event, not by attempt.
 */
export async function workflowRuns(gh, sha) {
  const pages = JSON.parse(await gh([`repos/{owner}/{repo}/actions/runs?head_sha=${sha}&per_page=100`, '--paginate', '--slurp']));
  const m = new Map();
  const prs = new Map();
  for (const w of pages.flatMap((p) => p?.workflow_runs ?? [])) {
    // sec1563 r2: `source` = event + head repository + head branch, so a run of another PR on the same commit (a fork,
    // another branch) never replaces a run of this PR; any part missing → no source → nothing replaced.
    const repo = w.head_repository?.id;
    let source = typeof w.event === 'string' && repo != null && typeof w.head_branch === 'string' ? `${w.event}|${repo}|${w.head_branch}` : undefined;
    // sec1563 r3: a second PR from the same head branch (another base; anyone may open one on a public repo) has the
    // same source, so a PR event's source counts only while exactly one PR of this repo has that head.
    if (source !== undefined && w.event.startsWith('pull_request')) {
      const login = w.head_repository?.owner?.login;
      const key = `${repo}|${w.head_branch}`;
      if (typeof login !== 'string') source = undefined;
      else {
        if (!prs.has(key)) prs.set(key, await headPullCount(gh, login, w.head_branch, repo));
        if (prs.get(key) !== 1) source = undefined;
      }
    }
    if (w.check_suite_id != null && typeof w.path === 'string' && w.head_sha === sha) m.set(w.check_suite_id, { path: w.path, source, created: Date.parse(w.created_at ?? '') });
  }
  return m;
}

/** sec1563 r3: PRs of this repo (any state) whose head is `login:branch` in repository `repo`; NaN when the answer has any other head. */
async function headPullCount(gh, login, branch, repo) {
  const pages = JSON.parse(await gh([`repos/{owner}/{repo}/pulls?state=all&per_page=100&head=${encodeURIComponent(`${login}:${branch}`)}`, '--paginate', '--slurp']));
  const list = pages.flat();
  return list.every((p) => p?.head?.ref === branch && p?.head?.repo?.id === repo) ? list.length : NaN;
}

/** `ciVerdict` on `sha`; with an opt-in it first reads the workflow runs (on error: none, so nothing is replaced). */
export async function ciOn(gh, sha, ciOptions = {}) {
  const runs = await checkRuns(gh, sha);
  let workflows = new Map();
  if (ciOptions.acceptSuperseded === true) {
    try { workflows = await workflowRuns(gh, sha); } catch { workflows = new Map(); }
  }
  return ciVerdict(runs, sha, { ...ciOptions, workflows });
}

/** PRC-02: conclusions a later green run of the same check replaces; the jobs whose failure it never replaces (sec1027). */
const SUPERSEDABLE = new Set(['failure', 'timed_out', 'cancelled']);
export const SECURITY_JOBS = new Set(['secrets', 'security']);
const MERGE_GATE = { name: 'merge-gate', path: '.github/workflows/merge-gate.yml' };

const NEEDED_BEFORE_VERDICT = ['requirements', 'web'];

/**
 * CI for `syncConfirm` only: every check on `sha` except `merge-gate` of `merge-gate.yml`. After a sync that check is
 * red until a verdict names the new head, the very verdict `syncConfirm` posts, so counting it is a deadlock. It is
 * matched by its workflow file (runs unreadable → nothing left out). The merge still needs it green: `evaluate` counts it.
 * With the gate left out, `requirements` and `web` must be among the counted checks (as `ml.sh` waits for them): right
 * after a sync one quick check may be the only finished one, and before this exception the red gate stopped that case.
 */
async function ciBeforeVerdict(gh, sha, ciOptions) {
  const runs = await checkRuns(gh, sha);
  let workflows = new Map();
  try { workflows = await workflowRuns(gh, sha); } catch { workflows = new Map(); }
  const rest = runs.filter((r) => !(r.name === MERGE_GATE.name && workflows.get(r.check_suite?.id)?.path === MERGE_GATE.path));
  const v = ciVerdict(rest, sha, { ...ciOptions, workflows });
  if (rest.length === runs.length) return v;
  const missing = NEEDED_BEFORE_VERDICT.filter((name) => !rest.some((r) => r.name === name));
  if (v.ok && missing.length) return { done: false, ok: false, text: `CI: no ${missing.join(', ')} check on ${short(sha)} yet (not finished)` };
  return { ...v, text: `${v.text}; merge-gate not counted (it waits for this verdict)` };
}

/**
 * CI on `sha`. With `acceptCancelled` (automerge only), a `cancelled` run of any job counts as passed when a run of
 * the same name and app on the same head succeeded and started later: a newer replacement (never one of an older run of
 * pr-checks.yml, `olderPrRun`: the draft's run goes on next to the full one). An older
 * `failure` / `timed_out` / `cancelled` run of any job (security jobs: `cancelled` only, `SECURITY_JOBS`) is replaced by a
 * later event's green run only with `acceptSuperseded` (PRC-02; off by default; the merge-ready CLI sets it, automerge does not; sec1575: `acceptCancelled` alone, which automerge
 * passes, never turns it on). For the check `merge-gate` of `.github/workflows/merge-gate.yml` only (same `acceptSuperseded` switch):
 * the `pull_request` run fails until the verdicts are posted and the `pull_request_review` run is green, so a later-created
 * success of either event on the same head repository and branch replaces an older failure/cancelled run, and a cancelled run
 * is replaced by a success of the same file and source created at the same second or later. Every PR workflow with
 * `concurrency: cancel-in-progress` (pr-checks, pr-sensitive-label, pr-description)
 * cancels its older run when a newer one starts on the same head (#1019, #1024, #1025). A cancelled run without
 * such a twin, or with a start time missing on either run, stays red.
 *
 * Heavy tests once per PR (owner 2026-12-21): while the newest workflow run with the job `heavy-tests-deferred` did not
 * skip it, the heavy tests of this head have not run, so CI is not finished (`deferred: true`), however green the rest
 * is. After «Ready for review» one newer workflow run must have the skipped marker, its own green `api` and green heavy
 * jobs (`heavyState`), so the `api` of the draft's run is never taken for it; a partial re-run keeps the workflow run.
 */
export function ciVerdict(runs, sha, { acceptCancelled = false, acceptSuperseded = false, workflows = new Map() } = {}) {
  if (runs.length === 0) return { done: false, ok: false, text: `CI: no check runs yet on ${short(sha)} (not finished)` };
  const open = runs.filter((r) => r.status !== 'completed');
  if (open.length) return { done: false, ok: false, text: `CI: ${open.length} of ${runs.length} check runs not completed on ${short(sha)} (${open.map((r) => r.name).join(', ')})` };
  const startedAt = (r) => (r.started_at ? Date.parse(r.started_at) : NaN);
  const newer = (o, r) => Number.isFinite(startedAt(o)) && Number.isFinite(startedAt(r)) && startedAt(o) > startedAt(r);
  const older = olderPrRun(runs);
  const twin = (r) => acceptCancelled === true && r.conclusion === 'cancelled' && runs.some((o) => o !== r && o.name === r.name && o.app?.id === r.app?.id && o.conclusion === 'success' && newer(o, r) && !older(o, r));
  // PRC-02 (lead decision 2026-12-11): with `acceptSuperseded` only (sec1575), an older failure/timed_out/cancelled
  // run is replaced by a later-started success of the same name and app on the same head (a re-run of an old PR-body
  // event fails with the old body while the newest run is green). Security jobs (sec1027) stay red on failure/timed_out.
  // sec1563: the replacing run must come from the same workflow file and a later event (the workflow run's created_at,
  // which a re-run keeps): a re-run of an old event replays its old payload, and a job of another workflow may share the name.
  const wf = (r) => (workflows instanceof Map ? workflows.get(r.check_suite?.id) : undefined);
  const laterEvent = (o, r) => {
    const a = wf(o);
    const b = wf(r);
    return !!a && !!b && a.path === b.path && typeof a.source === 'string' && a.source === b.source && Number.isFinite(a.created) && Number.isFinite(b.created) && a.created > b.created;
  };
  // PRC-02 merge-gate re-run: the check `merge-gate` of `merge-gate.yml` runs on `pull_request` (red while no verdicts
  // exist) and again on `pull_request_review` (green once they are posted); the sources differ only in the event. For
  // that check alone, a later-created success of the same file with either event, same head repository and branch
  // (the one-PR-per-head rule is already part of `source`), replaces an older failure/cancelled run; a cancelled run
  // is also replaced by a success created at the same second (two reviews at once start two runs; one is cancelled).
  const gateEvents = ['pull_request', 'pull_request_review'];
  const gateRest = (src) => (typeof src === 'string' ? gateEvents.map((e) => (src.startsWith(`${e}|`) ? src.slice(e.length + 1) : undefined)).find((x) => x !== undefined) : undefined);
  const isGate = (r) => r.name === MERGE_GATE.name && wf(r)?.path === MERGE_GATE.path;
  const gateReplaces = (o, r) => {
    const a = wf(o);
    const b = wf(r);
    if (!isGate(o) || !isGate(r) || !Number.isFinite(a.created) || !Number.isFinite(b.created)) return false;
    const rest = gateRest(a.source);
    if (rest === undefined || rest !== gateRest(b.source)) return false;
    return a.created > b.created || (a.created === b.created && r.conclusion === 'cancelled');
  };
  const supersede = (r) => acceptSuperseded === true && SUPERSEDABLE.has(r.conclusion) && (r.conclusion === 'cancelled' || !SECURITY_JOBS.has(r.name))
    && runs.some((o) => o !== r && o.name === r.name && o.app?.id === r.app?.id && o.conclusion === 'success' && (laterEvent(o, r) || gateReplaces(o, r)));
  const accepted = runs.filter((r) => twin(r) || supersede(r));
  const bad = runs.filter((r) => r.name !== HEAVY_DEFERRED_JOB && r.conclusion !== 'success' && r.conclusion !== 'skipped' && !accepted.includes(r));
  if (bad.length) return { done: true, ok: false, text: `CI: not green on ${short(sha)}: ${bad.map((r) => `${r.name}=${r.conclusion}`).join(', ')}${heavyStillDeferred(runs) ? '; heavy tests deferred' : ''}` };
  const heavy = heavyState(runs);
  if (heavy === 'deferred') return { done: false, ok: false, deferred: true, text: `CI: heavy tests deferred on ${short(sha)} (draft PR: api integration and e2e have not run; mark the PR ready for review)` };
  if (heavy === 'unfinished') return { done: false, ok: false, text: `CI: the full run after the draft has not finished on ${short(sha)}` };
  const skipped = runs.filter((r) => r.conclusion === 'skipped').length;
  const extra = [skipped ? `${skipped} skipped` : '', accepted.length ? `${accepted.map((r) => `${r.conclusion} ${r.name}`).join(', ')} with a newer successful run of the same name` : ''].filter(Boolean).join('; ');
  return { done: true, ok: true, text: `CI: ${runs.length} check runs success/skipped on ${short(sha)}${extra ? ` (${extra})` : ''}` };
}

/** The latest review (by submitted_at) with a verdict line of `kind`: `{ verdict, commit, id }` or null. */
export function latestVerdict(reviews, kind) {
  return verdicts(reviews, kind).at(-1) ?? null;
}

/** The reviews with a verdict line of `kind`, oldest first. */
function verdicts(reviews, kind) {
  return reviews
    .filter((r) => r.state !== 'DISMISSED' && r.state !== 'PENDING' && r.submitted_at)
    .map((r) => ({ verdict: verdictOf(r.body ?? '', kind), commit: r.commit_id, id: r.id, at: Date.parse(r.submitted_at) }))
    .filter((v) => v.verdict)
    .sort((a, b) => a.at - b.at || a.id - b.id);
}

/** `light` (`lightContext`): no verdict is needed and a Ready on any commit counts; «Changes requested» still blocks. */
export function verdictLine(reviews, kind, head, light = false) {
  const name = kind === 'security' ? 'Security verdict' : 'Verdict';
  const v = latestVerdict(reviews, kind);
  if (!v) return light ? { ok: true, text: 'light PR: no review needed' } : { ok: false, text: `${name}: none on the PR` };
  if (v.verdict !== 'Ready') return { ok: false, text: `${name}: latest is «${v.verdict}» (review ${v.id} on ${short(v.commit)})` };
  if (v.commit === head) return { ok: true, text: `${name}: Ready on ${short(head)} (review ${v.id})` };
  if (light) return { ok: true, text: `${name}: Ready on ${short(v.commit)}, counts for this light PR (head ${short(head)}, review ${v.id})` };
  return { ok: false, text: `${name}: latest Ready is on ${short(v.commit)}, head is ${short(head)}` };
}

/** A PR that needs no security review is still blocked by a latest security verdict that is not Ready. */
export function securityBlock(reviews) {
  const v = latestVerdict(reviews, 'security');
  return v && v.verdict !== 'Ready' ? `Security verdict: latest is «${v.verdict}» (review ${v.id} on ${short(v.commit)})` : null;
}

/**
 * The latest `labeled` event of `label` on PR `n` (the issue events API): `{ actor, viaApp }` (the login, and
 * whether the event has `performed_via_github_app`: true, false, or null when the field is missing), or `{ actor: null }`
 * when no such event is listed. Throws when the events cannot be read (the caller fails closed).
 */
export async function labelEvent(gh, n, label) {
  const events = await paged(gh, `repos/{owner}/{repo}/issues/${n}/events?per_page=100`);
  const last = events.filter((e) => e.event === 'labeled' && e.label?.name === label).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).at(-1);
  if (!last) return { actor: null, viaApp: null };
  const app = last.performed_via_github_app;
  return { actor: last.actor?.login ?? null, viaApp: app === null ? false : app && typeof app === 'object' ? true : null };
}

export const sizeExceptionEvent = (gh, n) => labelEvent(gh, n, SIZE_EXCEPTION_LABEL);
/** The actor of the latest `labeled` event of `size-exception`: a login, or null when no such event is listed. */
export const sizeExceptionActor = async (gh, n) => (await sizeExceptionEvent(gh, n)).actor;

const TEST_PATH = /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\./;
const GENERATED_CONTRACT = ['packages/api-contract/openapi.json', 'packages/api-contract/src/schema.ts'];

/** Module of a path: `apps/api/src/modules/<m>`, else the top-level area (`apps/<a>`, `packages/<p>`, `tools/<t>`, or the first folder, e.g. `docs`; a root file is `.`). */
export function moduleOf(f) {
  const m = /^apps\/api\/src\/modules\/([^/]+)\//.exec(f);
  if (m) return `apps/api/src/modules/${m[1]}`;
  const parts = f.split('/');
  if (parts.length === 1) return '.';
  return ['apps', 'packages', 'tools'].includes(parts[0]) && parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Counted size of the PR files list (GitHub `pulls/{n}/files`): additions plus deletions without test files and the
 * generated contract, and the modules (`moduleOf`) of the counted files. `null` when the list is missing, truncated
 * (GitHub caps it at 3000 files) or has a file without line counts: the caller fails closed.
 */
export function sizeOfFiles(files) {
  if (!Array.isArray(files) || files.length >= 3000) return null;
  let a = 0;
  let d = 0;
  const modules = new Set();
  for (const f of files) {
    if (typeof f?.filename !== 'string' || !Number.isInteger(f.additions) || !Number.isInteger(f.deletions)) return null;
    if (TEST_PATH.test(f.filename) || GENERATED_CONTRACT.includes(f.filename)) continue;
    a += f.additions;
    d += f.deletions;
    modules.add(moduleOf(f.filename));
  }
  return { a, d, n: a + d, modules };
}

/**
 * Does the label count? `ex` = `{ owner, actor, viaApp, body }` or `{ error }` (events unread). It counts when the actor is the owner and
 * either no app was used, or an app was used and the body has a «Рішення власника (…)» line that mentions the label. Fails closed.
 */
export function labelTrust(label, ex = {}) {
  const { owner, actor, error, viaApp, body, outOfScope } = ex;
  const no = (text) => ({ ok: false, text });
  if (outOfScope) return no(`the label ${label} applies only to PR #${GATE_EXCEPTION_PRS.join(', #')} (one-time owner exception, 2026-12-17)`);
  if (error) return no(`the label ${label} cannot be verified, issue events unread (${error})`);
  if (!owner) return no(`the label ${label} cannot be verified, no known repo owner`);
  if (!actor) return no(`the label ${label} has no «labeled» event in the issue events`);
  if (actor !== owner) return no(`the label ${label} was put by ${actor}, not the owner ${owner}`);
  if (viaApp === false) return { ok: true, text: `label ${label} put by the owner ${owner}` };
  if (viaApp !== true) return no(`the label ${label} cannot be verified, the event does not say whether an app put it (performed_via_github_app unreadable)`);
  if (!hasExceptionDecisionLine(body, label)) return no(`the label ${label} was put via an app (not by the owner's own hand) and the PR body has no «Рішення власника (YYYY-MM-DD): … ${label} …» line with the owner's verbatim answer`);
  return { ok: true, text: `label ${label} put via an app on the owner ${owner}'s account, the PR body quotes the owner's decision` };
}

/** True when the PR needs the `size-exception` label: over `SIZE_LIMIT` counted lines in more than one module (an unreadable list needs it too). */
export function needsSizeException(files) {
  const s = sizeOfFiles(files);
  return !s || (s.n > SIZE_LIMIT && s.modules.size > 1);
}

/**
 * The size limit of AGENTS.md step 1: `{ ok, text }` from the PR files list and labels. The label is required only
 * for more than one module and more than `SIZE_LIMIT` lines (added plus deleted, without tests and the generated
 * contract). The label is no exception by itself: `exception` = `{ owner, actor, viaApp, body }` (the label's last actor,
 * whether it was put via a GitHub app, and the PR body) or `{ error }` (events unread). Counts when the actor is the
 * owner and either no app was used, or an app was used and the body has a «Рішення власника (…)» line that mentions
 * `size-exception` (AGENTS.md step 1). An unreadable or truncated list fails closed unless both `size-exception` and `gate-exception` count (`gateException`, same shape).
 */
export function sizeLine(files, labels, exception = {}, gateException = {}) {
  const s = sizeOfFiles(files);
  if (!s) {
    const no = 'size: the PR files list is unread, truncated (GitHub caps it at 3000) or has no line counts';
    if (!labels.includes(SIZE_EXCEPTION_LABEL) || !labels.includes(GATE_EXCEPTION_LABEL)) return { ok: false, text: no };
    const [a, b] = [labelTrust(SIZE_EXCEPTION_LABEL, exception), labelTrust(GATE_EXCEPTION_LABEL, gateException)];
    if (!a.ok || !b.ok) return { ok: false, text: `${no}; ${[a, b].filter((t) => !t.ok).map((t) => t.text).join('; ')}` };
    return { ok: true, text: `size: the PR files list is truncated (GitHub caps it at 3000), accepted under the labels ${SIZE_EXCEPTION_LABEL} and ${GATE_EXCEPTION_LABEL} (${a.text}; ${b.text})` };
  }
  const head = `size: ${s.n} lines (+${s.a} −${s.d}) in ${s.modules.size} module(s), tests and generated contract not counted`;
  if (s.n <= SIZE_LIMIT) return { ok: true, text: `${head}, limit ${SIZE_LIMIT}` };
  if (s.modules.size <= 1) return { ok: true, text: `${head}, over ${SIZE_LIMIT} but one module` };
  if (!labels.includes(SIZE_EXCEPTION_LABEL)) return { ok: false, text: `${head} over the AGENTS.md step 1 limit of ${SIZE_LIMIT} in more than one module without the label ${SIZE_EXCEPTION_LABEL} (split the PR or ask the owner)` };
  const t = labelTrust(SIZE_EXCEPTION_LABEL, exception);
  return { ok: t.ok, text: `${head} over ${SIZE_LIMIT}${t.ok ? ',' : ':'} ${t.text}` };
}

/** The `Model:` name of a review body (prose only: not code, quotes or comments), or null. */
const modelOf = (body) => /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Model(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*(\S.*?)[ \t]*$/im.exec(prose(body))?.[1]?.replace(/\*+$/, '') ?? null;

/**
 * Weekly review 57, proposal 6: for a PR with a checked category (`categories`), the first counted review with a
 * «Security verdict» must have a `Model:` line naming an Opus model. `reviews` are the counted (owner) reviews.
 * A missing review, line or `created_at` fails closed; a PR created before the cutoff is exempt.
 */
export function modelLine(reviews, categories, createdAt) {
  const checked = categories.filter((c) => MODEL_CHECKED_CATEGORIES.includes(c));
  if (!checked.length) return null;
  const label = `model (${checked.join(', ')})`;
  const created = Date.parse(createdAt ?? '');
  if (!Number.isFinite(created)) return { ok: false, text: `${label}: the PR has no valid created_at, cannot tell whether the check applies` };
  if (created < Date.parse(MODEL_CHECK_CUTOFF)) return { ok: true, text: `${label}: not checked, PR created before ${MODEL_CHECK_CUTOFF.slice(0, 10)}` };
  const first = reviews
    .filter((r) => r.state !== 'DISMISSED' && r.state !== 'PENDING' && r.submitted_at && verdictOf(r.body ?? '', 'security'))
    .sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at) || a.id - b.id)[0];
  if (!first) return { ok: false, text: `${label}: no Security verdict review to read the model from` };
  const model = modelOf(first.body ?? '');
  if (!model) return { ok: false, text: `${label}: the first Security verdict review (${first.id}) has no «Model:» line` };
  if (!/^(?:claude[ -])?opus(?![\p{L}\p{N}])/iu.test(model)) return { ok: false, text: `${label}: the first Security verdict review (${first.id}) names «${model}», not Opus` };
  return { ok: true, text: `${label}: the first Security verdict review (${first.id}) names ${model}` };
}

/**
 * Review rounds of AGENTS.md step 5: the rounds that ended in «Changes requested», per kind, counted once per
 * reviewed commit. A third one means a third round caused by findings (after round 2 the reviewer supplies the fix).
 */
export function roundsLine(reviews, gateException) {
  const counted = { review: new Set(), security: new Set() };
  for (const r of reviews) {
    if (r.state === 'DISMISSED' || r.state === 'PENDING' || !r.submitted_at) continue;
    for (const kind of ['review', 'security']) if (verdictOf(r.body ?? '', kind) === 'Changes requested') counted[kind].add(r.commit_id);
  }
  const over = Object.entries(counted).filter(([, set]) => set.size > MAX_CHANGES_REQUESTED_ROUNDS);
  if (over.length && gateException && labelTrust(GATE_EXCEPTION_LABEL, gateException).ok) {
    return { ok: true, text: `rounds: «Changes requested» on ${over.map(([k, set]) => `${set.size} ${k} head(s)`).join(', ')}, third round accepted under the label ${GATE_EXCEPTION_LABEL} (${labelTrust(GATE_EXCEPTION_LABEL, gateException).text})` };
  }
  if (over.length) {
    const what = over.map(([kind, set]) => `${kind === 'security' ? 'Security verdict' : 'Verdict'} «Changes requested» on ${set.size} heads (${[...set].map(short).join(', ')})`).join('; ');
    return { ok: false, text: `rounds: third review round caused by findings: ${what}; AGENTS.md step 5 allows two; close the PR and redo the work in smaller parts (no exception)` };
  }
  return { ok: true, text: `rounds: ${counted.review.size} «Changes requested» round(s), ${counted.security.size} security; limit ${MAX_CHANGES_REQUESTED_ROUNDS}` };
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

/**
 * The text catalogues of both sides, merged and checked (`textsMerge`), with `main` pinned to the last commit of the
 * `head...main` comparison `cmp`. Throws or refuses on anything incomplete.
 */
async function textsCheck(gh, pr, cmp, prFileObjs) {
  const no = (reason) => ({ ok: false, reason });
  if (!Number.isInteger(pr.changed_files) || prFileObjs.length >= 3000 || prFileObjs.length < pr.changed_files) return no('the PR files list is truncated');
  const commits = cmp.commits ?? [];
  if (!commits.length || commits.length !== cmp.total_commits) return no("main's commit list is incomplete");
  const refs = { base: cmp.merge_base_commit?.sha, main: commits.at(-1).sha, head: pr.head.sha };
  if (Object.values(refs).some((r) => !/^[0-9a-f]{40}$/.test(r ?? ''))) return no('no merge base or head SHA');
  const changed = [...cmp.files, ...prFileObjs].find((f) => [f.filename, f.previous_filename].some((p) => TEXT_CATALOGUES.includes(p)) && f.status !== 'modified');
  if (changed) return no(`a text catalogue is ${changed.status ?? 'of unknown status'}`);
  const catalogues = {};
  for (const file of TEXT_CATALOGUES) {
    catalogues[file] = {};
    for (const [side, ref] of Object.entries(refs)) catalogues[file][side] = await gh([`repos/{owner}/{repo}/contents/${file}?ref=${ref}`, '-H', 'Accept: application/vnd.github.raw+json']);
  }
  return textsMerge({ catalogues, mainFiles: cmp.files, prFiles: prFileObjs });
}

async function syncLine(gh, pr, prFileObjs) {
  const cmp = await json(gh, [`repos/{owner}/{repo}/compare/${pr.head.sha}...main`]);
  const files = cmp.files ?? [];
  const names = (list) => list.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);
  const input = { count: files.length, mainFiles: names(files), prFiles: names(prFileObjs) };
  const r = syncNeeded(input);
  // PRC-02 (owner 2026-12-31): when the text catalogues are the only reason, a clean and checked merge needs no sync.
  if (!r.needed || syncNeeded({ ...input, mainFiles: input.mainFiles.filter((f) => !TEXT_CATALOGUES.includes(f)) }).needed) return { ok: !r.needed, text: r.text };
  let t;
  try {
    t = await textsCheck(gh, pr, cmp, prFileObjs);
  } catch (e) {
    t = { ok: false, reason: String(e.message ?? e).replace(/\s+/g, ' ').slice(0, 200) };
  }
  if (t.ok) return { ok: true, text: `no sync needed (texts of both sides merge cleanly: ${t.keys} keys)` };
  return { ok: false, text: `${r.text}; texts: ${t.reason.replaceAll('no sync needed', 'sync')}` };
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
  // An unreadable list must never read as «no verdict» (a light PR would pass): anything but pages of reviews throws.
  const pages = await json(gh, [`repos/{owner}/{repo}/pulls/${n}/reviews?per_page=100`, '--paginate', '--slurp']);
  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw new Error(`PR #${n}: the reviews list is unreadable`);
  const reviews = pages.flat().filter((r) => owner && r.user?.login === owner);
  return { pr, head, labels, prFileObjs, sensitive, owner, reviews };
}

/**
 * Whether the PR is light (lib/light.mjs). Not light when the files list is short of the PR's own `changed_files` or
 * that count is missing, when no repo owner is known (then no review can be read as a verdict), or when a review holds a
 * verdict that cannot be read (`unreadVerdict`).
 */
export function lightContext({ pr, labels, prFileObjs, owner, reviews }) {
  const truncated = !Number.isInteger(pr.changed_files) || prFileObjs.length >= 3000 || prFileObjs.length < pr.changed_files;
  return Boolean(owner) && !unreadVerdict(reviews) && isLightPr({ labels, files: prFileObjs, truncated });
}

/** The `owner-decision` label's condition: the PR body has a «Рішення власника (YYYY-MM-DD): …» line. */
export function ownerDecisionLine(pr) {
  const has = hasOwnerDecisionLine(pr.body);
  return { ok: has, text: has ? 'owner-decision: body has a «Рішення власника (YYYY-MM-DD): …» line (the decision log: lead checks)' : 'owner-decision: body has no «Рішення власника (» line (format: «Рішення власника (YYYY-MM-DD): …»)' };
}

/** The exception of `label` for the PR: its event and the body, or `{ error }` (fails closed). */
async function exceptionOf(gh, n, label, owner, body) {
  if (label === GATE_EXCEPTION_LABEL && !GATE_EXCEPTION_PRS.includes(Number(n))) return { owner, outOfScope: true };
  try {
    return { owner, body, ...(await labelEvent(gh, n, label)) };
  } catch (e) {
    return { owner, error: String(e.message ?? e).slice(0, 200) };
  }
}

/** The size line; reads a label's event only when the exception is needed (fails closed on an API error). */
export async function sizeCheck(gh, n, pr, prFileObjs, labels, owner) {
  const need = (label) => labels.includes(label) && needsSizeException(prFileObjs);
  const unread = !sizeOfFiles(prFileObjs);
  const exception = need(SIZE_EXCEPTION_LABEL) ? await exceptionOf(gh, n, SIZE_EXCEPTION_LABEL, owner, pr.body) : { owner, body: pr.body };
  const gate = unread && need(GATE_EXCEPTION_LABEL) ? await exceptionOf(gh, n, GATE_EXCEPTION_LABEL, owner, pr.body) : { owner, body: pr.body };
  return sizeLine(prFileObjs, labels, exception, gate);
}

/** The rounds line; reads the `gate-exception` event only when a third round needs it (fails closed on an API error). */
export async function roundsCheck(gh, n, pr, labels, owner, reviews) {
  const plain = roundsLine(reviews);
  if (plain.ok || !labels.includes(GATE_EXCEPTION_LABEL)) return plain;
  return roundsLine(reviews, await exceptionOf(gh, n, GATE_EXCEPTION_LABEL, owner, pr.body));
}

/** The sensitive categories: the `sensitive:<category>` labels and the classified paths. */
export function sensitiveCategories(labels, prFileObjs) {
  return [...new Set([...labels.filter((l) => l.startsWith('sensitive:')).map((l) => l.slice('sensitive:'.length)), ...classifyFiles(prFileObjs, { truncated: prFileObjs.length >= 3000 }).categories])];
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

  const ci = await ciOn(gh, head, ciOptions);
  add(ci.ok, ci.text);
  const v = verdictLine(reviews, 'review', head, lightContext({ pr, labels, prFileObjs, owner, reviews }));
  add(v.ok, v.text);
  if (sensitive) {
    const s = verdictLine(reviews, 'security', head);
    add(s.ok, s.text);
  } else {
    const s = securityBlock(reviews);
    if (s) add(false, s);
  }
  if (labels.includes('owner-decision')) {
    const od = ownerDecisionLine(pr);
    add(od.ok, od.text);
  }
  const state = await mergeState(gh, n, sleep);
  add(typeof state === 'string' && !['dirty', 'unknown', 'draft'].includes(state), `mergeable_state: ${state}${state === 'dirty' ? ' (conflict; CI does not run on it)' : state === 'unknown' ? ' (still unknown, ask again)' : ''}`);
  const sync = await syncLine(gh, pr, prFileObjs);
  add(sync.ok, sync.text);
  const size = await sizeCheck(gh, n, pr, prFileObjs, labels, owner);
  add(size.ok, size.text);
  const model = modelLine(reviews, sensitiveCategories(labels, prFileObjs), pr.created_at);
  if (model) add(model.ok, model.text);
  const rounds = await roundsCheck(gh, n, pr, labels, owner, reviews);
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
 * `old`, every commit since `old` is a mechanical merge of `main` (`mainMergesOnly`), CI is green on the head
 * (`merge-gate` aside, `ciBeforeVerdict`), the PR's diff is `unchanged` and, for a `sensitive` PR, `sensitiveSync` gives `ok`. Otherwise it posts nothing and
 * says why (→ a confirmation round by a reviewer agent). Returns `{ posted, lines }`.
 */
export async function syncConfirm(n, { gh, git = realGit(ROOT), base = 'origin/main', fetch = true, foundationMd, ci: ciOptions = {}, cwd = ROOT, checkOnly = false } = {}) {
  const context = await prContext(gh, n);
  const { head, sensitive, reviews, pr } = context;
  const say = (text) => ({ posted: 0, lines: [`sync-confirm: ${text}`] });
  const patched = await patchConfirm(n, { gh, git, base, fetch, ciOptions, cwd, checkOnly, context });
  if (patched) return patched;
  if (checkOnly) return say('no patch confirmation pending');
  const rv = latestVerdict(reviews, 'review');
  const sv = sensitive ? latestVerdict(reviews, 'security') : null;
  if (lightContext(context)) {
    const s = sensitive ? null : securityBlock(reviews);
    if (s) return say(`light PR: ${s}, a newer «Security verdict: Ready» is needed; nothing posted`);
    const v = verdictLine(reviews, 'review', head, true);
    return say(`${v.ok ? 'light PR: no review needed' : `light PR: ${v.text}, a newer «Verdict: Ready» is needed`}; nothing posted`);
  }
  if (!sensitive && securityBlock(reviews)) return say(`${securityBlock(reviews)}; nothing posted`);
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
  const ci = await ciBeforeVerdict(gh, head, ciOptions);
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
  const post = (text) => postReview(gh, n, head, text);
  await post(body('Verdict: Ready'));
  if (!sensitive) return { posted: 1, lines: [`sync-confirm: posted «Verdict: Ready» on ${short(head)} (sync of ${short(old)})`] };
  await post(body('Security verdict: Ready'));
  const line = SENSITIVE_SYNC_BODY_LINE(head);
  await gh(['-X', 'PATCH', `repos/{owner}/{repo}/pulls/${n}`, '-f', `body=${(pr.body ?? '').replace(/\s*$/, '')}\n\n${line}\n`]);
  return { posted: 2, lines: [`sync-confirm: posted «Verdict: Ready» and «Security verdict: Ready» on ${short(head)} (sync of ${short(old)}); body line added`] };
}

/** Every review this script posts on a PR's head. */
const postReview = (gh, n, head, text) => gh(['-X', 'POST', `repos/{owner}/{repo}/pulls/${n}/reviews`, '-f', `commit_id=${head}`, '-f', 'event=COMMENT', '-f', `body=${text}`]);

/** The patch case of `syncConfirm` (lib/patch-confirm.mjs); null = not this case. `checkOnly`: all but CI, posts nothing. */
async function patchConfirm(n, { gh, git, base, fetch, ciOptions, cwd, checkOnly, context }) {
  const { head, sensitive, reviews } = context;
  const withBody = (v) => v && { ...v, body: reviews.find((r) => r.id === v.id)?.body ?? '' };
  const found = { review: withBody(latestVerdict(reviews, 'review')), ...(sensitive ? { security: withBody(latestVerdict(reviews, 'security')) } : {}) };
  if (fetch && Object.values(found).some((v) => v && v.commit !== head)) {
    git(['fetch', '-q', 'origin', 'main']);
    git(['fetch', '-q', 'origin', `pull/${n}/head`]);
  }
  const c = patchCase({ found, head, sensitive, base, testPath: TEST_PATH, git, cwd });
  if (!c) return null;
  const say = (text) => ({ posted: 0, lines: [`sync-confirm: patch: ${text}`] });
  // Ready verdicts with a mismatch are left to the sync path (a marked optional patch, then only a sync).
  if (!c.ok && Object.values(found).every((v) => v?.verdict === 'Ready')) return null;
  if (!c.ok) return say(`${c.why}; nothing posted (a reviewer agent confirms)`);
  if (!sensitive && securityBlock(reviews)) return say(`${securityBlock(reviews)}; nothing posted`);
  if (checkOnly) return { posted: 0, pending: true, lines: ['PATCH-CONFIRM PENDING'] };
  const ci = await ciBeforeVerdict(gh, head, ciOptions);
  if (!ci.ok) return say(`${ci.text}; nothing posted`);
  const body = (verdict) => [
    `Reviewed head: ${head}`,
    `Previous reviewed head: ${c.old}`,
    '',
    `Виправлення дорівнює латкам рецензії (${c.ids.join(', ')}) слово в слово, рецензент позначив «Patch closes review: yes»; підтверджує скрипт, \`merge-ready.mjs --sync-confirm ${n}\`.`,
    '',
    `- \`patch-equal ${c.old} ${head}\` → \`equal\``,
    `- ${ci.text}`,
    '',
    verdict,
  ].join('\n');
  await postReview(gh, n, head, body('Verdict: Ready'));
  if (sensitive) await postReview(gh, n, head, body('Security verdict: Ready'));
  return { posted: sensitive ? 2 : 1, lines: [`sync-confirm: patch: posted «Verdict: Ready»${sensitive ? ' and «Security verdict: Ready»' : ''} on ${short(head)} (reviewers' patches on ${short(c.old)})`] };
}

/**
 * `--wait`: poll every 60 s until the CI of every PR has finished (no check runs yet = not finished). A draft whose heavy
 * tests are deferred has nothing left to run, so it counts as finished (and is NOT READY).
 */
export async function waitCi(numbers, { gh, sleep = sleepReal, log = () => {}, intervalMs = 60000 } = {}) {
  for (;;) {
    let left = 0;
    for (const n of numbers) {
      try {
        const pr = await json(gh, [`repos/{owner}/{repo}/pulls/${n}`]);
        const ci = ciVerdict(await checkRuns(gh, pr.head.sha), pr.head.sha);
        if (!ci.done && !(ci.deferred && pr.draft === true)) left++;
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
  const check = argv.includes('--patch-check');
  const numbers = argv.filter((a) => a !== '--wait' && a !== '--sync-confirm' && a !== '--patch-check');
  if (!numbers.length || !numbers.every((a) => /^\d+$/.test(a))) {
    err('usage: node tools/pr-rules/merge-ready.mjs [--wait] [--sync-confirm] [--patch-check] <PR> [<PR>…]');
    return 2;
  }
  // `--patch-check <PR>`: is a patch confirmation waiting? (`ml.sh` asks before it waits for CI.) Writes nothing.
  if (check) {
    for (const n of numbers) (await syncConfirm(n, { gh, checkOnly: true, ...(git ? { git } : {}), ...syncOptions })).lines.forEach((l) => out(l));
    return 0;
  }
  if (wait) await waitCi(numbers, { gh, sleep, log: err, intervalMs });
  // PRC-02 (lead decision 2026-12-12): the CLI, plain and `--wait`, lets a later event's green run replace an old failure.
  const ci = { acceptSuperseded: true };
  let all = true;
  for (const n of numbers) {
    if (numbers.length > 1) out(`== PR #${n}`);
    if (confirm) (await syncConfirm(n, { gh, ci, ...(git ? { git } : {}), ...syncOptions })).lines.forEach((l) => out(l));
    const r = await evaluate(n, { gh, sleep, ci });
    r.lines.forEach((l) => out(l));
    all &&= r.ready;
  }
  return all ? 0 : 1;
}
