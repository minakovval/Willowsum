// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C9a (ACC-01, NFR-01): the integrations row of Cloudflare Access. It lives here, not in tools/infra-check, because the
// infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const row = fs.readFileSync(path.join(ROOT, 'docs/ops/integrations.md'), 'utf8').split('\n').find((l) => l.startsWith('| Cloudflare Access'));

test('ACC-01 C9a: the integrations row links the owner task and names OW9 and NFR-17 as conditions for turning Access on', () => {
  assert.ok(row, 'the Cloudflare Access row exists');
  assert.match(row, /browser-tasks\/15-cloudflare-access\.md/);
  assert.match(row, /access_enabled = false/);
  assert.match(row, /OW9 і відповідь власника щодо NFR-17/);
  assert.match(row, /Адреси пошти родини/, 'the data column names the addresses Cloudflare would receive');
});
