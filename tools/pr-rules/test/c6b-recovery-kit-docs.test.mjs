// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C6b (NFR-16@cloud FR 4): the recovery kit template. It lives here, not in tools/infra-check, because the infra job
// reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const KIT = path.join(ROOT, 'docs/ops/recovery-kit.md');

test('NFR-16@cloud FR 4: the recovery kit template lists the private key, the secrets store address, its password and the read keys, with no real value, and points to OW7', () => {
  const kit = fs.readFileSync(KIT, 'utf8');
  for (const item of ['Приватний ключ пакета секретів', 'Адреса сховища секретів', 'Пароль сховища секретів', 'Ключі доступу на читання']) assert.ok(kit.includes(item), item);
  assert.match(kit, /OW7/);
  assert.match(kit, /менеджер паролів/i);
  assert.match(kit, /паперов/i);
  assert.doesNotMatch(kit, /AGE-SECRET-KEY-1\S{10,}|age1[0-9a-z]{50,}|ocid1\./, 'a template, not a kit');
  assert.match(kit, /<[^>]+>/, 'placeholders in angle brackets');
});
