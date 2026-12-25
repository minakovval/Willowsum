// The daily check of main: `engineIdle` for a merged PR, on the tree of its merge commit (not today's main, where the
// product may have connected the file since). Needs the history (fetch-depth: 0 in daily-main-check.yml).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engineIdle, engineOnly } from './engine-idle.mjs';

/** The answer at commit `sha` of the repository at `repo`; anything that cannot be read is `false`. */
export function engineIdleAt(files, sha, repo, { truncated = false } = {}) {
  if (truncated || !engineOnly(files) || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return false;
  let tmp;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-idle-'));
    const tar = path.join(tmp, 'tree.tar');
    const root = path.join(tmp, 'tree');
    fs.mkdirSync(root);
    execFileSync('git', ['-C', repo, 'archive', `--output=${tar}`, sha, '--', 'apps', 'packages', 'tools'], { stdio: 'pipe' });
    execFileSync('tar', ['-xf', tar, '-C', root], { stdio: 'pipe' });
    return engineIdle(files, { root });
  } catch {
    return false; // fail closed: the skipped tests then show as a violation
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Sets `engineIdle` on each merged PR of the input whose paths allow the question. */
export function recordEngineIdle(pulls, repo) {
  for (const pr of pulls ?? []) {
    if (engineOnly(pr.files)) pr.engineIdle = engineIdleAt(pr.files, pr.merge_commit_sha, repo, { truncated: pr.filesTruncated });
  }
}
