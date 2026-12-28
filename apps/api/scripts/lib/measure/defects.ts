/**
 * The fixed defects of today's engine (ENG-12@engine FR 15): `import-corpus/fixed-defects.json`. Each has an invented
 * file and, once the new engine exists, a test of the new engine on it; a defect without one makes the check red. A
 * defect of a path the new engine does not replace says why and names a test of today's engine instead. A test
 * counts only if it runs, so its file is read as code; no symbolic link is followed; every file of `defects/` is of a
 * defect and marked there as invented.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import ts from "typescript";

export interface Defect {
  readonly issue: number;
  readonly title: string;
  /** Of `import-corpus/`: a corpus file or an invented fixture under `defects/`. */
  readonly file: string;
  /** Of a file under `defects/`, which the corpus check does not see (FR 7). */
  readonly origin?: { readonly kind: "invented" };
  /** Of `apps/api/`: the test file and the whole name of its test; absent until the new engine exists. */
  readonly newEngineTest?: TestName;
  /** Why the new engine has no part in it; taken only with `oldEngineTest` and without `newEngineTest`. */
  readonly outsideNewEngine?: string;
  readonly oldEngineTest?: TestName;
}

export interface TestName {
  readonly file: string;
  readonly name: string;
}

export interface DefectCheck {
  readonly problems: readonly string[];
  /** Defects with no test of the new engine yet. */
  readonly waiting: number;
  /** Issues of the defects outside the new engine; absent with none. */
  readonly outside?: readonly number[];
}

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** A plain file below the root, with no symbolic link anywhere on the way down to it. */
function fileIn(root: string, path: unknown): path is string {
  if (!filled(path) || isAbsolute(path)) return false;
  const parts = normalize(path).split(sep);
  if (parts[0] === "..") return false;
  let at = root;
  return parts.every((part, i) => {
    at = join(at, part);
    const found = lstatSync(at, { throwIfNoEntry: false });
    return found !== undefined && (i === parts.length - 1 ? found.isFile() : found.isDirectory());
  });
}

/** Of the corpus: a measured file or an invented fixture, nothing else (FR 7). */
const inCorpus = (root: string, path: unknown): boolean =>
  fileIn(root, path) && ["defects", "files"].includes(normalize(path).split(sep)[0]!);

/** A path that one of the vitest configs of `apps/api` (unit, integration, S3) runs. */
function ran(path: string): boolean {
  const parts = normalize(path).split(sep);
  const [top = "", second] = parts;
  if (parts.some((p) => p === "node_modules" || p.startsWith("."))) return false;
  if (top === "test" && second === "fixtures") return false;
  if (path.endsWith(".it.test.ts")) return ["src", "test"].includes(top);
  if (path.endsWith(".s3.test.ts")) return top === "src";
  return path.endsWith(".test.ts") && ["src", "scripts", "test"].includes(top);
}

const TESTS: ReadonlySet<string> = new Set(["it", "test"]);
const SUITES: ReadonlySet<string> = new Set(["describe", "suite"]);
/** Modifiers under which everything declared still runs; any other one counts as not running. */
const RUNS: ReadonlySet<string> = new Set(["each", "for", "concurrent", "sequential", "shuffle"]);

interface Call {
  readonly base: string;
  readonly modifiers: readonly string[];
  /** The table of `each` or `for`; absent for a tagged one, whose rows are its text. */
  readonly table?: ts.Expression | undefined;
}

/** `it`, `describe.skip`, `test.each(rows)` or ``it.each`a|b` `` as its base name and modifiers. */
function calleeOf(node: ts.Expression): Call | null {
  if (ts.isIdentifier(node)) return { base: node.text, modifiers: [] };
  if (ts.isPropertyAccessExpression(node)) {
    const of = calleeOf(node.expression);
    return of && { ...of, modifiers: [...of.modifiers, node.name.text] };
  }
  if (ts.isTaggedTemplateExpression(node)) return calleeOf(node.tag);
  if (ts.isCallExpression(node)) {
    const of = calleeOf(node.expression);
    return of && { ...of, table: node.arguments[0] };
  }
  return null;
}

