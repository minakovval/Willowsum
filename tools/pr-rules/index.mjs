#!/usr/bin/env node
// CICD-01 (ADR-0008) entry point for the workflows. Subcommands:
//   label        — PR job: label a sensitive PR by its file paths (`sensitive`, `sensitive:<category>`).
//   description  — PR job: title starts with an existing requirement ID; the description follows the template.
//   changes      — PR job: which path-filtered CI jobs (web, api, local-env, infra) this PR needs; writes
//                  `<job>=true|false` to $GITHUB_OUTPUT (lib/ci-paths.mjs). Any error runs every job.
//   e2e-main     — job `decide` of e2e-main.yml: run the e2e only when app code changed since the last successful run
//                  (lib/e2e-main.mjs); writes `needed`, `base` (the last green SHA) and `reason` to $GITHUB_OUTPUT. Any error runs it.
//   local        — run by an agent before pushing or PATCHing a PR body (no token needed): the
//                  `description` check and the `label` decision on the branch's diff against the base (the release
//                  gate reads the working tree and asks `gh api` whether the row 3 PR is merged, skipped without it).
//                  Flags: --title <PR title> (or --title-file <file>), --body-file <file> (the body to send),
//                  --base <ref> (default origin/main), --root <dir> (default this repository). Exit 1 when the description would fail CI.
//   pre-commit   — the git hook (.githooks/pre-commit): Prettier and ESLint on the staged content of staged files.
//   pre-push     — the git hook (.githooks/pre-push): the open PR's description check before the push; warnings
//                  on a CI run still going and on a push into a Ready PR without a reason (lib/pre-push.mjs).
//   alerted      — scheduled job, after `daily --outputs` found something: fail the run.
//   daily        — scheduled job: check main and the PRs merged into it; open or update the alert issue.
//                  Flags: --since <ISO> --until <ISO> (default: where the checked time ends, lib/fetch.mjs windowStart, at most
//                  7 days, else 25 hours), --save-input <file>, --input <file> (evaluate a recorded input, no
//                  network), --issue (write the alert issue; without it the run only prints: dry run),
//                  --outputs (write `alert=true|false` to $GITHUB_OUTPUT instead of failing on findings).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLog } from './lib/process-changes.mjs';
import { readBrowserTables } from './lib/browser-tables.mjs';
import { apiIntegrationNeeded, heavyDeferred, jobsToRun, outputLines } from './lib/ci-paths.mjs';
import { selectE2e } from './lib/e2e-select.mjs';
import { engineIdle } from './lib/engine-idle.mjs';
import { recordEngineIdle } from './lib/engine-idle-at.mjs';
import { baselines, decide } from './lib/e2e-main.mjs';
import { checkDescription, isShortDescription, requirementIds } from './lib/description.mjs';
import { isLightPr } from './lib/light.mjs';
import { warnWeakenedTests } from './lib/weakened-tests.mjs';
import { continuationProblems, readContinuation } from './lib/direction-line.mjs';
import { countedReviewIds, technicalDecisions } from './lib/decision-lines.mjs';
import { evaluate, needsAlert, render } from './lib/daily.mjs';
import { DAILY_CHECK, baseMapFor, closeAlertIssue, closeAlertOnDone, errorClass, fetchDailyInput, mayCloseAlert, upsertAlertIssue, windowAnnotation, windowStart } from './lib/fetch.mjs';
import { client, ensureLabel } from './lib/github.mjs';
import { branchCommitsLocal, changedFilesLocal, localClassification } from './lib/local.mjs';
import { releaseErrorCount } from '../req-check/index.mjs';
import { releaseGateProblems } from './lib/release-gate.mjs';
import { firstNonMerge, spFirstApplies, spFirstProblems } from './lib/sp-first.mjs';
import { spProblems } from './lib/sp-line.mjs';
import { preCommit } from './lib/pre-commit.mjs';
import { realPrePush } from './lib/pre-push.mjs';
import {
  OWNER_DECISION_LABEL,
  classifyFiles,
  labelsFor,
  ownerDecisionFiles,
  safeName,
  unionClassification,
} from './lib/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [command, ...args] = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? true) : undefined;
};
const summary = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

function pullRequestEvent() {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (!event.pull_request) throw new Error('This command runs on pull_request events only.');
  return event.pull_request;
}

async function changedFiles(gh, number) {
  return gh.paginate(`/{repo}/pulls/${number}/files?per_page=100`, { max: 3000 });
}

