// DS-02: the product name, working name, app address and mark outline are written only in `brand/`. This finds them in
// string, template, regular-expression and JSX text of the code (comments, generated files and the titles of tests are
// not looked at), and in apps/web/index.html outside the generated region.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ALLOWED_TEXT, EXCEPTIONS, PENDING_API } from './exceptions.mjs';
import { loadSource } from './source.mjs';

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const GENERATED = /\.generated\.ts$|^packages\/api-contract\/src\/schema\.ts$/;
const TEST_CALL = /^(?:describe|it|test)(?:\.|$)/;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The folders looked at: apps/*∕src, apps/web/e2e, apps/api/{scripts,test}, packages/*∕src. */
function folders(root) {
  const sources = (top) =>
    existsSync(path.join(root, top))
      ? readdirSync(path.join(root, top), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => `${top}/${e.name}/src`)
      : [];
  return [...sources('apps'), ...sources('packages'), 'apps/web/e2e', 'apps/api/scripts', 'apps/api/test'];
}

function walk(root, dir) {
  if (!existsSync(path.join(root, dir))) return [];
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const file = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : walk(root, file);
    return CODE.test(e.name) && !GENERATED.test(file) ? [file] : [];
  });
}

/** The literal and JSX texts of one source file, with their line numbers; test titles left out. */
export function textsOf(file, code) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found = [];
  const titles = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length > 1) {
      // `it("…")`, `describe.skip("…")`, `it.each(rows)("…")`.
      const callee = ts.isCallExpression(node.expression) ? node.expression.expression : node.expression;
      if (TEST_CALL.test(callee.getText(tree))) titles.add(node.arguments[0]);
    }
    if (titles.has(node)) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isJsxText(node) ||
      ts.isRegularExpressionLiteral(node)
    )
      found.push({ text: node.text, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** What of the brand a text writes down, after the technical identifiers are taken out. */
function matcher(source) {
  const { name, workingName, appHost } = source.brand;
  const names = [...new Set([name, workingName])];
  const banned = new RegExp(names.map(escapeRegExp).join('|'), 'i');
  const host = new RegExp(escapeRegExp(appHost), 'i');
  const outlines = [...new Set(source.shapes.map((s) => s.d))];
  return (text) => {
    // A regular expression writes its dots as `\.`.
    const plain = text.replace(/\\(?=[./-])/g, '');
    if (host.test(plain)) return 'the app address';
    if (outlines.some((d) => plain.replace(/\s+/g, ' ').includes(d))) return 'a path of the mark';
    const rest = ALLOWED_TEXT.reduce((t, { pattern }) => t.replace(pattern, ''), plain);
    return banned.test(rest) ? 'the product name' : undefined;
  };
}

/** `[{ file, line, what }]`; `pendingApi: false` shows what PR B still has to fix. */
export function handwritten(root, { exceptions = EXCEPTIONS, pendingApi = PENDING_API } = {}) {
  const what = matcher(loadSource(root));
  const skipped = new Set([...Object.keys(exceptions), ...pendingApi]);
  const offenders = [];
  for (const file of folders(root).flatMap((d) => walk(root, d))) {
    if (skipped.has(file)) continue;
    const code = readFileSync(path.join(root, file), 'utf8');
    // Parsing is the slow part: a file that holds none of it anywhere, comments included, is not parsed.
    if (!what(code)) continue;
    for (const { text, line } of textsOf(file, code)) {
      const found = what(text);
      if (found) offenders.push({ file, line, what: found });
    }
  }
  const html = 'apps/web/index.html';
  if (!skipped.has(html) && existsSync(path.join(root, html))) {
    const rest = readFileSync(path.join(root, html), 'utf8')
      .replace(/<!-- brand:start[\s\S]*?<!-- brand:end -->/, (m) => m.replace(/[^\n]/g, ''))
      .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));
    rest.split('\n').forEach((text, i) => {
      const found = what(text);
      if (found) offenders.push({ file: html, line: i + 1, what: found });
    });
  }
  return offenders;
}
