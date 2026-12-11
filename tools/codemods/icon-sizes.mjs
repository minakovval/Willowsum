#!/usr/bin/env node
// DS-12@PoC FR 3, CMP-33@PoC «Розміри» (register item 2026-12-07-04, board RuleIcons, row B1): the icon size follows the role.
// An `<Icon size={20|24}>` that stands inside a button (`button`, `Button`, `IconButton`, `MenuButton`, a chip) or carries
// `inButton` is 16 px. TypeScript Compiler API. Dry run by default (a report); `--write` rewrites the files.
// Idempotent: a 16 px icon is never touched. Every other icon (navigation 20/24, empty states 32/40, rows, links) is
// reported as skipped with the reason and left as it is: the role there is not decidable from the markup.
import { readFileSync, lstatSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TARGET = 16;
const FROM = new Set(["20", "24"]);
const BUTTON_TAGS = new Set(["button", "Button", "IconButton", "MenuButton", "Chip", "FilterChip"]);
const LINK_TAGS = new Set(["a", "Link", "NavLink"]);

const openingOf = (n) => (ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null);
const attrOf = (open, name) => open.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === name);

/** The literal numeric `size={20}` attribute of an Icon, or null (`size={inline ? 16 : 20}`, `size={size}`, no size). */
function literalSize(open) {
  const a = attrOf(open, "size");
  const init = a?.initializer;
  if (init && ts.isJsxExpression(init) && init.expression && ts.isNumericLiteral(init.expression)) {
    return { attr: a, value: init.expression.text, node: init.expression };
  }
  return null;
}

function ancestorTag(node, sf) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isJsxElement(p)) return p.openingElement.tagName.getText(sf);
  }
  return undefined;
}

/**
 * @returns {{output: string, changed: {line: number, from: string}[], skipped: {line: number, reason: string}[]}}
 */
export function transform(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits = [];
  const changed = [];
  const skipped = [];
  const visit = (n) => {
    const open = openingOf(n);
    if (open && open.tagName.getText(sf) === "Icon") {
      const size = literalSize(open);
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      if (size && FROM.has(size.value)) {
        const tag = ancestorTag(n, sf);
        if (attrOf(open, "inButton") || (tag && BUTTON_TAGS.has(tag))) {
          edits.push({ start: size.node.getStart(sf), end: size.node.getEnd(), text: String(TARGET) });
          changed.push({ line, from: size.value });
        } else {
          skipped.push({
            line,
            reason: `${size.value} px, role not decidable (${tag && LINK_TAGS.has(tag) ? "link or navigation" : tag ? `inside <${tag}>` : "no parent element"}): size by hand`,
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  let output = source;
  for (const e of edits.sort((a, b) => b.start - a.start)) output = output.slice(0, e.start) + e.text + output.slice(e.end);
  return { output, changed, skipped };
}

export function* walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    // A symlink is never followed: with --write it could rewrite files outside the scanned tree.
    if (lstatSync(p).isSymbolicLink()) continue;
    if (statSync(p).isDirectory()) {
      if (f !== "node_modules" && f !== "e2e") yield* walk(p);
    } else if (p.endsWith(".tsx") && !/\.test\.tsx$/.test(p)) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const roots = args.filter((a) => !a.startsWith("--"));
  const rows = [];
  for (const root of roots.length ? roots : ["apps/web/src", "packages/ui/src"]) {
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("<Icon")) continue;
      const r = transform(src, file);
      if (write && r.output !== src) writeFileSync(file, r.output);
      for (const c of r.changed) rows.push(`changed\t${relative(".", file)}:${c.line}\t${c.from} -> ${TARGET}`);
      for (const s of r.skipped) rows.push(`skipped\t${relative(".", file)}:${s.line}\t${s.reason}`);
    }
  }
  console.log(rows.join("\n"));
  const n = (k) => rows.filter((r) => r.startsWith(k)).length;
  console.log(`\n${write ? "written" : "dry run"}: ${n("changed")} changed, ${n("skipped")} skipped`);
}
