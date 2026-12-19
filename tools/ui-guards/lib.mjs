// DS-24@ui-base FR 4, 5 (row R7 of docs/plans/release-ui-base.md): the guards of the page code with a baseline that only shrinks.
// Rules: `button` (a raw <button>), `date-field` (a browser date/month input), `css-size` (a number in px instead of a
// token), `css-layout` (a property outside the layout with a px value: border, shadow, height, outline, font).
// Detection is the one of the R6 codemods (tools/codemods): raw-buttons.mjs and css-px-tokens.mjs.
// A violation is keyed by file and selector (the class of the button, the CSS selector path and declaration), never
// by line; the baseline is a count per key. More than the baseline → fail; fewer → fail until the baseline is shrunk.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { findButtons } from "../codemods/raw-buttons.mjs";
import { loadTokens, transform } from "../codemods/css-px-tokens.mjs";

export const RULES = {
  button: "кнопка — лише компонент Button / IconButton з @willowsum/ui",
  "date-field": "поле дати — лише компонент DateField з @willowsum/ui (замість input type=date/month)",
  "css-size": "розмір у px — лише токен дизайн-системи (var(--ws-space-*), --ws-radius-*, --ws-touch-target …)",
  "css-layout": "стиль сторінки задає лише розкладку: рамка, тінь, висота, контур, шрифт — з компонента",
};

const BROWSER_DATE = /^(date|month|datetime-local|week)$/;

/** @returns {{line: number, selector: string}[]} */
export function findDateInputs(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (n) => {
    const open = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
    if (open && open.tagName.getText(sf) === "input") {
      const type = open.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === "type");
      const init = type && ts.isJsxAttribute(type) ? type.initializer : undefined;
      if (init && ts.isStringLiteral(init) && BROWSER_DATE.test(init.text))
        found.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, selector: `input[type=${init.text}]` });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** The selector path («.a .b > .c» inside «@media …») open at the start of each line of a stylesheet. */
export function selectorsByLine(css) {
  const lines = css.split("\n");
  const stackAt = [];
  const stack = [];
  let prelude = "";
  let comment = false;
  lines.forEach((text, i) => {
    stackAt[i + 1] = stack.join(" ");
    for (let c = 0; c < text.length; c++) {
      if (comment) {
        if (text.startsWith("*/", c)) (comment = false), c++;
        continue;
      }
      if (text.startsWith("/*", c)) (comment = true), c++;
      else if (text[c] === "{") stack.push(prelude.replace(/\s+/g, " ").trim()), (prelude = "");
      else if (text[c] === "}") stack.pop(), (prelude = "");
      else if (text[c] === ";") prelude = "";
      else prelude += text[c];
    }
    prelude += " ";
  });
  return stackAt;
}

const ruleOfCss = (reason, replaced) => (replaced || reason !== "property has no token class" ? "css-size" : "css-layout");

function* files(dir, ext) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules" && name !== "e2e" && name !== "dist") yield* files(p, ext);
    } else if (p.endsWith(ext) && !/\.(test|spec)\.tsx?$/.test(p)) yield p;
  }
}

/** All violations of `src` (apps/web/src): `{rule, file, line, key, detail}[]`; `file` relative to `root`; tokens from `tokensRoot`. */
export async function scan(src, root, tokensRoot = root) {
  const tokens = await loadTokens(tokensRoot);
  const out = [];
  const add = (rule, file, line, selector, detail) =>
    out.push({ rule, file, line, key: `${rule} | ${file} | ${selector}`, detail });
  for (const f of files(src, ".tsx")) {
    const text = readFileSync(f, "utf8");
    const file = relative(root, f);
    if (text.includes("<button")) for (const b of findButtons(text, f)) add("button", file, b.line, b.selector, "<button>");
    if (text.includes("<input"))
      for (const d of findDateInputs(text, f)) add("date-field", file, d.line, d.selector, d.selector);
  }
  for (const f of files(src, ".css")) {
    const css = readFileSync(f, "utf8");
    const file = relative(root, f);
    const r = transform(css, tokens);
    const sel = selectorsByLine(css);
    const rows = [
      ...r.replaced.map((x) => ({ ...x, value: x.from, reason: "an exact token exists", replaced: true })),
      ...r.remains,
    ];
    for (const x of rows)
      add(ruleOfCss(x.reason, x.replaced), file, x.line, `${sel[x.line] ?? ""} { ${x.prop}: ${x.value} }`, `${x.prop}: ${x.value}`);
  }
  return out;
}

export const countKeys = (violations) => {
  const m = new Map();
  for (const v of violations) m.set(v.key, (m.get(v.key) ?? 0) + 1);
  return m;
};

/**
 * Compares the violations with the baseline (`{key: count}`).
 * `grew`: more than the baseline (new key or higher count), each with file, line and rule; `shrunk`: fewer.
 */
export function compare(violations, baseline) {
  const grew = [];
  const shrunk = [];
  const have = countKeys(violations);
  for (const [key, n] of have) {
    const allowed = baseline[key] ?? 0;
    if (n > allowed)
      for (const v of violations.filter((x) => x.key === key).slice(allowed))
        grew.push(`${v.file}:${v.line} [${v.rule}] ${RULES[v.rule]} — ${v.detail}`);
  }
  for (const [key, allowed] of Object.entries(baseline)) {
    const n = have.get(key) ?? 0;
    if (n < allowed) shrunk.push({ key, from: allowed, to: n });
  }
  return { grew, shrunk };
}

/** Keys of `next` above `base` (new or a higher count): the baseline must never grow. */
export const growth = (next, base) => Object.entries(next).filter(([k, n]) => n > (base[k] ?? 0)).map(([k]) => k);

/** The baseline after shrinking: the current counts. Refuses (throws) when anything is above the baseline. */
export function shrink(violations, baseline) {
  const { grew } = compare(violations, baseline);
  if (grew.length) throw new Error(`The baseline never grows; fix the new violations first:\n${grew.join("\n")}`);
  return Object.fromEntries([...countKeys(violations)].sort(([a], [b]) => a.localeCompare(b)));
}