/** Sensitivity of a PR: its files by the PR's map, and by the base branch's map when the PR edits the map. */
async function classifyPr(gh, pr) {
  const files = await changedFiles(gh, pr.number);
  const own = classifyFiles(files, { truncated: files.length < (pr.changed_files ?? 0) });
  return { files, result: unionClassification(own, await baseMapFor(gh, files, pr.base?.sha)) };
}

async function label() {
  const pr = pullRequestEvent();
  const gh = client();
  const { files, result } = await classifyPr(gh, pr);
  const decision = ownerDecisionFiles(files);
  const labels = [...labelsFor(result), ...(decision.length ? [OWNER_DECISION_LABEL] : [])];
  console.log(result.sensitive ? `Sensitive: ${result.categories.join(', ')}` : 'Not sensitive by file paths.');
  for (const c of result.categories) console.log(`  ${c}: ${safeName(result.files[c].slice(0, 10).join(', '))}`);
  if (decision.length) console.log(`Owner decision needed (rules or requirements): ${safeName(decision.slice(0, 10).join(', '))}`);
  summary(
    result.sensitive
      ? `**Чутливий PR** (${result.categories.join(', ')}): потрібна рецензія безпеки з «Security verdict: Ready» (CICD-01 FR 4).`
      : 'Не чутливий за шляхами файлів.',
  );
  if (!labels.length) return;
  if (pr.head?.repo?.full_name !== gh.repo) {
    // A fork's PR gets a read-only token; the daily check still classifies it by its files.
    console.log(`::notice::PR from a fork: labels not set (${labels.join(', ')}).`);
    return;
  }
  for (const name of labels) {
    if (name === OWNER_DECISION_LABEL) {
      await ensureLabel(gh, name, '5319e7', 'CICD-01 FR 3: changes rules or requirements; the PR body records the owner decision');
    } else {
      await ensureLabel(gh, name, 'b60205', 'CICD-01 FR 4: needs a security review (set by file paths)');
    }
  }
  // Labels are only added, never removed: a later push cannot take the mark away.
  await gh.post(`/{repo}/issues/${pr.number}/labels`, { labels });
}

/**
 * NFR-15 FR 22: attach the full text of each changed package.json — after the PR from the checked-out merge commit
 * (what lands on the base branch), before it from the base commit — so the dependency rule does not depend on the
 * patch's formatting. Only read and parsed as JSON, never run. A file that cannot be read is marked (fails closed).
 * A file comparison → base.sha (readBase needs the current state of main → base.ref).
 */
