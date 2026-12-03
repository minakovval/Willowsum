// Створено: 2026-12-03
// The wave tag workflow (owner decision 2026-12-03): runs on `poc-*` tags only, the write token only in the job that
// runs no repository code, no secret beyond the job token, tag name through env.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const wf = fs.readFileSync(new URL('../../../.github/workflows/poc-tag-notes.yml', import.meta.url), 'utf8');
const job = (key) => new RegExp(`^ {2}${key}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';

test('wave tag workflow: triggered by a pushed poc-* tag only', () => {
  assert.match(wf, /^on:\n {2}push:\n {4}tags: \["poc-\*"\]\n\n/m);
  assert.doesNotMatch(wf, /pull_request|workflow_run|branches:/);
});

test('wave tag workflow: least privilege — read in `notes`, contents: write only in `publish`, which runs no repo code', () => {
  assert.match(wf, /^permissions: \{\}$/m);
  assert.match(job('notes'), /^ {4}permissions:\n {6}contents: read\b.*\n {4}steps:/m);
  assert.match(job('publish'), /^ {4}permissions:\n {6}contents: write\b.*\n {4}steps:/m);
  assert.doesNotMatch(job('publish'), /actions\/checkout|node /);
  assert.doesNotMatch(wf, /secrets\.|id-token|environment:/);
  assert.match(wf, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('wave tag workflow: the tag name reaches scripts only through env, and is checked before publishing', () => {
  for (const m of wf.matchAll(/^ {8}run: \|\n((?: {10}.*\n)*)/gm)) assert.doesNotMatch(m[1], /\$\{\{/);
  assert.match(job('publish'), /grep -Eq '\^poc-\[0-9\]\{1,3\}\\\.\[0-9\]\{1,3\}\$'/);
  assert.match(job('notes'), /persist-credentials: false/);
});
