// Owner decision 2026-12-25 (docs/decisions/log/2026-12-25-owner-engine-checks.md): a PR that changes only recognition
// engine files the product does not use yet skips e2e and the integration shards. «Does not use yet» is read from the
// checkout, so connecting a file brings the full run back by itself. The daily full runs on main are the backstop
// (e2e-main.yml, integration-main.yml). Fail closed: anything unclear is «used» and every heavy test runs.
//
// Live files: every engine file that a quoted relative path in code outside the engine folder points to (import, export
// from, import(), new URL, new Worker, a read path), and everything those reach the same way, test helpers included.
// Code outside is apps/, packages/ and tools/, and the engine's own `.it.test.ts` files (the shards run them);
// evaluator/ is never read. A whole `import type … from` or `export type … from` statement is not a use: it is erased
// before code runs, so no skipped test can depend on it, and `api checks` and `web` still check the types. An inline
// `{ type X }` keeps the module load, so it counts.
//
// Known limits (no such code today; the nightly run on main is the backstop): a listing of the file's own folder
// (`new URL(".", import.meta.url)`, `import.meta.dirname`) or of a parent of the engine; a path assembled from parts; a
// path written from the repository root that starts with `./` (`"./apps/api/…"`); a `package.json` `imports` alias.
//
// Why the checkout of the head alone is enough: a PR that passes changes files of the engine folder only, so the importers
// outside it are those of the base. Take a chain outside → F1 → F2 … that made a changed file live on the base: the
// first changed file on it is still reached through unchanged files (or is deleted or renamed while still imported, which
// counts as live), so the PR runs everything.
import fs from 'node:fs';
import path from 'node:path';
import { isDocsOnly } from './ci-paths.mjs';

const MODULE = 'apps/api/src/modules/file-parsers';
export const ENGINE_DIR = `${MODULE}/domain/engine`;
/** The module card changes with most engine PRs; no skipped test reads it. */
const CARD = `${MODULE}/README.md`;
const MENTION = 'file-parsers/domain/engine';
const ROOTS = ['apps', 'packages', 'tools'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'playwright-report', 'test-results', 'evaluator']);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'];
const RELATIVE = /["'`](\.{1,2}\/[^"'`\s]*)["'`]/g;
// No braces or quotes inside `{…}`, so a match cannot run over a neighbouring statement.
const TYPE_ONLY = /^[ \t]*(?:import|export)\s+type\s+(?:\{[^{}"']*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s+(["'])[^"'\n]*\1/gm;
const TEMPLATE = /`(\.{1,2}\/[^`\n]*?)\$\{/g;
const STRING = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;

/** The changed paths that count: no documentation, no module card. */
const counted = (files) => files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)).filter((n) => !isDocsOnly(n) && n !== CARD);

const isEngineSource = (n) => n.startsWith(`${ENGINE_DIR}/`) && n.endsWith('.ts') && !n.endsWith('.it.test.ts') && !n.includes('..');

/** Whether the paths alone allow the question: something changed, and all of it is engine source. */
export function engineOnly(files) {
  const names = counted(files ?? []);
  return names.length > 0 && names.every(isEngineSource);
}

const statOf = (file) => fs.statSync(file, { throwIfNoEntry: false });

/** Code files under `dir`; symlinks are neither files nor folders here, so they are left out. */
function walk(root, dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : walk(root, rel);
    // Inside the engine only its integration tests are a start: the shards run them.
    if (rel.startsWith(`${ENGINE_DIR}/`) && !rel.endsWith('.it.test.ts')) return [];
    return e.isFile() && CODE.test(e.name) ? [rel] : [];
  });
}

/** The engine files in use, or `null` when that cannot be told file by file (then all of them are). */
function liveFiles(root) {
  const live = new Set();
  const todo = ROOTS.filter((d) => statOf(path.join(root, d))).flatMap((d) => walk(root, d));
  while (todo.length) {
    const file = todo.pop();
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const from = path.posix.dirname(file);
    // A path not written relative to the file (a root path, a glob, an alias) cannot be followed. tools/pr-rules holds
    // the constant above and the tests of this rule, and loads no engine code, so it alone may name the folder.
    if (!file.startsWith('tools/pr-rules/') && text.includes(MENTION)) {
      for (const m of text.matchAll(STRING)) {
        const s = m[1] ?? m[2] ?? m[3];
        if (s.includes(MENTION) && !/^\.{1,2}\//.test(s)) return null;
      }
    }
    for (const m of text.matchAll(TEMPLATE)) {
      const prefix = path.posix.join(from, m[1]);
      // Inside the engine, or a start of its path inside the module: the computed part may name any engine file.
      if (prefix.startsWith(`${ENGINE_DIR}/`) || (prefix.startsWith(MODULE) && `${ENGINE_DIR}/`.startsWith(prefix))) return null;
    }
    for (const m of text.replace(TYPE_ONLY, '').matchAll(RELATIVE)) {
      const target = path.posix.join(from, m[1].split(/[?#]/)[0]).replace(/\/$/, '');
      if (target !== ENGINE_DIR && !target.startsWith(`${ENGINE_DIR}/`)) continue;
      const found = statOf(path.join(root, target));
      if (found?.isDirectory() || target === ENGINE_DIR) return null;
      // A missing target (deleted, renamed, or written without its extension or as `.js`) counts under every name.
      const stem = target.replace(/\.[mc]?jsx?$/, '');
      const names = found ? [target] : [target, ...EXTS.flatMap((e) => [target + e, stem + e, `${target}/index${e}`])];
      for (const name of names) {
        if (live.has(name)) continue;
        live.add(name);
        if (CODE.test(name) && statOf(path.join(root, name))?.isFile()) todo.push(name);
      }
    }
  }
  return live;
}

/**
 * @param {{ filename: string, previous_filename?: string }[]} files the PR's changed files
 * @param {{ root?: string, truncated?: boolean }} [opts] root: the checkout with the PR's change
 * @returns {boolean} true only when every counted path is engine source that nothing outside the engine uses
 */
export function engineIdle(files, { root = process.cwd(), truncated = false } = {}) {
  try {
    if (truncated || !engineOnly(files) || !statOf(path.join(root, ENGINE_DIR))?.isDirectory()) return false;
    const live = liveFiles(root);
    return live !== null && counted(files).every((n) => !live.has(n));
  } catch {
    return false; // an unreadable tree
  }
}
