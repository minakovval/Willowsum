#!/usr/bin/env node
// Issue #2782: an API test builds the server's parts with apps/api/test/test-server.ts, not by hand, so that a new
// mandatory part is added in one place. `node tools/test-guards/api-server.mjs` checks the calls of `mountApi`, of
// `bulkActionsServicesFor` and of the services of `ApiWiring` or the builder against
// apps/api/test/hand-built-servers.json (count per file, only shrinks). It fails when the builder lacks a service.
// Not counted: calls through a namespace import or a local alias (`api.mountApi()`, `const m = mountApi; m()`).
//   --update           shrinks the baseline to the current state (refuses when anything is above it)
//   --init             writes the first baseline (only when there is none)
//   --against <file>   also fails when the baseline has more than that file (the baseline of the base branch)
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const BUILDER = "apps/api/test/test-server.ts";
const BASELINE = "apps/api/test/hand-built-servers.json";
const API = "apps/api/src/api.ts";

/** Files of `next` above `base` (new or a higher count). */
const growth = (next, base) => Object.keys(next).filter((f) => !(next[f] <= (base[f] ?? 0)));

/** `create<X>Services` for every `<X>Services` type api.ts imports: the services of `ApiWiring`. */
export const wiringFactories = (api) =>
  ts
    .createSourceFile("api.ts", api, ts.ScriptTarget.Latest)
    .statements.filter(ts.isImportDeclaration)
    .flatMap((s) => s.importClause?.namedBindings?.elements ?? [])
    .map((e) => e.name.text)
    .filter((name) => /^\w+Services$/.test(name))
    .map((name) => `create${name}`);

const builderFactories = (builder) => builder.match(/\bcreate\w+Services\b/g) ?? [];

/** What a test may not call itself: the wiring functions and every service of the builder and of `ApiWiring`. */
export const guardedNames = (builder, api = "") =>
  new Set(["mountApi", "bulkActionsServicesFor", ...builderFactories(builder), ...wiringFactories(api)]);

/** How many times `source` calls a guarded function, under its own name or an import alias. */
export function handBuilt(source, names) {
  const sf = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
  const aliases = new Set(names);
  let count = 0;
  const visit = (n) => {
    if (ts.isImportSpecifier(n) && names.has(n.propertyName?.text)) aliases.add(n.name.text);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && aliases.has(n.expression.text)) count++;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return count;
}

/** `{file: calls}` over apps/api: every *.test.ts and every helper under test/, the builder excepted. */
export function scan(root) {
  const source = (file) => readFileSync(join(root, file), "utf8");
  const names = guardedNames(source(BUILDER), source(API));
  const counts = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const file = relative(root, path).split(sep).join("/");
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (file !== BUILDER && (file.endsWith(".test.ts") || /^apps\/api\/test\/.*\.ts$/.test(file))) {
        const n = handBuilt(readFileSync(path, "utf8"), names);
        if (n) counts[file] = n;
      }
    }
  };
  walk(join(root, "apps/api"));
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** Runs the command in `root`; returns `{ok, lines}`. */
export function run(root, args = []) {
  const path = join(root, BASELINE);
  const read = (p) => JSON.parse(readFileSync(p, "utf8")).files;
  const write = (files) => {
    const comment = "tools/test-guards/api-server.mjs: hand-built test servers (calls per file); only shrinks";
    writeFileSync(path, `${JSON.stringify({ comment, files }, null, 2)}\n`);
  };
  const built = new Set(builderFactories(readFileSync(join(root, BUILDER), "utf8")));
  const missing = wiringFactories(readFileSync(join(root, API), "utf8")).filter((name) => !built.has(name));
  if (missing.length)
    return {
      ok: false,
      lines: missing.map(
        (name) => `MISSING ${name}: ${API} wires this service, add it to ${BUILDER} (testParts)`,
      ),
    };
  const have = scan(root);
  if (args.includes("--init")) {
    if (existsSync(path)) return { ok: false, lines: [`${BASELINE} exists; it is only shrunk (--update)`] };
    write(have);
    return { ok: true, lines: [`baseline written: ${Object.keys(have).length} files`] };
  }
  const baseline = read(path);
  const lines = growth(have, baseline).map(
    (f) =>
      `NEW ${f}: ${have[f]} hand-built server calls, ${baseline[f] ?? 0} allowed — build the parts with ` +
      "apps/api/test/test-server.ts (testParts, testServer)",
  );
  const shrunk = growth(baseline, have);
  if (args.includes("--update")) {
    if (lines.length) return { ok: false, lines: [...lines, "The baseline never grows."] };
    write(have);
    return { ok: true, lines: [`baseline shrunk: ${shrunk.length} files changed`] };
  }
  for (const f of shrunk) lines.push(`SHRUNK ${f}: ${baseline[f]} -> ${have[f] ?? 0}; run with --update and commit`);
  const against = args.indexOf("--against");
  // `files: null`: the base branch has no baseline yet (the PR that introduces it), nothing to compare.
  if (against >= 0)
    for (const f of growth(baseline, read(args[against + 1]) ?? baseline))
      lines.push(`${BASELINE} grew against the base branch (never allowed): ${f}`);
  return { ok: lines.length === 0, lines };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ok, lines } = run(join(fileURLToPath(import.meta.url), "../../.."), process.argv.slice(2));
  for (const line of lines) console.log(line);
  console.log(ok ? "api-server guard: ok" : "api-server guard: failed");
  process.exit(ok ? 0 : 1);
}