const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** Options that leave the test running: written out, and `skip`, `todo`, `fails`, `only` absent or `false`. */
const harmless = (node: ts.Expression): boolean =>
  ts.isNumericLiteral(node) ||
  (ts.isObjectLiteralExpression(node) &&
    node.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        (!["skip", "todo", "fails", "only"].includes(p.name.text) ||
          p.initializer.kind === ts.SyntaxKind.FalseKeyword),
    ));

/** The body skips itself through its context: `ctx.skip()` or a destructured `skip()`. */
function skipsItself(body: ts.ArrowFunction | ts.FunctionExpression): boolean {
  const context = new Set<string>();
  for (const { name } of body.parameters)
    if (ts.isIdentifier(name)) context.add(`${name.text}.skip`);
    else if (ts.isObjectBindingPattern(name))
      for (const e of name.elements)
        if ((e.propertyName ?? e.name).getText() === "skip") context.add(e.name.getText());
  const visit = (node: ts.Node): true | undefined =>
    (ts.isCallExpression(node) && context.has(node.expression.getText().replaceAll("?.", "."))) ||
    ts.forEachChild(node, visit)
      ? true
      : undefined;
  return visit(body.body) === true;
}

/** A table with no row: `[]`, spreads of empty ones, or a name the file gives such a value. */
function noRows(node: ts.Expression, seen = new Set<string>()): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
    return noRows(node.expression, seen);
  if (ts.isArrayLiteralExpression(node))
    return node.elements.every((e) => ts.isSpreadElement(e) && noRows(e.expression, seen));
  if (!ts.isIdentifier(node) || seen.has(node.text)) return false;
  seen.add(node.text);
  const declared = (at: ts.Node): true | undefined =>
    (ts.isVariableDeclaration(at) &&
      at.name.getText() === node.text &&
      at.initializer !== undefined &&
      noRows(at.initializer, seen)) ||
    ts.forEachChild(at, declared)
      ? true
      : undefined;
  return declared(node.getSourceFile()) === true;
}

/** A `return` of the suite itself, not of a function in it: what follows may not be declared. */
const mayReturn = (node: ts.Node): boolean =>
  ts.isReturnStatement(node) ||
  (!ts.isFunctionLike(node) && ts.forEachChild(node, (child) => mayReturn(child) || undefined) === true);

/** The `it` or `test` of this call runs, and so does a suite: its modifiers, table, callback and options allow it. */
function running(call: ts.CallExpression, { modifiers, table }: Call): ts.FunctionLikeDeclaration | null {
  if (!modifiers.every((m) => RUNS.has(m))) return null;
  const parametrised = modifiers.includes("each") || modifiers.includes("for");
  // `it.each("name", fn)` declares nothing, and an empty table no test.
  const tagged = ts.isTaggedTemplateExpression(call.expression);
  if (parametrised && !tagged && table === undefined) return null;
  if (table && noRows(table)) return null;
  const rest = call.arguments.slice(1);
  const body = rest.find(isFunction);
  return body && rest.every((a) => a === body || harmless(a)) ? body : null;
}

const onlyOption = (node: ts.Expression): boolean =>
  ts.isObjectLiteralExpression(node) &&
  node.properties.some(
    (p) =>
      p.name?.getText() === "only" &&
      !(ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.FalseKeyword),
  );

/** An `.only`, or `{ only: true }`, anywhere in the file leaves every other test out. */
function hasOnly(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const base = calleeOf(node.expression)?.base ?? "";
    if ((TESTS.has(base) || SUITES.has(base)) && node.arguments.some(onlyOption)) return true;
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === "only") {
    const base = calleeOf(node.expression)?.base ?? "";
    if (TESTS.has(base) || SUITES.has(base)) return true;
  }
  return ts.forEachChild(node, (child) => hasOnly(child) || undefined) === true;
}

/**
 * The file declares a test of that very title that runs: at the top of the file or of a running suite. A test made by a
 * helper, a loop or a condition is not seen, so it does not count.
 */
