import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOG_FILE, processChangeProblems } from '../lib/process-changes.mjs';
import { checkDescription } from '../lib/description.mjs';

const agents = { filename: 'AGENTS.md', status: 'modified', patch: '@@ -1 +1 @@\n+x' };
const log = (patch) => ({ filename: LOG_FILE, status: 'modified', patch });

test('АН-11 sec: a log change without a readable patch fails closed', () => {
  for (const patch of [undefined, '', `diff --git a/${LOG_FILE} b/${LOG_FILE}\nBinary files a/${LOG_FILE} and b/${LOG_FILE} differ\n`]) {
    assert.match(processChangeProblems([agents, log(patch)]).join(), /cannot be read/, String(patch));
  }
});

test('АН-11 sec: a truncated list that does not show the log fails closed', () => {
  const p = checkDescription({ title: 'PRC-02: x', body: '', ids: new Set(['PRC-02']), files: [agents], filesTruncated: true });
  assert.ok(p.some((m) => /change-log\.jsonl.*cannot be checked/.test(m)), p.join('\n'));
  assert.deepEqual(processChangeProblems([agents]), []);
});
