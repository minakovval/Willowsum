// «e2e on main» (owner decision 2026-12-10, option «г»; .github/workflows/e2e-main.yml): the 75 specs run at most once
// an hour, and only when app code changed since the last successful run. `decide` is the pure decision;
// `lastGreenSha` finds the baseline (GitHub REST, read-only: `actions: read`). Which paths count: ci-paths.mjs.
import { e2eMainNeeded } from './ci-paths.mjs';

const WORKFLOW = 'e2e-main.yml';
/** How many recent successful runs to look through for one whose `e2e` job really ran (the rest skipped it). */
const MAX_RUNS = 30;

/**
 * Head SHA of the newest run on main whose `e2e` job succeeded. A run that succeeded only because `decide` skipped
 * the `e2e` job is no baseline: it tested nothing.
 * @param {{ get: (path: string) => Promise<any> }} gh
 * @param {{ currentRunId?: string }} opts
 * @returns {Promise<string | undefined>}
 */
export async function lastGreenSha(gh, { currentRunId } = {}) {
  const { workflow_runs: runs = [] } = await gh.get(`/{repo}/actions/workflows/${WORKFLOW}/runs?branch=main&status=success&per_page=${MAX_RUNS}`);
  for (const run of runs) {
    if (String(run.id) === String(currentRunId)) continue;
    const { jobs = [] } = await gh.get(`/{repo}/actions/runs/${run.id}/jobs?per_page=100`);
    if (jobs.some((j) => j.name === 'e2e' && j.conclusion === 'success')) return run.head_sha;
  }
  return undefined;
}

/**
 * @param {{ eventName: string, lastGreen?: string, files?: string[] }} input files: paths changed since `lastGreen`
 *   (undefined when the diff could not be computed)
 * @returns {{ run: boolean, base: string, reason: string }} base: the last green SHA, '' when there is none
 */
export function decide({ eventName, lastGreen, files }) {
  const base = lastGreen ?? '';
  if (eventName === 'workflow_dispatch') return { run: true, base, reason: 'started by hand' };
  if (!lastGreen) return { run: true, base, reason: 'no previous successful e2e run' };
  if (!files) return { run: true, base, reason: 'the changes since the last successful run cannot be listed (fail closed)' };
  if (!files.length) return { run: false, base, reason: 'nothing changed since the last successful run' };
  if (e2eMainNeeded(files)) return { run: true, base, reason: 'app code changed since the last successful run' };
  return { run: false, base, reason: 'only documents, infrastructure or repository tools changed since the last successful run' };
}
