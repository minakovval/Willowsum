#!/usr/bin/env node
// DS-24@ui-base FR 2, 4 (row R6 of docs/plans/release-ui-base.md): raw `<button>` in apps/web → `Button` / `IconButton`
// of @willowsum/ui. TypeScript Compiler API. Dry run by default (a report); `--write` rewrites the files.
// A button is converted only when every attribute has a prop on the component, so behaviour stays identical;
// otherwise it is reported as skipped with the reason (the report is the list of ambiguous cases).
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const UI = "@willowsum/ui";
/** The lint rule NFR-06 FR 8 rejects these literals anywhere except `<Icon name>`: `<Button icon="plus">` is a violation. */
const PLAN_NAME = /^(free|plus|family|trial)$/i;
const BUTTON_CLASSES = new Map([
  ["ws-button", undefined],
  ["ws-button ws-button-primary", "primary"],
]);

const attrName = (a) => a.name.getText();
const literal = (init) => (init && ts.isStringLiteral(init) ? init.text : undefined);
const exprText = (init, sf) => {
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.getText(sf);
  if (ts.isJsxExpression(init) && init.expression) return `{${init.expression.getText(sf)}}`;
  return undefined;
};

/**
 * A boolean ARIA attribute as a prop value: a bare `aria-pressed` (no initializer) is `true` in JSX, so it maps to
 * `{true}`, never to nothing.
 */
const boolProp = (a, init, sf) => (a.has(init) && a.get(init) === undefined ? "{true}" : exprText(a.get(init), sf));

/** `aria-disabled={x || undefined}` and a bare `aria-disabled` are the `disabled` prop of `Button`; anything else is skipped. */
function disabledOf(attrs, sf) {
  const has = (n) => attrs.has(n);
  if (has("disabled") && has("aria-disabled")) return { reason: "both disabled and aria-disabled" };
  if (has("disabled")) return { prop: attrs.get("disabled") === undefined ? "disabled" : `disabled=${exprText(attrs.get("disabled"), sf)}` };
  if (has("aria-disabled")) {
    const init = attrs.get("aria-disabled");
    if (init === undefined) return { prop: "disabled" };
    const m = /^\{(.*) \|\| undefined\}$/s.exec(exprText(init, sf) ?? "");
    return m ? { prop: m[1] === "true" ? "disabled" : `disabled={${m[1]}}` } : { reason: "aria-disabled is not `x || undefined`" };
  }
  return {};
}

/** True when the element sits inside a JSX `<form>`: a `<button>` without `type` is a submit button there. */
function insideForm(el, sf) {
  for (let p = el.parent; p; p = p.parent)
    if (ts.isJsxElement(p) && p.openingElement.tagName.getText(sf) === "form") return true;
  return false;
}

/** Children that are one `{expression}` (and whitespace): the label. */
function labelOf(el, sf) {
  const parts = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
  if (parts.length !== 1) return { reason: "children are not one expression (markup inside the button)" };
  const [c] = parts;
  if (!ts.isJsxExpression(c) || !c.expression) return { reason: "children are not one expression (text or markup)" };
  return { text: c.expression.getText(sf) };
}

/** The `<Icon name="x" size={20} [inButton] />` that is the only child of an icon button. */
function iconOf(el, sf) {
  const parts = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
  const [c] = parts;
  if (parts.length !== 1 || !c || !ts.isJsxSelfClosingElement(c) || c.tagName.getText(sf) !== "Icon")
    return { reason: "icon button without a single <Icon>" };
  let name;
  let size;
  for (const a of c.attributes.properties) {
    if (!ts.isJsxAttribute(a)) return { reason: "spread on the icon" };
    const n = attrName(a);
    if (n === "name") name = literal(a.initializer);
    else if (n === "size") size = a.initializer?.getText(sf);
    else if (n !== "inButton") return { reason: `icon attribute ${n}` };
  }
  if (!name) return { reason: "icon name is not a literal" };
  if (PLAN_NAME.test(name)) return { reason: `icon "${name}" would fail the plan-name lint rule on <IconButton icon>` };
  if (size !== "{16}") return { reason: `icon size ${size ?? "default"}: IconButton draws 16 px (CMP-59)` };
  return { name };
}

