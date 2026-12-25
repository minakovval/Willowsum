// Створено: 2026-12-19
// CICD-05 FR1, NFR-11 FR1, CICD-12 (release cloud C5b): pure rules of the release build. No git, no network, no
// environment: index.mjs feeds them. A build is allowed only for a commit of `main` whose pull request passed the
// required CI jobs; the image tag is the first 7 characters of the commit hash (the same 7 characters the owner types
// to confirm a release, CICD-05 FR1, and the only argument the server-side deploy script accepts, ADR-0016).

import { HEAVY_DEFERRED_JOB, heavyStillDeferred } from '../pr-rules/lib/ci-paths.mjs';

export const FULL_SHA = /^[0-9a-f]{40}$/;
export const TAG = /^[0-9a-f]{7}$/;
/** The jobs every PR must pass (AGENTS.md step 6). A job its path filter skipped counts as passed. */
export const REQUIRED_JOBS = ['requirements', 'changes', 'web', 'traceability', 'secrets', 'security', 'local-env', 'api', 'infra', 'e2e'];
// A registry host (`<region>.ocir.io`) and a repository path: no scheme, no credentials, no port, no `..`.
const HOST = /^[a-z0-9]([a-z0-9.-]{0,60}[a-z0-9])?$/;
const PATH = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;

/** The image tag of a full commit hash: its first 7 characters. */
export function tagOf(sha) {
  if (typeof sha !== 'string' || !FULL_SHA.test(sha)) throw new Error('the commit is not a full lower-case hex hash');
  return sha.slice(0, 7);
}

/** `<host>/<path>/<name>:<tag>`; every part is checked, so a bad variable fails the build instead of reaching a command. */
export function imageRef({ host, path, name, tag }) {
  if (!HOST.test(host ?? '') || host.includes('..')) throw new Error('the registry host is malformed');
  if (!PATH.test(path ?? '') || path.includes('..')) throw new Error('the registry path is malformed');
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(name ?? '')) throw new Error('the image name is malformed');
  if (!TAG.test(tag ?? '')) throw new Error('the tag must be 7 lower-case hex characters');
  return `${host}/${path}/${name}:${tag}`;
}

/**
 * Is the build allowed from this ref? Only the `main` branch: a release image is built from `main` and nowhere else
 * (CICD-05 FR1). `ancestor` is whether the commit is reachable from origin/main (git merge-base --is-ancestor).
 */
export function checkFromMain({ ref, ancestor }) {
  if (ref !== 'refs/heads/main') return { ok: false, reason: `the workflow ran on ${String(ref).slice(0, 60)}, not on refs/heads/main` };
  if (ancestor !== true) return { ok: false, reason: 'the commit is not on origin/main' };
  return { ok: true };
}

/**
 * The verdict on the check runs of the merged PR's head: every required job has a run, and its last conclusion is
 * `success` or `skipped`. `runs` is the `check_runs` array of the GitHub API (name, conclusion, app.slug); only runs
 * of GitHub Actions count, so a check run of the same name from another app proves nothing.
 */
export function checkGreen(runs, required = REQUIRED_JOBS, app = 'github-actions') {
  const problems = [];
  for (const job of required) {
    const mine = (runs ?? []).filter((r) => (r.app?.slug ?? app) === app && (r.name === job || r.name.startsWith(`${job} `)));
    if (mine.length === 0) {
      problems.push(`${job}: no run`);
      continue;
    }
    for (const r of mine) if (!['success', 'skipped'].includes(r.conclusion)) problems.push(`${r.name}: ${r.conclusion ?? 'not finished'}`);
  }
  // Heavy tests put off on the draft (owner 2026-12-21) and never run on this head: its green `api` proves nothing.
  if (heavyStillDeferred((runs ?? []).filter((r) => (r.app?.slug ?? app) === app))) problems.push(`${HEAVY_DEFERRED_JOB}: api integration and e2e have not run`);
  return { ok: problems.length === 0, problems };
}

/** The production web build needs the public CAPTCHA site key (ACC-01 FR 12, ADR-0009); vite.config.ts checks it again. */
export function checkCaptchaKey(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('VITE_CAPTCHA_SITE_KEY is empty: set the repository variable of that name');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) throw new Error('VITE_CAPTCHA_SITE_KEY is malformed');
  return value;
}

/**
 * Release cloud C5: the web app that goes into the image is the build of this very commit. `version` is the text of its
 * version.json (apps/web/vite.config.ts), `files` the relative paths of the build with `true` for a plain file.
 */
export function checkWebSite({ files, version, sha }) {
  const names = new Map(files);
  if (names.get('index.html') !== true) return { ok: false, reason: 'the web build has no index.html' };
  if (files.some(([, plain]) => !plain)) return { ok: false, reason: 'the web build holds a link or a special file' };
  if (files.some(([name]) => name.endsWith('.map'))) return { ok: false, reason: 'the web build holds a source map' };
  let commit;
  try {
    commit = JSON.parse(version).commit;
  } catch {
    return { ok: false, reason: 'the web build has no readable version.json' };
  }
  if (!FULL_SHA.test(sha ?? '') || commit !== sha) return { ok: false, reason: 'the web build is not of this commit' };
  return { ok: true };
}

