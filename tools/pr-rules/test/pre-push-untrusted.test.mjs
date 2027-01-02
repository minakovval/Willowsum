// PRC-02: the PR title and description are untrusted text; the hook passes them as file content only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('pre-push: a hostile title and description run nothing and reach the terminal without control characters', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-test-'));
  // CI checks out one commit without origin/main: the fake PR's base is a ref of this test's own, on HEAD.
  const base = `pre-push-test-${process.pid}`;
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  try {
    git('update-ref', `refs/remotes/origin/${base}`, 'HEAD');
    const canary = path.join(dir, 'canary');
    const evil = `$(touch ${canary}) \`touch ${canary}\`; touch ${canary}`;
    const pr = { number: 1, draft: true, created_at: new Date().toISOString(), base, title: `${evil}\x1b]0;x\x07`, body: `${evil}\nSP: \x1b[31m` };
    const gh = [
      '#!/usr/bin/env node',
      'const p = process.argv[3];',
      "if (p === 'repos/{owner}/{repo}') console.log('o');",
      `else if (p.includes('/pulls?')) console.log(${JSON.stringify(JSON.stringify(pr))});`,
      "else if (p.includes('/actions/')) console.log('0');",
      'else process.exit(1);',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'gh'), gh, { mode: 0o755 });
    const head = git('rev-parse', 'HEAD');
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    delete env.CI;
    delete env.GITHUB_ACTIONS;
    const r = spawnSync(process.execPath, ['tools/pr-rules/index.mjs', 'pre-push'], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
      input: `refs/heads/claude/x ${head} refs/heads/claude/x ${head}\n`,
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /ERROR /);
    assert.doesNotMatch(r.stderr, /[\x1b\x07]/);
    assert.equal(fs.existsSync(canary), false);
  } finally {
    git('update-ref', '-d', `refs/remotes/origin/${base}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
