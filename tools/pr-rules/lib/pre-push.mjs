// Pre-push check (PRC-02; #2766 item 2, owner 2027-01-02), run by `.githooks/pre-push`:
// - the open PR's title and description are checked as CI will check them; errors stop the push;
// - warnings only: a CI run of the branch is still going; a push into a Ready PR carries no written reason.
// Anything that cannot be read (no `gh`, no network) lets the push go: CI stays the gate.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ZERO = /^0+$/;
const REASON = /^(?:Push-Reason|Причина пушу):[ \t]*\S/m;

/** The hook's stdin (`<local ref> <local sha> <remote ref> <remote sha>`) → the branches that get new commits. */
export function pushedBranches(stdin) {
  const out = [];
  for (const l of stdin.split('\n')) {
    const [, local, remoteRef, remote] = l.trim().split(/\s+/);
    if (!remoteRef?.startsWith('refs/heads/') || ZERO.test(local)) continue;
    const branch = remoteRef.slice('refs/heads/'.length);
    if (branch !== 'main') out.push({ branch, local, remote });
  }
  return out;
}

/** 0 = push, 1 = stop. Every source is injected (see `realPrePush`). */
export function prePush({ stdin, env, out, head, pushed, openPr, runningRuns, checkForm }) {
  if (env.GITHUB_ACTIONS === 'true' || env.CI === 'true') return 0;
  let code = 0;
  for (const push of pushedBranches(stdin)) {
    try {
      const pr = openPr(push.branch);
      if (!pr) continue;
      const running = runningRuns(push.branch);
      if (running > 0) out(`WARNING ${running} CI run${running === 1 ? '' : 's'} of ${push.branch} still going; this push does not wait for ${running === 1 ? 'it' : 'them'}.`);
      if (!pr.draft) {
        const messages = pushed(push);
        if (messages.length && !messages.some((m) => REASON.test(m))) {
          out(`WARNING PR #${pr.number} is Ready and this push gives no reason: it starts every check again. Write «Push-Reason: <why>» in a commit, or turn the PR back to draft first.`);
        }
      }
      if (head() !== push.local) {
        out(`PR #${pr.number}: ${push.branch} is not checked out here, its description was not checked.`);
        continue;
      }
      const { errors, failed } = checkForm(pr);
      if (failed) out(`PR #${pr.number}: description not checked: ${failed}`);
      if (errors.length) {
        for (const e of errors) out(e);
        out(`PR #${pr.number}: CI would reject this title or description. Fix them on GitHub, then push again (in an emergency: git push --no-verify, and say why in the PR).`);
        code = 1;
      }
    } catch (e) {
      out(`${push.branch}: not checked: ${String(e.message).split('\n')[0].slice(0, 200)}`);
    }
  }
  return code;
}

/** The hook with `git`, `gh` and the `local` check of index.mjs. */
export function realPrePush({ root, index, env = process.env, out = (l) => console.error(l) }) {
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const api = (p, jq) => run('gh', ['api', p, '--jq', jq]);
  const enc = encodeURIComponent;
  return prePush({
    stdin: fs.readFileSync(0, 'utf8'),
    env,
    out,
    head: () => run('git', ['rev-parse', 'HEAD']).trim(),
    // The commits this push adds, without merges and without what main already has.
    pushed: ({ local, remote }) =>
      run('git', ['log', '--no-merges', '-z', '--format=%B', local, '--not', ...(ZERO.test(remote) ? [] : [remote]), 'origin/main'])
        .split('\0')
        .filter((m) => m.trim()),
    openPr: (branch) => {
      const owner = api('repos/{owner}/{repo}', '.owner.login').trim();
      const line = api(`repos/{owner}/{repo}/pulls?state=open&head=${enc(`${owner}:${branch}`)}`, '.[0] // empty | {number, draft, title, body, created_at, base: .base.ref}').trim();
      return line ? JSON.parse(line) : null;
    },
    runningRuns: (branch) =>
      Number(api(`repos/{owner}/{repo}/actions/runs?event=pull_request&per_page=20&branch=${enc(branch)}`, '[.workflow_runs[] | select(.status != "completed")] | length')),
    checkForm: (pr) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-'));
      try {
        const title = path.join(dir, 'title');
        const body = path.join(dir, 'body');
        fs.writeFileSync(title, pr.title ?? '');
        fs.writeFileSync(body, pr.body ?? '');
        const r = spawnSync(process.execPath, [index, 'local', '--title-file', title, '--body-file', body, '--created-at', pr.created_at, '--base', `origin/${pr.base}`], { cwd: root, encoding: 'utf8', timeout: 60_000 });
        const errors = String(r.stdout).split('\n').filter((l) => l.startsWith('ERROR '));
        const failed = r.status === 0 || errors.length ? undefined : String(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0];
        return { errors, failed };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  });
}
