// Створено: 2026-12-10 · Оновлено: 2026-12-10
// C2b (CICD-07 FR1, CICD-12), security review #1418: the owner docs and the CI policy text. They live here, not in
// tools/infra-check, because the infra job is skipped on a docs-only change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('C2b: the CI policy cannot manage the owner state bucket; the owner bucket and user are documented', () => {
  const t04 = read('docs/ops/browser-tasks/04-oci-wif-setup.md');
  assert.match(t04, /group 'Default'\/'willowsum-ci' to manage buckets[^\n]*target\.bucket\.name != 'willowsum-tofu-state-owner'/);
  const t06 = read('docs/ops/browser-tasks/06-oci-owner-state-bucket.md');
  assert.match(t06, /willowsum-state-owner/);
  assert.match(t06, /target\.bucket\.name = 'willowsum-tofu-state-owner'/);
  assert.match(t06, /Не додавай цей ключ чи користувача в GitHub/);
  assert.match(read('docs/ops/integrations.md'), /browser-tasks\/06-oci-owner-state-bucket\.md/);
});

test('C2b: the owner guide reads keys and the passphrase silently and links the browser task', () => {
  const guide = read('docs/ops/owner-infra-apply.md');
  assert.match(guide, /read -rs AWS_ACCESS_KEY_ID/);
  assert.match(guide, /read -rs AWS_SECRET_ACCESS_KEY/);
  assert.match(guide, /read -rs TF_VAR_state_passphrase/);
  assert.doesNotMatch(guide, /export AWS_[A-Z_]+=/, 'no secret typed on the command line');
  assert.match(guide, /browser-tasks\/06-oci-owner-state-bucket\.md/);
  assert.doesNotMatch(guide, /CI не може (його )?відкрити/, 'no claim that CI reaches the shared bucket');
});
