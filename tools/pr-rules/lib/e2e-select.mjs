// Which e2e specs a PR must run (NFR-07@PoC; owner decisions 2026-12-12 and 2026-12-23): all of them for server or money
// code of a full-process category, else those that the changed sign-in, money entry and import screens can affect; and,
// for any product code of apps/web/src or packages/ui/src, the accessibility spec too (owner 2026-12-30). The `changes`
// job (index.mjs) writes the list to its `e2e_specs` output; the `e2e` job passes it to Playwright. `main` still runs every
// spec every 3 hours (e2e-main.yml), the backstop for what this selection cannot see.
//
// How, with no per-file upkeep:
// - The screens are listed once in apps/web/e2e/screens.json: per area (a section of the app) its route prefixes and the
//   entry module of each screen App.tsx renders there; plus the `shell` roots (main.tsx). Everything the shell imports
//   without passing through a screen entry is shell.
// - A spec's footprint is the areas whose route prefix its `goto(...)` literals (and `#/...` literals) name, in the spec and
//   in the helpers it imports from the e2e folder, plus the closure of the `apps/web/src` files it imports directly.
// - A changed `apps/web/src` file selects the specs of every area whose static import closure contains it.
// Fail safe — all specs — for: a changed file in the shell, one in no screen's closure (or no longer in the tree: deleted,
// renamed) among those screens, an unknown workspace package, `apps/web` outside src and e2e, the harness
// (any e2e file that is not a spec, EVERYTHING of ci-paths.mjs), a truncated or empty file list, an unreadable or
// invalid screens.json, a spec name that is not a plain file name. A spec whose route cannot be told (a computed
// `goto`, a route no area claims, no route at all) is «wide»: it runs on every selection, never silently skipped.
// Known limit: a spec that reaches another area only by clicking, with no literal naming it, is not selected for that
// area's change; the run on main catches it.
import fs from 'node:fs';
import path from 'node:path';
import { E2E_A11Y_SPEC, E2E_HARNESS, EVERYTHING, e2eA11y, e2eAllFor, e2eWebScreen, isDocsOnly } from './ci-paths.mjs';

const ALL = Object.freeze({ run: true, all: true, specs: [] });
const NONE = Object.freeze({ run: false, all: false, specs: [] });
const E2E_DIR = 'apps/web/e2e';
const SPEC = /^apps\/web\/e2e\/[^/]+\.spec\.ts$/;
const SPEC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.spec\.ts$/; // never starts with «-»: it is passed on as an argument
const TEST_FILE = /\.test\.(ts|tsx|mjs)$/;
const CODE = /\.(ts|tsx|js|mjs)$/;
const EXTS = ['.ts', '.tsx', '.js', '.mjs', '.css', '.json'];

/** Relative module specifiers of a source text: `from "x"`, `import "x"`, `import("x")`, `export … from "x"`. */
export function importsOf(text) {
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]).filter((s) => s.startsWith('.'));
}

function Tree(root) {
  const has = (rel) => { try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; } };
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const resolve = (from, spec) => {
    const base = path.posix.join(path.posix.dirname(from), spec.split('?')[0]);
    if (base.startsWith('..')) return null;
    return [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => `${base}/index${e}`)].find(has) ?? null;
  };
  const edges = new Map();
  const next = (file) => {
    if (!edges.has(file)) edges.set(file, CODE.test(file) ? importsOf(read(file)).map((s) => resolve(file, s)).filter(Boolean) : []);
    return edges.get(file);
  };
  /** Files reachable from `roots` through imports; `stop` files are not entered (but not counted either). */
  const closure = (roots, stop = new Set()) => {
    const seen = new Set();
    const todo = roots.filter((r) => has(r) && !stop.has(r));
    while (todo.length) {
      const f = todo.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      todo.push(...next(f).filter((n) => !seen.has(n) && !stop.has(n)));
    }
    return seen;
  };
  return { has, read, resolve, next, closure };
}

const norm = (s) => s.split('?')[0].replace(/\/+$/, '') || '/';
const claims = (prefix, lit) => lit === prefix || lit.startsWith(`${prefix}/`) || prefix.startsWith(`${lit}/`);