/** @returns {{ok: true, jsx: string, component: string} | {ok: false, reason: string}} */
function convert(el, sf) {
  const attrs = new Map();
  for (const a of el.openingElement.attributes.properties) {
    if (!ts.isJsxAttribute(a)) return { ok: false, reason: "spread attributes" };
    attrs.set(attrName(a), a.initializer);
  }
  const cls = literal(attrs.get("className"));
  const type = literal(attrs.get("type"));
  if (attrs.has("type") && type !== "button" && type !== "submit") return { ok: false, reason: "type is not a literal" };
  const parent = el.parent;
  if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText(sf) === "Tooltip")
    return { ok: false, reason: "already inside a Tooltip" };

  const isIcon = cls !== undefined && /^ws-icon-button( |$)/.test(cls);
  if (isIcon) {
    const extra = cls.slice("ws-icon-button".length).trim();
    const allowed = new Set(["type", "className", "aria-label", "title", "onClick", "onMouseDown", "ref", "aria-pressed", "aria-expanded", "aria-controls", "aria-disabled", "key"]);
    for (const n of attrs.keys()) if (!allowed.has(n) && !n.startsWith("data-")) return { ok: false, reason: `attribute ${n} has no IconButton prop` };
    if (type !== "button") return { ok: false, reason: "type is not button" };
    const label = exprText(attrs.get("aria-label"), sf);
    if (!label) return { ok: false, reason: "no aria-label (accessible name)" };
    if (attrs.has("title") && exprText(attrs.get("title"), sf) !== label)
      return { ok: false, reason: "title differs from aria-label" };
    if (attrs.has("aria-controls") && !attrs.has("aria-expanded")) return { ok: false, reason: "aria-controls without aria-expanded" };
    const icon = iconOf(el, sf);
    if (icon.reason) return { ok: false, reason: icon.reason };
    const props = [`icon="${icon.name}"`, `label=${label}`];
    if (attrs.has("onClick")) props.push(`onClick=${exprText(attrs.get("onClick"), sf)}`);
    if (attrs.has("onMouseDown")) props.push(`onMouseDown=${exprText(attrs.get("onMouseDown"), sf)}`);
    if (attrs.has("ref")) props.push(`ref=${exprText(attrs.get("ref"), sf)}`);
    for (const n of attrs.keys()) if (n.startsWith("data-")) props.push(`${n}=${exprText(attrs.get(n), sf)}`);
    if (attrs.has("aria-pressed")) props.push(`pressed=${boolProp(attrs, "aria-pressed", sf)}`);
    if (attrs.has("aria-expanded")) props.push(`expanded=${boolProp(attrs, "aria-expanded", sf)}`);
    if (attrs.has("aria-controls")) props.push(`controls=${exprText(attrs.get("aria-controls"), sf)}`);
    if (attrs.has("aria-disabled")) props.push(`aria-disabled=${boolProp(attrs, "aria-disabled", sf)}`);
    if (extra) props.push(`className="${extra}"`);
    if (attrs.has("key")) props.unshift(`key=${exprText(attrs.get("key"), sf)}`);
    return { ok: true, component: "IconButton", jsx: `<IconButton ${props.join(" ")} />` };
  }

  if (cls === undefined) return { ok: false, reason: "className is not a literal, or missing (page-specific look: no variant)" };
  if (!BUTTON_CLASSES.has(cls)) return { ok: false, reason: `page-specific class «${cls}»: no Button variant renders it` };
  for (const n of attrs.keys()) {
    if (!["type", "className", "onClick", "key", "aria-label", "ref", "disabled", "aria-disabled"].includes(n) && !n.startsWith("data-"))
      return { ok: false, reason: `attribute ${n} has no Button prop` };
  }
  const off = disabledOf(attrs, sf);
  if (off.reason) return { ok: false, reason: off.reason };
  if (attrs.has("aria-label") && !exprText(attrs.get("aria-label"), sf)) return { ok: false, reason: "aria-label without a value" };
  const label = labelOf(el, sf);
  if (label.reason) return { ok: false, reason: label.reason };
  const props = [`label={${label.text}}`];
  const variant = BUTTON_CLASSES.get(cls);
  if (variant) props.push(`variant="${variant}"`);
  // A `<button>` without `type` inside a form submits it; `Button` defaults to "button", so the type is written out.
  if (type === "submit" || (!attrs.has("type") && insideForm(el, sf))) props.push(`type="submit"`);
  if (attrs.has("onClick")) props.push(`onClick=${exprText(attrs.get("onClick"), sf)}`);
  if (attrs.has("aria-label")) props.push(`ariaLabel=${exprText(attrs.get("aria-label"), sf)}`);
  if (attrs.has("ref")) props.push(`ref=${exprText(attrs.get("ref"), sf)}`);
  for (const n of attrs.keys()) if (n.startsWith("data-")) props.push(`${n}=${exprText(attrs.get(n), sf)}`);
  if (off.prop) props.push(off.prop);
  if (attrs.has("key")) props.unshift(`key=${exprText(attrs.get("key"), sf)}`);
  return { ok: true, component: "Button", jsx: `<Button ${props.join(" ")} />` };
}