/**
 * The pull request whose merge produced `sha` (`repos/{repo}/commits/{sha}/pulls`): merged, with `merge_commit_sha`
 * equal to the built commit and a full head hash. Null otherwise: an open PR or one merged as another commit proves
 * nothing about this commit's CI.
 */
export function mergedPrOf(prs, sha) {
  return (prs ?? []).find((p) => Boolean(p?.merged_at) && p.merge_commit_sha === sha && FULL_SHA.test(p.head?.sha ?? '')) ?? null;
}

// Release approval (CICD-05 FR1, FR6 «хто схвалив»; CICD-08 FR3, FR4; release cloud C5c part 2). The owner's own manual
// start of the delivery workflow is the approval (owner decision 2026-12-19 «Лише при запуску», AGENTS.md step 7):
// the run must be a `workflow_dispatch` started by the repository owner, and the owner types the first 7 characters
// of the commit hash to confirm which release goes out.
export const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The run is a manual start by the repository owner: both the actor and the one who triggered this attempt. */
export function checkInitiator({ event, actor, triggeringActor, owner }) {
  if (event !== 'workflow_dispatch') return { ok: false, reason: `the run was started by ${String(event).slice(0, 40)}, not by hand (workflow_dispatch)` };
  if (typeof owner !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(owner)) return { ok: false, reason: 'the repository owner is unknown' };
  for (const [what, login] of [['started', actor], ['re-run', triggeringActor]]) {
    if (login !== owner) return { ok: false, reason: `the run was ${what} by ${String(login).slice(0, 39)}, not by the owner` };
  }
  return { ok: true };
}

/** The 7 characters the owner typed are the first 7 characters of the commit being released. */
export function checkConfirm({ typed, sha }) {
  if (typeof typed !== 'string' || !TAG.test(typed)) return { ok: false, reason: 'the confirmation must be 7 lower-case hex characters' };
  if (typed !== tagOf(sha)) return { ok: false, reason: 'the confirmation differs from the first 7 characters of the commit on main' };
  return { ok: true };
}

/** The image digest the owner copied from the push job's summary: one sha256 digest, nothing else. */
export function checkDigest(digest) {
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return { ok: false, reason: 'the digest must be sha256: and 64 lower-case hex characters' };
  return { ok: true };
}

/**
 * CICD-05@cloud FR 5, CICD-08@cloud FR 3 (C5e part 2): the target of a manual rollback. The owner types the 7
 * characters of the release to go back to; `resolved` is the full commit git found for them, `onMain` whether it is on
 * origin/main. No digest: the server takes it from its own record of the release before the live one.
 */
export function checkRollbackTarget({ typed, resolved, onMain, digest }) {
  if (typeof typed !== 'string' || !TAG.test(typed)) return { ok: false, reason: 'the rollback target must be 7 lower-case hex characters' };
  if (typeof resolved !== 'string' || !FULL_SHA.test(resolved) || !resolved.startsWith(typed)) return { ok: false, reason: `no single commit ${typed}` };
  if (onMain !== true) return { ok: false, reason: `the commit ${typed} is not on origin/main` };
  if (digest !== '' && digest !== undefined) return { ok: false, reason: 'a rollback takes no digest: the server uses its own record' };
  return { ok: true };
}

export const ACTIONS = ['release', 'rollback'];

/**
 * The approval record of a release or a rollback: who approved (the owner who started the run), when, which action,
 * commit, tag and image digest (none for a rollback), and the run that holds it. Plain values only, checked before;
 * the lines go to the run summary and a JSON file.
 */
export function approvalRecord({ owner, sha, digest, runUrl, at, action = 'release' }) {
  if (!ACTIONS.includes(action)) throw new Error('the action is neither release nor rollback');
  const tag = tagOf(sha);
  if (action === 'release' && !DIGEST.test(digest ?? '')) throw new Error('the digest is malformed');
  if (action === 'rollback' && digest != null) throw new Error('a rollback takes no digest');
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(\/attempts\/\d+)?$/.test(runUrl ?? '')) throw new Error('the run URL is malformed');
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Error('the time is not a date');
  const record = { action, approvedBy: owner, how: 'workflow_dispatch', at: at.toISOString(), commit: sha, tag, digest: digest ?? null, run: runUrl };
  const lines = [
    action === 'rollback' ? '## Схвалення відкату' : '## Схвалення випуску',
    '',
    // CICD-05 «Права доступу»: the record names the account that started the run; that the start is the owner's
    // approval is the rule of 2026-12-19 (agents never start this workflow), not something the check can tell apart.
    `- Хто схвалив: запуск \`workflow_dispatch\` від облікового запису \`${owner}\` (ініціатор; за правилом 2026-12-19 «Лише при запуску» ручний запуск власника і є схваленням, агенти цей процес не запускають)`,
    `- Час (UTC): ${record.at}`,
    action === 'rollback'
      ? `- Відкат на коміт \`${sha}\` (тег \`${tag}\`, введено перші 7 символів; сервер приймає лише випуск перед поточним)`
      : `- Коміт: \`${sha}\` (тег \`${tag}\`, підтверджено введенням перших 7 символів)`,
    action === 'rollback' ? '- Образ: з запису сервера (`/opt/willowsum/app/previous`), не з запуску' : `- Образ: \`${digest}\``,
    `- Запуск: ${runUrl}`,
  ];
  return { record, markdown: `${lines.join('\n')}\n` };
}