/** The footprint of one spec: { areas, files, wide }. */
function footprint(tree, areas, spec) {
  const chain = tree.closure([`${E2E_DIR}/${spec}`], new Set()); // the spec and every file it imports, in e2e/ or src/
  const helpers = [...chain].filter((f) => f.startsWith(`${E2E_DIR}/`) && !SPEC.test(f) || f === `${E2E_DIR}/${spec}`);
  const files = new Set([...chain].filter((f) => f.startsWith('apps/web/src/')));
  const found = new Set();
  let wide = false;
  const claim = (raw) => {
    const lit = norm(raw);
    const hit = Object.entries(areas).filter(([, a]) => a.routes.some((p) => claims(p, lit))).map(([n]) => n);
    hit.forEach((n) => found.add(n));
    return hit.length > 0;
  };
  for (const f of helpers) {
    const text = tree.read(f).replace(/\\\//g, '/');
    for (const m of text.matchAll(/#(\/[a-z][A-Za-z0-9/_-]*)/g)) claim(m[1]); // other mentions (an expected URL) only add areas
    for (const m of text.matchAll(/\bgoto\(\s*(await\s+)?(.{0,200})/g)) {
      const arg = m[2];
      const quote = /^([`"'])(.*)/.exec(arg);
      let lit = null;
      if (quote) lit = /^(?:\/?#)?(\/[^`"'$]*)/.exec(quote[2])?.[1] ?? null; // `/#/a/${id}` → /a/ ; `/#${x}` → null
      else if (/^confirmationLink|\.confirmationLink\(|confirmationLinkFor\(/.test(arg)) lit = '/verify';
      else {
        const id = /^[A-Za-z_]\w*/.exec(arg)?.[0];
        const def = id && new RegExp(`const ${id}\\s*=\\s*([\`"'])(?:/?#)?(/[^\`"'$]*)`).exec(text);
        lit = def?.[2] ?? null;
      }
      if (lit === null || lit === '/' || !claim(lit)) wide = true;
    }
  }
  if (!found.size && !files.size) wide = true; // no route at all
  return { areas: found, files, wide };
}

/**
 * @param {{ filename: string, previous_filename?: string }[]} files the PR's changed files
 * @param {{ root?: string, truncated?: boolean, engineIdle?: boolean }} [opts] root: the checkout of the PR
 * @returns {{ run: boolean, all: boolean, specs: string[] }} all: run the whole suite (specs is then empty)
 */
export function selectE2e(files, { root = process.cwd(), truncated = false, engineIdle = false } = {}) {
  if (truncated || !files?.length) return ALL;
  if (engineIdle === true) return NONE; // engine files the product does not use yet (lib/engine-idle.mjs)
  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)).filter((n) => !isDocsOnly(n));
  if (names.some((n) => EVERYTHING.test(n) || e2eAllFor(n))) return ALL;
  const tree = Tree(root);
  const chosen = new Set();
  const web = [];
  for (const n of names) {
    if (E2E_HARNESS.test(n)) {
      if (!SPEC.test(n)) return ALL; // helpers, config, screens.json, e2e-support, the web manifest
      if (tree.has(n)) chosen.add(path.posix.basename(n)); // a deleted spec runs nothing
    } else if (n.startsWith('apps/web/src/')) {
      if (e2eWebScreen(n)) web.push(n); // other screens wait for main (owner, 2026-12-23)
    } else if (n.startsWith('packages/')) {
      // domain-kernel is `e2eAllFor` above; ui, i18n and api-contract wait for main; an unknown package runs all
      if (!/^packages\/(ui|i18n|api-contract|domain-kernel)\//.test(n) && !TEST_FILE.test(n) && !/\.md$/.test(n)) return ALL;
    } else if (n.startsWith('apps/web/')) {
      if (!/\.md$|^apps\/web\/vitest\.config\.ts$/.test(n)) return ALL;
    }
  }
  if (web.length) {
    let screens;
    let specs;
    try {
      screens = JSON.parse(tree.read(`${E2E_DIR}/screens.json`));
      specs = fs.readdirSync(path.join(root, E2E_DIR)).filter((f) => f.endsWith('.spec.ts')).sort();
      if (!specs.every((s) => SPEC_NAME.test(s))) return ALL;
      const entries = new Set(Object.values(screens.areas).flatMap((a) => a.entries));
      const shell = tree.closure(screens.shell, entries);
      const areaFiles = Object.fromEntries(Object.entries(screens.areas).map(([k, a]) => [k, tree.closure(a.entries)]));
      const prints = Object.fromEntries(specs.map((s) => [s, footprint(tree, screens.areas, s)]));
      for (const f of web) {
        if (!tree.has(f) || shell.has(f)) return ALL;
        const inAreas = Object.keys(areaFiles).filter((k) => areaFiles[k].has(f));
        const direct = specs.filter((s) => prints[s].files.has(f));
        if (!inAreas.length && !direct.length) return ALL; // reachable from no screen: unmapped
        for (const s of specs) if (prints[s].wide || direct.includes(s) || inAreas.some((k) => prints[s].areas.has(k))) chosen.add(s);
      }
    } catch {
      return ALL; // fail closed: an unreadable map or tree
    }
  }
  // Added whatever the tree holds: a missing spec fails the job (Playwright finds no tests) instead of being skipped.
  if (names.some(e2eA11y)) {
    // Nothing else chosen although the job had to run for another path (a deleted spec): it ran every spec; keep that.
    if (!chosen.size && names.some((n) => E2E_HARNESS.test(n) || e2eWebScreen(n))) return ALL;
    chosen.add(E2E_A11Y_SPEC);
  }
  if (![...chosen].every((s) => SPEC_NAME.test(s))) return ALL;
  return chosen.size ? { run: true, all: false, specs: [...chosen].sort() } : NONE;
}