function declares(source: string, name: string): boolean {
  const file = ts.createSourceFile("t.test.ts", source, ts.ScriptTarget.Latest, true);
  if (hasOnly(file)) return false;
  const found = (node: ts.Node): boolean => {
    const expression = ts.isExpressionStatement(node) ? node.expression : node;
    if (!ts.isCallExpression(expression)) return false;
    const call = calleeOf(expression.expression);
    if (call === null || !(TESTS.has(call.base) || SUITES.has(call.base))) return false;
    const body = running(expression, call);
    if (body === null) return false;
    if (SUITES.has(call.base)) {
      const inner = body.body!;
      if (!ts.isBlock(inner)) return found(inner);
      const stop = inner.statements.findIndex(mayReturn);
      return inner.statements.slice(0, stop < 0 ? undefined : stop).some(found);
    }
    const [title] = expression.arguments;
    return (
      title !== undefined &&
      ts.isStringLiteralLike(title) &&
      title.text === name &&
      !skipsItself(body as ts.ArrowFunction)
    );
  };
  return file.statements.some(found);
}

/**
 * The files of `defects/` are outside the corpus check: each must be a plain file that some defect uses, and every defect
 * that uses it must mark it as invented.
 */
export function fixtureProblems(list: unknown, corpus: string): string[] {
  const entries = (Array.isArray(list) ? list : []) as readonly (Partial<Defect> | null)[];
  const walk = (folder: string): string[] => {
    const found = lstatSync(join(corpus, folder), { throwIfNoEntry: false });
    if (found === undefined) return [];
    if (found.isSymbolicLink()) return [`${folder}: a symbolic link`];
    if (found.isDirectory())
      return readdirSync(join(corpus, folder))
        .sort()
        .flatMap((name) => walk(`${folder}/${name}`));
    const uses = entries.filter((e) => filled(e?.file) && normalize(e.file) === normalize(folder));
    if (uses.length === 0) return [`${folder}: no defect uses it`];
    return uses.every((e) => e!.origin?.kind === "invented") ? [] : [`${folder}: not marked as invented`];
  };
  return walk("defects");
}

/** The listed test is a file vitest runs and declares a running test of that title. */
const testExists = (api: string, test: TestName | undefined): boolean =>
  fileIn(api, test?.file) &&
  ran(test!.file) &&
  filled(test!.name) &&
  declares(readFileSync(join(api, test!.file), "utf8"), test!.name);

export function checkDefects(
  list: unknown,
  roots: { readonly corpus: string; readonly api: string },
  newEngine: boolean,
): DefectCheck {
  if (!Array.isArray(list)) return { problems: ["the defect list is not an array"], waiting: 0 };
  const problems: string[] = [];
  const seen = new Set<number>();
  let waiting = 0;
  const outside: number[] = [];
  for (const [i, entry] of list.entries()) {
    const { issue, title, file, newEngineTest, outsideNewEngine, oldEngineTest } = (entry ??
      {}) as Partial<Defect>;
    if (!Number.isInteger(issue) || !filled(title)) {
      problems.push(`defect list, entry ${i + 1}: no issue number or no title`);
      continue;
    }
    const defect = `defect #${issue} «${title}»`;
    if (seen.has(issue!)) problems.push(`${defect}: the issue is listed twice`);
    seen.add(issue!);
    if (!inCorpus(roots.corpus, file)) problems.push(`${defect}: its file does not exist`);
    if (outsideNewEngine !== undefined) {
      if (!filled(outsideNewEngine)) problems.push(`${defect}: no reason why it is outside the new engine`);
      else if (newEngineTest !== undefined)
        problems.push(`${defect}: both outside the new engine and tested by it`);
      else if (!testExists(roots.api, oldEngineTest))
        problems.push(`${defect}: its test of today's engine does not exist`);
      else outside.push(issue!);
      continue;
    }
    if (newEngineTest === undefined) {
      waiting++;
      if (newEngine) problems.push(`${defect}: no test of the new engine`);
      continue;
    }
    if (!testExists(roots.api, newEngineTest))
      problems.push(`${defect}: its test of the new engine does not exist`);
  }
  return { problems, waiting, ...(outside.length > 0 ? { outside } : {}) };
}
