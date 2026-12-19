// Створено: 2026-12-19
// CICD-05 FR1, NFR-11 FR1, CICD-12 (release cloud C5b): pure rules of the release build. No git, no network, no
// environment: index.mjs feeds them. A build is allowed only for a commit of `main` whose pull request passed the
// required CI jobs; the image tag is the first 7 characters of the commit hash (the same 7 characters the owner types
// to confirm a release, CICD-05 FR1, and the only argument the server-side deploy script accepts, ADR-0016).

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
  return { ok: problems.length === 0, problems };
}

/** The production web build needs the public CAPTCHA site key (ACC-01 FR 12, ADR-0009); vite.config.ts checks it again. */
export function checkCaptchaKey(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('VITE_CAPTCHA_SITE_KEY is empty: set the repository variable of that name');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) throw new Error('VITE_CAPTCHA_SITE_KEY is malformed');
  return value;
}

/**
 * The pull request whose merge produced `sha` (`repos/{repo}/commits/{sha}/pulls`): merged, with `merge_commit_sha`
 * equal to the built commit and a full head hash. Null otherwise: an open PR or one merged as another commit proves
 * nothing about this commit's CI.
 */
export function mergedPrOf(prs, sha) {
  return (prs ?? []).find((p) => Boolean(p?.merged_at) && p.merge_commit_sha === sha && FULL_SHA.test(p.head?.sha ?? '')) ?? null;
}
