// The new page (index.html) and levels-view.mjs import modules by relative path: each one must be copied to the site by the publish step,
// or the module graph fails to load and every level of the page is blank.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..'), ROOT = join(DIR, '..', '..');
const wf = readFileSync(join(ROOT, '.github', 'workflows', 'progress-dashboard.yml'), 'utf8');
const imports = (f) => [...readFileSync(join(DIR, f), 'utf8').matchAll(/from '\.\/([\w.-]+\.mjs)'/gu)].map((m) => m[1]);

describe('Д-51: the published page loads', () => {
  it('every module imported by levels.html and levels-view.mjs is copied to the site', () => {
    const need = new Set([...imports('levels.html'), ...imports('levels-view.mjs')]);
    for (const m of need) assert.ok(wf.includes(`cp tools/progress-dashboard/${m} "$RUNNER_TEMP/site/${m}"`), `${m} is not published`);
  });
});
