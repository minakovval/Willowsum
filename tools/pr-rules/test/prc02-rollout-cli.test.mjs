// Створено: 2026-12-12
// PRC-02, confirmation of #1672: the CLI reads the committer date, so a commit before ROLLOUT_CUTOFF is skipped end to end.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ANTHROPIC_NOREPLY_DOMAIN, serviceEmail } from '../lib/commit-trailers.mjs';
const AGENT_EMAIL = serviceEmail(ANTHROPIC_NOREPLY_DOMAIN);
const CLI = new URL('../commit-trailers.mjs', import.meta.url).pathname;
const BAD = `old\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\nClaude-Session: https://claude.ai/code/session_abc\n`;

test('the CLI skips a bad commit committed before the cutoff and fails the same commit after it', () => {
  for (const [date, status] of [['2026-01-01T00:00:00Z', 0], ['2027-01-01T00:00:00Z', 1]]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'trailers-cut-'));
    try {
      const env = { ...process.env, GIT_AUTHOR_NAME: 'Claude', GIT_AUTHOR_EMAIL: AGENT_EMAIL, GIT_COMMITTER_NAME: 'Claude', GIT_COMMITTER_EMAIL: AGENT_EMAIL, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', env });
      git('init', '-q', '-b', 'main');
      writeFileSync(path.join(dir, 'a'), '1'); git('add', '.'); git('commit', '-qm', 'base');
      git('checkout', '-q', '-b', 'pr');
      writeFileSync(path.join(dir, 'b'), '2'); writeFileSync(path.join(dir, '.msg'), BAD); git('add', 'b'); git('commit', '-q', '-F', '.msg');
      const res = spawnSync('node', [CLI, 'main', 'pr'], { cwd: dir, encoding: 'utf8' });
      assert.equal(res.status, status, `${date}: ${res.stdout}${res.stderr}`);
      if (status === 0) assert.match(res.stdout, /skip-before-rollout/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