/** Adds the named imports to the `@willowsum/ui` import, and drops `Icon` when nothing but the import uses it. */
function fixImports(text, fileName, needed) {
  let sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const decl = sf.statements.find((s) => ts.isImportDeclaration(s) && literal(s.moduleSpecifier) === UI && !s.importClause?.isTypeOnly);
  const imports = sf.statements.filter(ts.isImportDeclaration);
  if (!decl) {
    const last = imports.at(-1);
    const line = `import { ${[...needed].sort().join(", ")} } from "${UI}";\n`;
    return last ? text.slice(0, last.end) + "\n" + line.trimEnd() + text.slice(last.end) : line + text;
  }
  const named = decl.importClause?.namedBindings;
  if (!named || !ts.isNamedImports(named)) return text;
  const names = new Set(named.elements.map((e) => e.getText(sf)));
  for (const n of needed) names.add(n);
  let uses = 0;
  const visit = (n) => {
    if (ts.isIdentifier(n) && n.text === "Icon" && !ts.isImportSpecifier(n.parent)) uses += 1;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (uses === 0) names.delete("Icon");
  const clause = `import { ${[...names].sort((a, b) => a.localeCompare(b)).join(", ")} } from "${UI}";`;
  return text.slice(0, decl.getStart(sf)) + clause + text.slice(decl.end);
}

/** @returns {{output: string, converted: {line: number, component: string}[], skipped: {line: number, reason: string}[]}} */
export function transform(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits = [];
  const converted = [];
  const skipped = [];
  const visit = (n) => {
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "button") {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      const r = convert(n, sf);
      if (r.ok) {
        edits.push({ start: n.getStart(sf), end: n.end, jsx: r.jsx });
        converted.push({ line, component: r.component });
      } else skipped.push({ line, reason: r.reason });
      return;
    }
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText(sf) === "button") {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      skipped.push({ line, reason: "self-closing button" });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return { output: source, converted, skipped };
  let out = source;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    // A converted element that is the direct child of a JSX parent needs no braces; an expression position keeps its text.
    out = out.slice(0, e.start) + e.jsx + out.slice(e.end);
  }
  out = fixImports(out, fileName, new Set(converted.map((c) => c.component)));
  return { output: out, converted, skipped };
}

/**
 * Every raw `<button>` of a source file (converted or not): the detection of the R7 guard (tools/ui-guards).
 * `selector` is the literal `className` (or «(no className)»): a stable key that does not move with the line.
 * @returns {{line: number, selector: string}[]}
 */
export function findButtons(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (n) => {
    const open = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
    if (open && open.tagName.getText(sf) === "button") {
      const cls = open.attributes.properties.find((a) => ts.isJsxAttribute(a) && attrName(a) === "className");
      found.push({
        line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        selector: (cls && literal(cls.initializer)) || "(no className)",
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function* walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      if (f !== "node_modules" && f !== "e2e") yield* walk(p);
    } else if (p.endsWith(".tsx") && !/\.test\.tsx$/.test(p)) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const root = args.find((a) => !a.startsWith("--")) ?? "apps/web/src";
  const rows = [];
  for (const file of walk(root)) {
    const src = readFileSync(file, "utf8");
    if (!src.includes("<button")) continue;
    const r = transform(src, file);
    if (write && r.output !== src) writeFileSync(file, r.output);
    for (const c of r.converted) rows.push(`converted ${c.component}\t${relative(".", file)}:${c.line}`);
    for (const s of r.skipped) rows.push(`skipped\t${relative(".", file)}:${s.line}\t${s.reason}`);
  }
  console.log(rows.join("\n"));
  const n = (k) => rows.filter((r) => r.startsWith(k)).length;
  console.log(`\n${write ? "written" : "dry run"}: ${n("converted")} converted, ${n("skipped")} skipped`);
}