async function attachManifests(gh, files, baseSha) {
  for (const f of files) {
    if (!/(^|\/)package\.json$/.test(f.filename) || f.status === 'removed') continue;
    try {
      f.headContent = fs.readFileSync(path.join(ROOT, f.filename), 'utf8');
      const from = encodeURI(f.previous_filename ?? f.filename).replace(/[?#]/g, encodeURIComponent);
      const { data } = await gh.request('GET', `/{repo}/contents/${from}?ref=${baseSha}`, undefined, { allow404: true });
      if (data === null || f.status === 'added') f.baseContent = null;
      else if (data.encoding === 'base64' && typeof data.content === 'string') f.baseContent = Buffer.from(data.content, 'base64').toString('utf8');
      else throw new Error('base package.json not returned');
    } catch {
      f.manifestUnread = true;
    }
  }
}

/** Ids of the counted reviews on the PR, read only when the body has a «Технічне рішення» line (owner decision 2026-12-11). */
async function reviewIdsFor(gh, pr) {
  if (!technicalDecisions(pr.body).ok.length) return undefined;
  const reviews = await gh.paginate(`/{repo}/pulls/${pr.number}/reviews?per_page=100`, { max: 1000 });
  // Only reviews merge-ready counts (ADR-0008): the repo owner's account, submitted, not dismissed.
  return countedReviewIds(reviews, pr.base?.repo?.owner?.login);
}

/**
 * PRC-02 «SP before work»: the PR's commits (oldest first, at most 250, so the first one is always listed) and whether
 * the first non-merge one is empty: its tree equals its parent's (one small request). An API failure is a problem.
 */
async function spFirstFromApi(gh, pr, documentsOnly) {
  const at = { body: pr.body, createdAt: pr.created_at, documentsOnly };
  if (!spFirstApplies(at)) return [];
  try {
    const listed = await gh.paginate(`/{repo}/pulls/${pr.number}/commits?per_page=100`);
    const commits = listed.map((c) => ({ sha: c.sha, message: c.commit.message, parents: c.parents, tree: c.commit.tree.sha }));
    const first = firstNonMerge(commits);
    if (first) {
      const parent = first.parents[0]?.sha;
      if (!/^[0-9a-f]{40}$/.test(parent ?? '')) throw new Error('the first commit has no parent');
      const tree = (await gh.get(`/{repo}/git/commits/${parent}`)).tree.sha;
      first.empty = first.tree === tree;
    }
    return spFirstProblems({ ...at, commits });
  } catch (e) {
    return [`SP before work: the PR's commits could not be read (${errorClass(e)}); re-run the job.`];
  }
}

/**
 * CICD-02@PoC item 2, owner decision 2026-12-28 (the first week only warns): a light PR gets no review, so say when
 * it weakens a test without a «Змінені тести» line. Never changes the exit code; others are read by a reviewer.
 */
function warnLightPrTests({ files, body, labels, sensitive, truncated, root }, { print, write }) {
  warnWeakenedTests(
    () =>
      !sensitive.sensitive && isLightPr({ files, labels, truncated }) && { files, body, truncated, ids: requirementIds(path.join(root, 'docs/requirements')) },
    { print, write },
  );
}

async function description() {
  const pr = pullRequestEvent();
  const gh = client();
  const { files, result: sensitive } = await classifyPr(gh, pr);
  await attachManifests(gh, files, pr.base.sha);
  const reviewIds = await reviewIdsFor(gh, pr);
  const problems = checkDescription({
    title: pr.title,
    body: pr.body,
    ids: requirementIds(path.join(ROOT, 'docs/requirements')),
    sensitive,
    // The fingerprint rule (owner decision 2026-11-16, item 8) and the dependency rule (NFR-15 FR 22) read the
    // changed files and their patches.
    files,
    filesTruncated: files.length < (pr.changed_files ?? 0),
    labels: (pr.labels ?? []).map((l) => l.name),
    reviewIds,
    createdAt: pr.created_at,
  });
  const documentsOnly = isShortDescription({ files, truncated: files.length < (pr.changed_files ?? 0), sensitive });
  problems.push(...(await spFirstFromApi(gh, pr, documentsOnly)));
  // АН-2: the PRs named by «PR-продовження:» exist.
  problems.push(...(await continuationProblems(pr.body, async (n) => (await gh.request('GET', `/{repo}/pulls/${n}`, undefined, { allow404: true })).data !== null, { self: pr.number, createdAt: pr.created_at })));
  // plan-release §4a: the release of the PR's wave has passed «Перед стартом» — read at the tip of the base branch, not
  // this PR's tree (pr.base.sha is the base at the last push: a card passed on main later would not be seen).
  // Needs the current state of main → base.ref (attachManifests compares files → base.sha).
  const readBase = async (p) => {
    const { data } = await gh.request('GET', `/{repo}/contents/${encodeURI(p)}?ref=${encodeURIComponent(pr.base.ref)}`, undefined, { allow404: true });
    return data?.encoding === 'base64' && typeof data.content === 'string' ? Buffer.from(data.content, 'base64').toString('utf8') : null;
  };
  const isMerged = async (n) => Boolean((await gh.request('GET', `/{repo}/pulls/${n}`, undefined, { allow404: true })).data?.merged_at);
  // ПРЛ-16: `req-check --release <key>` on the checked-out tree (the PR's merge with the base in CI).
  const qualityErrors = async (key) => releaseErrorCount(ROOT, key);
  problems.push(...(await releaseGateProblems({ body: pr.body, files, createdAt: pr.created_at, readFile: readBase, isMerged, qualityErrors })));
  for (const w of spProblems(pr.body).warnings) console.log(`::warning::${safeName(w)}`);
  warnLightPrTests(
    { files, body: pr.body, labels: (pr.labels ?? []).map((l) => l.name), sensitive, truncated: files.length < (pr.changed_files ?? 0), root: ROOT },
    // `%` too: the runner decodes `%0A` inside an annotation.
    { print: (w) => console.log(`::warning::${safeName(w).replaceAll('%', '%25')}`), write: summary },
  );
  if (!problems.length) {
    console.log('PR title and description follow CICD-01 FR 2.');
    return;
  }
  for (const p of problems) console.log(`::error::${safeName(p)}`);
  summary(['**Опис PR не відповідає CICD-01 п. 2:**', '', ...problems.map((p) => `- ${p}`)].join('\n'));
  process.exitCode = 1;
}

async function changes() {
  const pr = pullRequestEvent();
  let run;
  let specs = ''; // the e2e specs to run, as Playwright filters; empty: every spec
  let integration = true; // the integration shards of `api` (owner and lead, 2026-12-17); errors run them
  let deferred = false; // heavy tests wait until the PR is ready for review (owner 2026-12-21); errors run them now
  try {
    const gh = client();
    const files = await changedFiles(gh, pr.number);
    const truncated = files.length < (pr.changed_files ?? 0);
    const root = process.env.GITHUB_WORKSPACE || process.cwd();
    // Owner 2026-12-25: engine files the product does not use yet need no e2e and no integration shards.
    const idle = engineIdle(files, { root, truncated });
    if (idle) console.log('Only recognition engine files that the product does not use yet: e2e and the integration shards are skipped (owner, 2026-12-25).');
    run = jobsToRun(files, { truncated, engineIdle: idle });
    integration = apiIntegrationNeeded(files, { truncated, engineIdle: idle });
    // NFR-07@PoC, owner 2026-12-12: the e2e specs the changed interface files affect (lib/e2e-select.mjs; never narrower than the old rule).
    const sel = selectE2e(files, { truncated, root, engineIdle: idle });
    run.e2e = run.e2e || sel.run;
    if (!sel.all) specs = sel.specs.map((s) => `e2e/${s}`).join(' ');
    if (!run.e2e) specs = '';
    const needed = integration || run.e2e;
    if (needed && pr.draft === true) {
      try {
        deferred = heavyDeferred({ event: pr, live: (await gh.request('GET', `/{repo}/pulls/${pr.number}`)).data, needed });
      } catch (e) {
        console.log(`::warning::PR state unavailable (${safeName(errorClass(e))}); the heavy tests run now.`);
      }
    }
  } catch (e) {
    console.log(`::warning::Changed files unavailable (${safeName(errorClass(e))}); every job runs.`);
    run = jobsToRun([]);
    integration = true;
  }
  const lines = `${outputLines(run)}\napi_integration=${integration}\ne2e_specs=${specs}\ndeferred=${deferred}`;
  console.log(lines);
  summary(`Задачі CI за шляхами файлів: ${lines.replace(/\n/g, ', ')}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
}

/** Job `decide` of e2e-main.yml (owner 2026-12-10): is the e2e needed since the last successful run? Errors run it. */
async function e2eMain() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? '';
  const sha = process.env.GITHUB_SHA ?? 'HEAD';
  let result;
  try {
    const { green: lastGreen, tested } = await baselines(client(), { currentRunId: process.env.GITHUB_RUN_ID });
    let files;
    const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v); // a SHA only, never an option for git
    if (tested && isSha(tested) && isSha(lastGreen ?? tested) && eventName !== 'workflow_dispatch') { // a manual run is not filtered
      try {
        // Renames list both names (--no-renames), so a file moved out of app code still counts.
        files = execFileSync('git', ['diff', '--name-only', '--no-renames', `${tested}..${sha}`], { encoding: 'utf8', maxBuffer: 64 << 20 })
          .split('\n')
          .filter(Boolean);
      } catch {
        files = undefined; // the tested SHA is not in the history (a rewritten main): run
      }
    }
    result = decide({ eventName, lastGreen, tested, files });
  } catch (e) {
    console.log(`::warning::Last green run unavailable (${safeName(errorClass(e))}); the e2e runs.`);
    result = { run: true, base: '', reason: 'the decision failed; the e2e runs (fail closed)' };
  }
  const lines = `needed=${result.run}\nbase=${/^[0-9a-f]{40}$/.test(result.base) ? result.base : ''}\nreason=${safeName(result.reason)}`;
  console.log(lines);
  summary(`e2e on main: ${result.run ? 'runs' : 'skipped'} — ${safeName(result.reason)}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
}

async function daily() {
  let input;
  if (flag('--input')) {
    input = JSON.parse(fs.readFileSync(flag('--input'), 'utf8'));
  } else {
    const date = (v) => {
      const d = new Date(v);
      if (typeof v !== 'string' || Number.isNaN(d.getTime())) throw new Error(`Not an ISO 8601 date: ${v}`);
      return d;
    };
    const until = flag('--until') ? date(flag('--until')) : new Date();
    // A window cannot end in the future: its annotation would name time nobody checked (sec589).
    if (until.getTime() > Date.now() + 60_000) throw new Error('--until must not be in the future');
    let since;
    let note;
    let gap;
    if (flag('--since')) since = date(flag('--since'));
    else ({ since, note, gap } = await windowStart(client(), until));
    if (since >= until) throw new Error('--since must be before --until');
    try {
      input = await fetchDailyInput(client(), { since, until, note, gap });
    } catch (e) {
      // Fail closed: a check that could not run is an alert, not a quiet red run.
      const report = `**Вікно:** ${since.toISOString()} … ${until.toISOString()}\n\nПеревірку не вдалося виконати (${safeName(errorClass(e))}): ${safeName(String(e.message).slice(0, 500))}\n`;
      console.log(report);
      summary(report);
      if (flag('--issue')) await upsertAlertIssue(client(), report, { until: until.toISOString() });
      throw e;
    }
    // #503: the window this run read, as an annotation on its job; the next run's window starts where the
    // checked time ends (`windowStart`), also after a manual run or a paced read that stopped early.
    // `chain`: this window began where the checked time ended (no --since, no gap).
    console.log(windowAnnotation({ since: input.window.since, until: input.window.until, chain: !flag('--since') && !gap }));
    // NFR-07@PoC FR 1: the web app's browser release tables, judged against the end of the window (not in a
    // replayed `--input`, which carries its own).
    input.browserTables = readBrowserTables(ROOT);
    input.processChanges = readLog(ROOT, fs, path);
    // Owner 2026-12-25: whether a skip of e2e and the shards was right is judged on the tree each PR was merged into.
    recordEngineIdle(input.pulls, ROOT);
  }
  if (flag('--save-input')) fs.writeFileSync(flag('--save-input'), `${JSON.stringify(input, null, 2)}\n`);
  const result = evaluate(input);
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const report = render(result, { runUrl });
  console.log(report);
  summary(report);
  if (flag('--issue') && needsAlert(result)) {
    const url = await upsertAlertIssue(client(), report, input.window);
    console.log(`Alert issue: ${url}`);
  } else if (flag('--issue') && mayCloseAlert({ window: input.window, manualWindow: Boolean(flag('--since') || flag('--until') || flag('--input')) })) {
    // The window was checked and nothing needs the owner: the daily check closes its own open issue (PRC-02).
    const closed = await closeAlertIssue(client(), { check: DAILY_CHECK, note: `Наступний запуск зелений, у цьому вікні порушень немає (вікно до ${input.window.until}).${runUrl ? ` ${runUrl}` : ''}` });
    if (closed) console.log(`Closed the alert issue #${closed}: this run is green`);
  }
  if (flag('--outputs') && process.env.GITHUB_OUTPUT) {
    // The workflow fails in a later step, so that this step's success means «the window was checked».
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `alert=${needsAlert(result)}\n`);
  } else if (needsAlert(result)) {
    process.exitCode = 1;
  }
}

/**
 * main-check alert --check NAME [--title T] [--close-by-line]: a red scheduled run of check NAME (text from $ALERT_TEXT): one open
 * issue per check, opened or commented on (--close-by-line: only a «Що зроблено:» line closes it, АН-10); `main-check done
 * --check NAME` closes that issue when such a line is there. An error fails the step, so the red run is not lost silently.
 */
async function mainCheck() {
  const [action] = args;
  const check = flag('--check');
  if (!['alert', 'done'].includes(action) || !/^[a-z0-9-]+$/.test(check ?? '')) throw new Error('Usage: main-check alert|done --check <name> [--title <text>] [--close-by-line]');
  // АН-10/АН-12: the reaction term, the form of the line and who may write it come from the one thresholds file.
  const { reaction } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/progress-dashboard/thresholds.json'), 'utf8'));
  if (action === 'done') {
    const closed = await closeAlertOnDone(client(), { check, prefix: reaction.doneLinePrefix, allowed: reaction.doneBy });
    console.log(closed ? `Closed issue #${closed} by a «${reaction.doneLinePrefix}» line.` : 'No «done» line: the issue stays open (or there is none).');
    return;
  }
  const text = process.env.ALERT_TEXT;
  if (!text) throw new Error('ALERT_TEXT is empty: nothing to report');
  const url = await upsertAlertIssue(client(), text, { until: new Date().toISOString() }, {
    check,
    ...(flag('--title') ? { title: flag('--title') } : {}),
    ...(flag('--close-by-line') ? { doneLine: reaction.doneLinePrefix, reaction: { now: Date.now(), hours: reaction.reactionHours, prefix: reaction.doneLinePrefix } } : {}),
  });
  console.log(`Alert issue: ${url}`);
}

/** Local: the description check and the label decision before a push or a body PATCH (no network). */
async function local() {
  const titleFile = flag('--title-file');
  const title = typeof titleFile === 'string' ? fs.readFileSync(titleFile, 'utf8').trim() : flag('--title');
  const bodyFile = flag('--body-file');
  if (typeof title !== 'string' || typeof bodyFile !== 'string') {
    console.error('Usage: node tools/pr-rules/index.mjs local --title "<ID>: <what>" --body-file <file> [--base origin/main]');
    process.exitCode = 2;
    return;
  }
  const base = typeof flag('--base') === 'string' ? flag('--base') : 'origin/main';
  const root = typeof flag('--root') === 'string' ? path.resolve(flag('--root')) : ROOT;
  const body = fs.readFileSync(bodyFile, 'utf8');
  // The open PR's creation day (the pre-push hook): the rules that start on a date apply as in CI.
  const createdAt = typeof flag('--created-at') === 'string' ? flag('--created-at') : new Date().toISOString();
  const files = changedFilesLocal(root, base);
  const { sensitive, ownerDecision, approval } = await localClassification(root, base, files);
  console.log(`${files.length} files changed against ${safeName(base)}.`);
  const labels = [...labelsFor(sensitive), ...(ownerDecision.length ? [OWNER_DECISION_LABEL] : [])];
  console.log(`Labels CI will set: ${labels.length ? labels.join(', ') : 'none'}.`);
  for (const c of sensitive.categories) console.log(`  ${c}: ${safeName(sensitive.files[c].join(', '))}`);
  if (ownerDecision.length) {
    console.log(`Owner decision needed (rules or requirements): ${safeName(ownerDecision.join(', '))} — the body must record it.`);
  }
  if (approval.required) {
    console.log(`Acts on the cloud or production — the owner's approval is needed on the PR: ${safeName(approval.reasons.join('; '))}`);
  }
  const problems = checkDescription({ title, body, ids: requirementIds(path.join(root, 'docs/requirements')), sensitive, files, createdAt });
  const spFirst = { body, createdAt, documentsOnly: isShortDescription({ files, sensitive }) };
  if (spFirstApplies(spFirst)) problems.push(...spFirstProblems({ ...spFirst, commits: branchCommitsLocal(root, base) }));
  if (readContinuation(body).numbers.length) console.log('«PR-продовження» is not looked up locally (no network): CI checks that the named PRs exist.');
  // plan-release §4a: the working tree's release card; whether the row 3 PR is merged — through `gh api` when it works.
  const readTree = async (p) => (fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p), 'utf8') : null);
  const isMerged = async (n) => {
    try {
      return execFileSync('gh', ['api', `repos/{owner}/{repo}/pulls/${n}`, '--jq', '.merged_at != null'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
    } catch {
      return undefined;
    }
  };
  const qualityErrors = async (key) => releaseErrorCount(root, key);
  problems.push(...(await releaseGateProblems({ body, files, createdAt, readFile: readTree, isMerged, qualityErrors })));
  for (const w of spProblems(body).warnings) console.log(`WARNING ${safeName(w)}`);
  warnLightPrTests({ files, body, sensitive, root }, { print: (w) => console.log(`WARNING ${safeName(w)}`) });
  if (!problems.length) {
    console.log('PR title and description follow CICD-01 FR 2 (the CI job `traceability` will pass on them).');
    return;
  }
  for (const p of problems) console.log(`ERROR ${safeName(p)}`);
  process.exitCode = 1;
}

/** The step after `daily --outputs`: fail the run when the owner must look (the second notification). */
function alerted() {
  console.log('::error::The daily check found violations or items to check: see the alert issue labelled main-check.');
  process.exitCode = 1;
}

/** Git pre-commit hook (.githooks/pre-commit): Prettier and ESLint on the staged files. */
function preCommitHook() {
  process.exitCode = preCommit(process.cwd());
}

/** Git pre-push hook (.githooks/pre-push). */
function prePushHook() {
  process.exitCode = realPrePush({ root: process.cwd(), index: fileURLToPath(import.meta.url) });
}

const commands = { label, description, changes, 'e2e-main': e2eMain, daily, alerted, 'main-check': mainCheck, local, 'pre-commit': preCommitHook, 'pre-push': prePushHook };
if (!commands[command]) {
  console.error('Usage: node tools/pr-rules/index.mjs label|description|changes|e2e-main|daily|alerted|main-check|local|pre-commit|pre-push [flags]');
  process.exit(2);
}
await commands[command]();
