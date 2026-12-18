// Створено: 2026-12-18
// ПРЛ-17 + AGENTS.md «Tag»: a tag that ci-tags.yml creates with the job token still gets tag-notes.yml (the GitHub
// Release of `release-<ключ>`, the notes of `wave-N`), through workflow_dispatch on the tag ref.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (f) => fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');

test('ПРЛ-17 AC3: a release-<ключ> tag created by CI still gets its GitHub Release (tag-notes.yml dispatched on the tag)', () => {
  const ci = read('ci-tags.yml');
  const notes = read('tag-notes.yml');
  assert.match(ci, /actions: write/);
  assert.match(ci, /actions\/workflows\/tag-notes\.yml\/dispatches" -f ref="refs\/tags\/\$tag"/);
  assert.match(notes, /^\s{2}workflow_dispatch:/m);
  assert.match(notes, /if: github\.ref_type == 'tag'/);
});
