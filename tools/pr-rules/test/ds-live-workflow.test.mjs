// DS-24 (owner 2026-12-22): ds-live.yml runs PR code (pnpm install, vite build, Chromium), so its token stays
// read-only and it never sees a secret (ADR-0008 least privilege). Security review of PR #2258.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const code = (t) => t.replace(/^\s*#.*$/gm, '').replace(/\s#\s.*$/gm, '');
const wf = () => code(fs.readFileSync(path.join(ROOT, '.github/workflows/ds-live.yml'), 'utf8'));

test('DS-24 / ADR-0008: ds-live.yml has no workflow-level token and the job only `contents: read`', () => {
  const text = wf();
  assert.match(text, /^permissions: \{\}$/m);
  const perms = [...text.matchAll(/^( +)permissions:\n((?:\1 {2}.*\n)*)/gm)].map((m) => m[2].trim());
  assert.deepEqual(perms, ['contents: read']);
  assert.doesNotMatch(text, /write-all|read-all|: write\b/);
});

test('DS-24 / ADR-0008: ds-live.yml reads no secret and runs only on pull_request and workflow_dispatch', () => {
  const text = wf();
  assert.doesNotMatch(text, /secrets\.|GITHUB_TOKEN|github\.token/);
  const on = /^on:\n((?: {2,}.*\n|\s*\n)*)/m.exec(text)?.[1] ?? '';
  assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['pull_request', 'workflow_dispatch']);
});

test('DS-24: the ds-live job has a timeout', () => {
  assert.match(wf(), /^ {4}timeout-minutes: \d+$/m);
});
