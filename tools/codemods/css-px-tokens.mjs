#!/usr/bin/env node
// DS-24@ui-base FR 3, 4 (row R6 of docs/plans/release-ui-base.md): raw `px` in the CSS of apps/web → the design tokens of
// packages/ui where an EXACT token exists for that kind of property. Simple declaration parsing, no dependencies.
// Dry run by default (a report); `--write` rewrites the files; `--json` prints the report as JSON.
// What stays (no exact token, a negative value, inside calc(), a custom property, an at-rule) is listed as «remains»:
// that list is the baseline of R7 (tools/ui-guards).
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "../../..");

/** Properties whose px value is a distance between things: `space-*` tokens. */
const SPACING = /^(margin|padding|gap|row-gap|column-gap)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$/;
const INSET = /^(inset(-(block|inline)(-(start|end))?)?|top|right|bottom|left)$/;
const RADIUS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;
const MIN_SIZE = /^min-(width|height|inline-size|block-size)$/;
const MAX_INLINE = /^max-(width|inline-size)$/;

/** Token class for a property: the tokens it may use, by px value. `null` — no token class (stays raw). */
export function classOf(prop, tokens) {
  if (SPACING.test(prop) || INSET.test(prop)) return tokens.space;
  if (RADIUS.test(prop)) return tokens.radius;
  if (MIN_SIZE.test(prop)) return tokens.minSize;
  if (MAX_INLINE.test(prop)) return tokens.maxInline;
  return null;
}

/** The tokens of packages/ui as `{ px value → css name }` per class; a value that two tokens share is left out. */
export async function loadTokens(root = ROOT) {
  const m = await import(pathToFileURL(join(root, "packages/ui/src/tokens/index.ts")).href);
  const byValue = (entries) => {
    const seen = new Map();
    for (const [name, v] of entries) seen.set(v, seen.has(v) ? null : name);
    return new Map([...seen].filter(([, n]) => n !== null));
  };
  const pick = (names) => byValue(names.map((n) => [n, m.layout[n]]));
  return {
    space: byValue(Object.entries(m.space)),
    radius: byValue(Object.entries(m.radii)),
    minSize: pick(["touch-target"]),
    maxInline: pick(["content-max", "dialog-width", "dialog-width-confirm", "dialog-width-split", "dialog-width-wide"]),
  };
}

const blank = (s) => s.replace(/[^\n]/g, " ");
const hideComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, blank);
const lineOf = (css, offset) => css.slice(0, offset).split("\n").length;
const DECL = /([a-zA-Z-]+)(\s*:\s*)([^;{}]*?)(\s*)(;|(?=}))/g;
const PX = /(-?\d*\.?\d+)px\b/g;

/**
 * Transform one stylesheet. Returns the new text, the replacements (file-independent) and what remains with the reason.
 */
export function transform(css, tokens) {
  const visible = hideComments(css);
  const replaced = [];
  const remains = [];
  let out = "";
  let last = 0;
  for (const m of visible.matchAll(DECL)) {
    const [whole, prop, colon, value] = m;
    if (!PX.test(value)) continue;
    PX.lastIndex = 0;
    const line = lineOf(css, m.index);
    const valueStart = m.index + prop.length + colon.length;
    const note = (reason) => remains.push({ line, prop, value: value.trim(), reason });
    if (prop.startsWith("--")) {
      note("custom property");
      continue;
    }
    if (/\b(calc|clamp|min|max)\(/.test(value)) {
      note("inside calc() or clamp()");
      continue;
    }
    const cls = classOf(prop, tokens);
    if (!cls) {
      note("property has no token class");
      continue;
    }
    let left = 0;
    const next = value.replace(PX, (px, n) => {
      const name = Number(n) > 0 ? cls.get(Number(n)) : undefined;
      if (!name) {
        left += 1;
        return px;
      }
      return `var(--ws-${name})`;
    });
    if (next !== value) {
      out += css.slice(last, valueStart) + next;
      last = valueStart + value.length;
      replaced.push({ line, prop, from: value.trim(), to: next.trim() });
    }
    if (left) note("no exact token");
  }
  out += css.slice(last);
  // Widths in at-rules (`@media (min-width: 600px)`) cannot use a variable: listed, never changed.
  for (const m of visible.matchAll(/@(media|container)[^{]*/g))
    if (PX.test(m[0])) {
      PX.lastIndex = 0;
      remains.push({ line: lineOf(css, m.index), prop: `@${m[1]}`, value: m[0].trim(), reason: "at-rule cannot use a variable" });
    }
  remains.sort((a, b) => a.line - b.line);
  return { output: out, replaced, remains };
}

function* cssFiles(dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* name === "node_modules" ? [] : cssFiles(p);
    else if (name.endsWith(".css")) yield p;
  }
}

export async function run(dirs, { write = false, root = ROOT } = {}) {
  const tokens = await loadTokens(root);
  const files = [];
  for (const dir of dirs)
    for (const file of cssFiles(dir)) {
      const src = readFileSync(file, "utf8");
      const r = transform(src, tokens);
      if (write && r.output !== src) writeFileSync(file, r.output);
      files.push({ file: relative(root, file), replaced: r.replaced, remains: r.remains });
    }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const dirs = args.filter((a) => !a.startsWith("--")).map((a) => join(process.cwd(), a));
  const files = await run(dirs.length ? dirs : [join(ROOT, "apps/web/src")], { write });
  if (args.includes("--json")) console.log(JSON.stringify(files, null, 2));
  else {
    let n = 0;
    let r = 0;
    for (const f of files) {
      for (const x of f.replaced) console.log(`${write ? "replaced" : "would replace"} ${f.file}:${x.line} ${x.prop}: ${x.from} -> ${x.to}`), n++;
      for (const x of f.remains) console.log(`remains ${f.file}:${x.line} ${x.prop}: ${x.value} (${x.reason})`), r++;
    }
    console.log(`${write ? "replaced" : "would replace"} ${n}, remains ${r}${write ? "" : " (dry run; --write to apply)"}`);
  }
}
