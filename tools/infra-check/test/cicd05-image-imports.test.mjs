// CICD-05@cloud FR 2: the image holds everything the scripts it carries import. The Dockerfile copies the scripts file by
// file, so a new import of a file it does not copy fails only when the server runs the script. Static: reads the
// Dockerfile, .dockerignore and the sources; no Docker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
// `from "…"`, `import "…"` and `import("…")` with a relative path; a `from` in a comment line is not an import.
const IMPORT = /^(?!\s*(?:\/\/|\*)).*?(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/gm;

/** Sources of the repository's own files that the final stage copies (`COPY --from=…` is the deps stage). */
const copies = [...read('apps/api/Dockerfile').matchAll(/^COPY (?!--)(.+)$/gm)].flatMap((m) => m[1].trim().split(/\s+/).slice(0, -1));
const ignored = read('.dockerignore').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => new RegExp(
  `^${l.replace(/\./g, '\\.').replace(/\*\*\/|\*\*|\*/g, (g) => (g === '**/' ? '(?:.*/)?' : g === '**' ? '.*' : '[^/]*'))}(?:/|$)`,
));
const inImage = (rel) => copies.some((c) => rel === c.replace(/\/$/, '') || rel.startsWith(`${c.replace(/\/$/, '')}/`)) && !ignored.some((r) => r.test(rel));

test('CICD-05@cloud FR 2: every relative import of a script in the image, transitively, is in the image', () => {
  const scripts = copies.filter((c) => /^apps\/api\/scripts\/[^/]+\.ts$/.test(c));
  assert.ok(scripts.includes('apps/api/scripts/backup-alert.ts'), `the COPY lines were not read: ${scripts}`);
  const seen = new Set(scripts);
  const missing = [];
  // The set grows while it is walked, so the imports of imports are followed too.
  for (const file of seen) {
    for (const [, spec] of read(file).matchAll(IMPORT)) {
      const target = path.posix.join(path.posix.dirname(file), spec);
      if (!inImage(target)) missing.push(`${file} imports ${target}`);
      else seen.add(target);
    }
  }
  assert.deepEqual(missing, []);
});
