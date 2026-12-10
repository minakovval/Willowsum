// «e2e on main» (owner decision 2026-12-10, option «г»; .github/workflows/e2e-main.yml): the 75 specs run at most once
// an hour, and only when app code changed since the last successful run. `decide` is the pure decision;
// `lastGreenSha` finds the baseline (GitHub REST, read-only: `actions: read`). Which paths count: ci-paths.mjs.
import { e2eMainNeeded } from './ci-paths.mjs';

const WORKFLOW = 'e2e-main.yml';
/** How many recent successful runs to look through for one whose `e2e` job really ran (the rest skipped it). */
const MAX_RUNS = 30;
const RAN = new Set(['success', 'failure', 'timed_out']);

/**
 * Two baselines from the completed runs on main, newest first, the current run excluded. A run counts only when its
 * `e2e` job really ran to a verdict (success, failure, timed_out): a run that skipped `e2e` or was cancelled tested nothing.
 * - `green`: head SHA of the newest run whose `e2e` job succeeded: the start of the alert range.
 * - `tested`: head SHA of the newest run whose `e2e` job ran, whatever the verdict: what a skip is measured against,
 *   so an unchanged red `main` is not tested again every hour.
 * @param {{ get: (path: string) => Promise<any> }} gh
 * @param {{ currentRunId?: string }} opts
 * @returns {Promise<{ green?: string, tested?: string }>}
 */
export async function baselines(gh, { currentRunId } = {}) {
  const { workflow_runs: runs = [] } = await gh.get(`/{repo}/actions/workflows/${WORKFLOW}/runs?branch=main&status=completed&per_page=${MAX_RUNS}`);
  let tested;
  for (const run of runs) {
    if (String(run.id) === String(currentRunId)) continue;
    const { jobs = [] } = await gh.get(`/{repo}/actions/runs/${run.id}/jobs?per_page=100`);
    const e2e = jobs.find((j) => j.name === 'e2e' && RAN.has(j.conclusion));
    if (!e2e) continue;
    tested ??= run.head_sha;
    if (e2e.conclusion === 'success') return { green: run.head_sha, tested };
  }
  return { tested };
}

/**
 * @param {{ eventName: string, lastGreen?: string, tested?: string, files?: string[] }} input lastGreen: the last
 *   successful run's SHA (the alert range starts there); tested: the SHA of the last run whose e2e ran, any verdict;
 *   files: paths changed since `tested` (undefined when the diff could not be computed)
 * @returns {{ run: boolean, base: string, reason: string }} base: the last green SHA, '' when there is none
 */
export function decide({ eventName, lastGreen, tested, files }) {
  const base = lastGreen ?? '';
  if (eventName === 'workflow_dispatch') return { run: true, base, reason: 'started by hand' };
  if (!tested) return { run: true, base, reason: 'no previous e2e run' };
  if (!files) return { run: true, base, reason: 'the changes since the last e2e run cannot be listed (fail closed)' };
  if (!files.length) return { run: false, base, reason: 'nothing changed since the last e2e run' };
  if (e2eMainNeeded(files)) return { run: true, base, reason: 'app code changed since the last e2e run' };
  return { run: false, base, reason: 'only documents, infrastructure or repository tools changed since the last e2e run' };
}
