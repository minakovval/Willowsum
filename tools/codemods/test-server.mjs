#!/usr/bin/env node
// Issue #2782: rewrites the hand-built server of an API test to the shared builder apps/api/test/test-server.ts.
// `node tools/codemods/test-server.mjs [--write] [file…]` (default: every test file under apps/api/test and src that
// is not an import test). Dry run by default. An argument is dropped only when it is the builder's own default;
// everything else stays as it is. A file that cannot be converted with certainty is left alone and reported.
// After `--write` run prettier and `eslint --fix` on the changed files.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const SERVICES = {
  createAccountsServices: "accounts",
  createTransactionsServices: "transactions",
  createCategoriesServices: "categories",
  createCategorizationServices: "categorization",
  createTransferMatchingServices: "transferMatching",
  createDuplicateMatchingServices: "duplicateMatching",
  createBudgetServices: "budget",
  createGoalsServices: "goals",
  createRecurringServices: "recurring",
  createCashflowServices: "cashflow",
  createMerchantsServices: "merchants",
  createSavedViewsServices: "savedViews",
  createDebtPayoffServices: "debtPayoff",
  createBulkActionsServices: "bulkActions",
  createHouseholdServices: "household",
  createIdentityServices: "identity",
  createDataErasureServices: "dataErasure",
  createImportSessionsServices: "importSessions",
  createImportRecipesServices: "importRecipes",
};

/** Import tests are changed elsewhere (step 2 of #2782). */
export const isImportTest = (file, source) =>
  /(^|\/)imp[^/]*$/.test(file) || /createImportSessions|createImportedTransactions|import-recipes/.test(source);

const table = (name) => `__D.for("${name}")`;
const FX = `createFxRates({ db: ${table("fx-rates")}, now: __NOW })`;
const CANDIDATES = `createTransferCandidates(${table("transactions")})`;

/** The shared parts of `testParts`: the expression a test builds by hand for each. */
const PARTS = {
  audit: `createAuditLog(${table("audit")})`,
  ledger: `createLedger(${table("ledger")})`,
  keys: `createSpaceKeys(${table("household")}, __AUDIT, localKeyManagement())`,
  liabilities: `createLiabilities(${table("liabilities")}, __AUDIT)`,
  fx: `createFxReporting({ db: ${table("fx-rates")}, now: __NOW })`,
  fxRates: FX,
  totals: `createListTotals({ rates: officialDatedRates(${FX}), now: __NOW })`,
  accountDirectory: `createAccountDirectory(${table("accounts")})`,
  categoryDirectory: `createCategoryDirectory({ db: ${table("categories")}, audit: __AUDIT, newId: randomUUID })`,
  transactionLookup: `createTransactionLookup(${table("transactions")})`,
};

const part = (name) => ({ part: name, source: PARTS[name] });
const own = (source) => ({ part: null, source });
const AUDIT = part("audit");
const NEW_ID = own("randomUUID");
const CLOCK = { part: null, clock: true };
const NONE = own("[]");

/** The required options of every service and their defaults in the builder. */
const DEFAULTS = {
  accounts: {
    walletUsage: NONE,
    pendingPostings: NONE,
    ledger: part("ledger"),
    liabilities: part("liabilities"),
    keys: part("keys"),
    fx: part("fx"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  transactions: {
    accounts: part("accountDirectory"),
    ledger: part("ledger"),
    totals: part("totals"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  categories: { audit: AUDIT, clock: CLOCK, newId: NEW_ID, usage: NONE },
  categorization: {
    transactions: part("transactionLookup"),
    categories: part("categoryDirectory"),
    audit: AUDIT,
  },
  transferMatching: {
    candidates: own(CANDIDATES),
    rates: own(`(requests) => ${FX}.rates(requests)`),
  },
  duplicateMatching: { candidates: own(`createDuplicateCandidates(${table("transactions")})`) },
  budget: {
    planEnabled: own("async () => true"),
    categories: part("categoryDirectory"),
    accounts: own(`createAccountList(${table("accounts")})`),
    transactions: own(`createBudgetTransactions(${table("transactions")})`),
    categorization: own(`createTransactionCategories(${table("categorization")})`),
    fx: part("fx"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  goals: {
    accounts: part("accountDirectory"),
    ledger: part("ledger"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  recurring: {
    history: own(`createTransactionHistory(${table("transactions")})`),
    merchants: own(`createMerchantDirectory(${table("merchants")})`),
    accounts: part("accountDirectory"),
    categories: part("categoryDirectory"),
    transactionCategories: own(`createTransactionCategories(${table("categorization")})`),
    fx: part("fx"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  cashflow: {
    categories: part("categoryDirectory"),
    budgetAccounts: own(
      `createBudgetAccounts(${table("budget")}, createAccountList(${table("accounts")}))`,
    ),
    transactions: own(`createBudgetTransactions(${table("transactions")})`),
    categorization: own(`createTransactionCategories(${table("categorization")})`),
    transfers: own(
      `createTransferProposalSides({ candidates: ${CANDIDATES}, rates: (requests) => ${FX}.rates(requests) })`,
    ),
    fx: part("fx"),
    movements: own(`createCashflowMovements(${table("transactions")})`),
    goals: own(`({ ...createGoalFlows(${table("goals")}), ...createGoalSpends(${table("goals")}) })`),
    credit: own(`createCreditAccounts(${table("accounts")})`),
    liabilities: part("liabilities"),
    ledger: part("ledger"),
    clock: CLOCK,
  },
  merchants: { transactions: own(`createTransactionTexts(${table("transactions")})`), audit: AUDIT },
  savedViews: { audit: AUDIT, newId: NEW_ID },
  debtPayoff: {
    accounts: own(`createCreditAccounts(${table("accounts")})`),
    liabilities: part("liabilities"),
    ledger: part("ledger"),
    fx: part("fx"),
    audit: AUDIT,
    clock: CLOCK,
    newId: NEW_ID,
  },
  bulkActions: { audit: AUDIT, clock: CLOCK, newId: NEW_ID },
  household: { audit: AUDIT },
  identity: {
    captcha: own("syntheticCaptchaVerifier()"),
    breaches: own("syntheticBreachedPasswords()"),
    audit: AUDIT,
    webOrigin: own('"http://localhost:5173"'),
  },
  importSessions: { audit: AUDIT, clock: CLOCK, newId: NEW_ID },
  importRecipes: { keys: part("keys"), audit: AUDIT, clock: CLOCK, newId: NEW_ID },
  dataErasure: {},
};

class Unsure extends Error {}

function parse(source) {
  const file = "/codemod/test.ts";
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host = {
    getSourceFile: (f) => (f === file ? sf : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/codemod",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => f === file,
    readFile: () => undefined,
  };
  const program = ts.createProgram([file], { noLib: true, noResolve: true }, host);
  const checker = program.getTypeChecker();
  if (program.getSyntacticDiagnostics(sf).length) throw new Unsure("syntax error");
  return { sf, checker };
}

const walkTree = (node, visit) => {
  visit(node);
  ts.forEachChild(node, (c) => walkTree(c, visit));
};

/** Every variable of the file: its values (initializer, assignments), references and whether it is mutated. */
function analyse(source) {
  const { sf, checker } = parse(source);
  const vars = new Map();
  const symbolOf = (id) =>
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
  walkTree(sf, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      vars.set(checker.getSymbolAtLocation(n.name), {
        name: n.name.text,
        declaration: n,
        values: n.initializer ? [n.initializer] : [],
        assignments: [],
        refs: [],
        mutated: false,
      });
    }
  });
  walkTree(sf, (n) => {
    if (!ts.isIdentifier(n)) return;
    const v = vars.get(symbolOf(n));
    if (!v || v.declaration.name === n) return;
    const p = n.parent;
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      v.values.push(p.right);
      v.assignments.push(p);
      return;
    }
    v.refs.push(n);
    // `spyOn(x, …)` and `x.y = …`: the test changes this very object.
    if (ts.isCallExpression(p) && /spyOn$/.test(p.expression.getText()) && p.arguments[0] === n)
      v.mutated = true;
    if (
      ts.isPropertyAccessExpression(p) &&
      p.expression === n &&
      ts.isBinaryExpression(p.parent) &&
      p.parent.left === p &&
      p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      v.mutated = true;
  });
  return { sf, checker, vars, symbolOf, source };
}

const unwrap = (n) => {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isSatisfiesExpression?.(n)
  )
    n = n.expression;
  return n;
};

/**
 * The canonical form of an expression: variables with one value are replaced by it, so that two ways of writing the
 * same thing read alike. `free` replaces the placeholders of a default's source.
 */
function canon(file, node, free = {}, seen = new Set(), params = new Map()) {
  const next = (n, p = params) => canon(file, n, free, seen, p);
  node = unwrap(node);
  if (ts.isIdentifier(node)) {
    const alias = file.known?.get(file.symbolOf(node));
    if (alias) return alias;
    if (params.has(node.text)) return params.get(node.text);
    if (Object.hasOwn(free, node.text)) return free[node.text];
    const symbol = file.symbolOf(node);
    const v = file.vars.get(symbol);
    if (v) {
      if (node.text !== "db" && v.values.length === 1 && !v.mutated && !seen.has(symbol)) {
        const value = unwrap(v.values[0]);
        if (!ts.isAwaitExpression(value)) return canon(file, value, free, new Set([...seen, symbol]), params);
      }
      return `${node.text}#${v.declaration.pos}`;
    }
    const d = symbol?.declarations?.[0];
    return d && ts.isParameter(d) ? `${node.text}#${d.pos}` : node.text;
  }
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  if (ts.isPropertyAccessExpression(node)) {
    const object = next(node.expression);
    if (node.name.text === "now" && object.startsWith("{now:") && object.endsWith("}"))
      return object.slice(5, -1);
    return `${object}.${node.name.text}`;
  }
  if (ts.isCallExpression(node))
    return `${next(node.expression)}(${node.arguments.map((a) => next(a)).join(",")})`;
  if (ts.isArrayLiteralExpression(node)) return `[${node.elements.map((e) => next(e)).join(",")}]`;
  if (ts.isObjectLiteralExpression(node)) {
    const props = node.properties.map((p) => {
      if (ts.isShorthandPropertyAssignment(p)) return `${p.name.text}:${next(p.name)}`;
      if (ts.isPropertyAssignment(p)) return `${p.name.getText()}:${next(p.initializer)}`;
      if (ts.isSpreadAssignment(p)) return `...${next(p.expression)}`;
      return p.getText().replace(/\s+/g, "");
    });
    // A spread makes the order of the properties count.
    if (!node.properties.some(ts.isSpreadAssignment)) props.sort();
    return `{${props.join(",")}}`;
  }
  if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
    const inner = new Map(params);
    node.parameters.forEach((p, i) => inner.set(p.name.getText(), `$${params.size + i}`));
    const body = unwrap(node.body);
    // `() => clock.now()` is `clock.now`.
    if (
      !node.parameters.length &&
      ts.isCallExpression(body) &&
      !body.arguments.length &&
      ts.isPropertyAccessExpression(body.expression) &&
      body.expression.name.text === "now"
    )
      return next(body.expression);
    const modifiers = node.modifiers?.map((m) => m.getText()).join(" ") ?? "";
    const names = node.parameters.map((_, i) => `$${params.size + i}`).join(",");
    return `${modifiers}(${names})=>${next(body, inner)}`;
  }
  return node.getText().replace(/\s+/g, " ");
}

/** The canonical form of a default: its source parsed, placeholders replaced. */
function canonDefault(source, free) {
  const file = analyse(`const __value = ${source};`);
  let value;
  walkTree(file.sf, (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === "__value") value = n.initializer;
  });
  return canon(file, value, free);
}

const propName = (p) =>
  ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p) ? p.name.getText() : null;
const propValue = (p) => (ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer);
const inside = (node, ranges) => ranges.some((r) => node.getStart() >= r[0] && node.getEnd() <= r[1]);
const rangeOf = (n) => [n.getStart(), n.getEnd()];

/** True when every identifier of the expression is declared where `at` can see it, and set before it. */
function visible(file, node, at) {
  let ok = true;
  walkTree(node, (n) => {
    if (!ok || !ts.isIdentifier(n)) return;
    const p = n.parent;
    if ((ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n))
      return;
    const d = file.symbolOf(n)?.declarations?.[0];
    if (!d || ts.isImportSpecifier(d) || ts.isFunctionDeclaration(d)) return;
    if (d.getStart() >= node.getStart() && d.getEnd() <= node.getEnd()) return;
    let scope = d.parent;
    while (scope && !ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope))
      scope = scope.parent;
    if (!(at.getStart() >= scope.getStart() && at.getEnd() <= scope.getEnd())) ok = false;
    const v = file.vars.get(file.symbolOf(n));
    if (!v) return;
    let fn = at.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const sets = [...(v.declaration.initializer ? [v.declaration] : []), ...v.assignments];
    for (const set of sets)
      if (fn && set.getStart() > fn.getStart() && set.getEnd() < fn.getEnd() && set.getStart() > at.getStart())
        ok = false;
  });
  return ok;
}

/** The statement of the nearest function body that holds the node: `testParts` goes right before it. */
function hostOf(node) {
  for (let n = node; n.parent; n = n.parent)
    if (ts.isBlock(n.parent) && ts.isFunctionLike(n.parent.parent)) return { body: n.parent, statement: n };
  return null;
}

/** The declared type of a part, where a test may annotate its own variable. */
const PART_TYPES = {
  audit: "AuditLog",
  ledger: "Ledger",
  keys: "SpaceKeys",
  liabilities: "Liabilities",
  fx: "FxReporting",
};

/** `testParts` takes the part's full type: a variable declared as something narrower cannot be passed. */
const fits = (v, name) => !v.declaration.type || v.declaration.type.getText() === PART_TYPES[name];

/** `X.for("name")` receivers, as written, by canonical form. */
function receivers(file, node) {
  const found = [];
  walkTree(node, (n) => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "for" &&
      n.arguments.length === 1 &&
      ts.isStringLiteralLike(n.arguments[0])
    )
      found.push({ key: canon(file, n.expression.expression), node: n.expression.expression });
  });
  return found;
}

const mostCommon = (items, key) => {
  const count = new Map();
  for (const i of items) count.set(key(i), (count.get(key(i)) ?? 0) + 1);
  const best = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  return items.find((i) => key(i) === best);
};

/** The primary database of the file as `testParts`/`testServer` take it, or null. */
function database(found) {
  const direct = found.filter((r) => r.node.getText().endsWith(".databases"));
  const chosen = mostCommon(direct.length ? direct : found, (r) => r.key);
  if (!chosen) return null;
  const text = chosen.node.getText();
  const match = /^([A-Za-z_$][\w$]*)\.databases$/.exec(text);
  return {
    key: chosen.key,
    node: chosen.node,
    arg: match ? match[1] : text === "databases" ? "{ databases }" : `{ databases: ${text} }`,
  };
}

/** The clock of the file: its canonical «now» and how `testParts` takes it. */
function primaryClock(file, calls) {
  const uses = [];
  for (const call of calls)
    walkTree(call, (n) => {
      if (!ts.isPropertyAssignment(n) && !ts.isShorthandPropertyAssignment(n)) return;
      const name = n.name.getText();
      const value = propValue(n);
      if (name === "clock") {
        const text = canon(file, value);
        const key = text.startsWith("{now:") ? text.slice(5, -1) : `${text}.now`;
        uses.push({ key, value: unwrap(value), kind: "clock" });
      } else if (name === "now") uses.push({ key: canon(file, value), value: unwrap(value), kind: "now" });
    });
  if (!uses.length) return null;
  const { key } = mostCommon(uses, (u) => u.key);
  const same = uses.filter((u) => u.key === key);
  const object = same.find((u) => u.kind === "clock" && ts.isIdentifier(u.value));
  if (object) {
    const name = object.value.text;
    return { key, node: object.value, option: name === "clock" ? "clock" : `clock: ${name}` };
  }
  const literal = same.find((u) => u.kind === "clock" && ts.isObjectLiteralExpression(u.value));
  const now = literal?.value.properties.find((p) => propName(p) === "now");
  const node = now ? propValue(now) : same.find((u) => u.kind === "now")?.value;
  if (!node) return null;
  return { key, node, option: node.getText() === "now" ? "now" : `now: ${node.getText()}` };
}

/** Applies edits `[start, end, text]`, the inner ones first (an outer replacement must be made from their result). */
function apply(source, edits) {
  let out = source;
  for (const [start, end, text] of [...edits].sort((a, b) => b[0] - a[0] || b[1] - a[1]))
    out = out.slice(0, start) + text + out.slice(end);
  return out;
}

/** A property with the comments above it and after it on its line: the test's explanations move with it. */
function withComments(source, node) {
  const comma = /^\s*,/.exec(source.slice(node.getEnd()))?.[0].length ?? 0;
  const comments = [
    ...(ts.getLeadingCommentRanges(source, node.pos) ?? []),
    ...(ts.getTrailingCommentRanges(source, node.getEnd() + comma) ?? []),
  ].map((c) => source.slice(c.pos, c.end));
  return [...comments, node.getText()].join("\n");
}

/** The comments of the properties that are dropped, so that none of the test's explanations is lost. */
const commentsOf = (source, nodes) =>
  nodes.flatMap((n) => {
    const all = withComments(source, n);
    return all === n.getText() ? [] : [all.slice(0, -n.getText().length)];
  });

const serviceCalls = (file) => {
  const calls = [];
  walkTree(file.sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && Object.hasOwn(SERVICES, n.expression.text))
      calls.push(n);
  });
  return calls;
};

/** Pass 1: `create<X>Services(…)` → `parts.<x>(…)`. */
function rewriteServices(source) {
  const file = analyse(source);
  const calls = serviceCalls(file);
  if (!calls.length) return source;
  if (calls.some((c) => calls.some((d) => c !== d && inside(c, [rangeOf(d)]))))
    throw new Unsure("a service inside a service");
  const db = database(receivers(file, file.sf));
  if (!db) throw new Unsure("no database to build the parts on");
  const clock = primaryClock(file, calls);
  const audit = canonDefault(PARTS.audit, { __D: db.key });
  const free = { __D: db.key, __AUDIT: audit, __NOW: clock?.key ?? "__none" };
  const expected = new Map();
  const want = (text) => {
    if (!expected.has(text)) expected.set(text, canonDefault(text, free));
    return expected.get(text);
  };

  // Variables that are a shared part: when the test uses one elsewhere, it goes into `testParts` itself.
  const partOf = new Map();
  file.known = new Map();
  // Twice: a part may be built from a spied one (`createLiabilities(…, audit)`).
  for (let round = 0; round < 2; round++) {
    for (const [symbol, v] of file.vars) {
      if (v.values.length !== 1 || v.name === "db") continue;
      const value = unwrap(v.values[0]);
      const text = canon(file, value, {}, new Set([symbol]));
      const name = Object.keys(PARTS).find((k) => want(PARTS[k]) === text);
      if (!name) continue;
      partOf.set(symbol, name);
      // A part the test spies on stays the same thing for the comparison with a default.
      if (v.mutated) file.known.set(symbol, want(PARTS[name]));
    }
  }

  // What could be dropped: properties equal to the builder's default.
  const drops = [];
  for (const call of calls) {
    const service = SERVICES[call.expression.text];
    const [options] = call.arguments;
    if (!options || !ts.isObjectLiteralExpression(options) || service === "dataErasure") continue;
    const lastSpread = options.properties.reduce((at, p, i) => (ts.isSpreadAssignment(p) ? i : at), -1);
    options.properties.forEach((p, i) => {
      const name = propName(p);
      const rule = name && DEFAULTS[service][name];
      if (!rule || i < lastSpread) return;
      const value = propValue(p);
      if (rule.clock) {
        const text = canon(file, value);
        const now = text.startsWith("{now:") ? text.slice(5, -1) : `${text}.now`;
        if (clock && now === clock.key) drops.push({ call, property: p, value, part: null });
      } else if (canon(file, value) === want(rule.source))
        drops.push({ call, property: p, value, part: rule.part });
    });
  }

  const hosts = new Map();
  for (const call of calls) {
    const host = hostOf(call);
    if (!host) throw new Unsure("a service built at module level");
    const h = hosts.get(host.body) ?? { statement: host.statement, calls: [] };
    if (host.statement.getStart() < h.statement.getStart()) h.statement = host.statement;
    h.calls.push(call);
    hosts.set(host.body, h);
  }

  // Which variables disappear: all their uses are in dropped properties or in other variables that disappear.
  let dropped = [...drops];
  const overrides = new Map();
  for (;;) {
    const ranges = dropped.map((d) => rangeOf(d.property));
    const gone = new Set();
    for (let size = -1; size !== gone.size;) {
      size = gone.size;
      const goneRanges = [...gone].flatMap((s) => file.vars.get(s).values.map(rangeOf));
      for (const [symbol, v] of file.vars)
        if (v.refs.length && v.refs.every((r) => inside(r, [...ranges, ...goneRanges]))) gone.add(symbol);
    }
    const goneRanges = [...gone].flatMap((s) => file.vars.get(s).values.map(rangeOf));
    overrides.clear();
    const refused = new Set();
    for (const [body, h] of hosts) {
      const chosen = new Map();
      const mine = h.calls.flatMap((c) => dropped.filter((d) => d.call === c));
      for (const d of mine) {
        walkTree(d.value, (n) => {
          if (!ts.isIdentifier(n) || (ts.isPropertyAssignment(n.parent) && n.parent.name === n)) return;
          const symbol = file.symbolOf(n);
          const v = file.vars.get(symbol);
          if (!v) return;
          if (v.mutated && !partOf.has(symbol)) refused.add(d);
          const name = partOf.get(symbol);
          if (gone.has(symbol)) return;
          if (!name) {
            // An object the test builds itself and reads elsewhere (a counting CAPTCHA) must stay the one in use.
            const made = v.values.some(
              (x) => ts.isNewExpression(x) || (ts.isCallExpression(x) && !/^Date\./.test(x.getText())),
            );
            const read = v.refs.some((r) => !inside(r, [...ranges, ...goneRanges]));
            if (made && read && !DEFAULTS[SERVICES[d.call.expression.text]][propName(d.property)].clock)
              refused.add(d);
            return;
          }
          // Used elsewhere: the test's own object must stay the one the server works with.
          // A spied object must be the one every service works with.
          const usedElsewhere = v.mutated || v.refs.some((r) => !inside(r, [...ranges, ...goneRanges]));
          if (!usedElsewhere) return;
          const taken = chosen.get(name);
          if ((taken && taken.symbol !== symbol) || !fits(v, name) || !visible(file, n, h.statement)) refused.add(d);
          else chosen.set(name, { symbol, text: n.text });
        });
      }
      overrides.set(body, chosen);
    }
    if (!refused.size) break;
    dropped = dropped.filter((d) => !refused.has(d));
  }

  const taken = new Set();
  walkTree(file.sf, (n) => ts.isIdentifier(n) && taken.add(n.text));
  const partsName = ["parts", "serverParts", "testServerParts"].find((n) => !taken.has(n));
  if (!partsName) throw new Unsure("no free name for the parts");

  const edits = [];
  for (const [body, h] of hosts) {
    if (!visible(file, db.node, h.statement)) throw new Unsure("the database is not visible to the parts");
    const chosen = overrides.get(body);
    const options = [...chosen].map(([name, v]) => (name === v.text ? name : `${name}: ${v.text}`));
    const usesClock = h.calls.some((c) => {
      const service = SERVICES[c.expression.text];
      if (dropped.some((d) => d.call === c && DEFAULTS[service][propName(d.property)].clock)) return true;
      const [arg] = c.arguments;
      const given = new Set(
        arg && ts.isObjectLiteralExpression(arg)
          ? arg.properties
              .filter((p) => !dropped.some((d) => d.property === p))
              .map(propName)
              .filter(Boolean)
          : [],
      );
      // A default the builder will fill in may read the clock.
      return ["fx", "totals", "rates"].some((n) => DEFAULTS[service][n] && !given.has(n));
    });
    if (usesClock) {
      if (!clock) throw new Unsure("no clock for the parts");
      if (!visible(file, clock.node, h.statement)) throw new Unsure("the clock is not visible to the parts");
      options.unshift(clock.option);
    }
    const make = `testParts(${db.arg}${options.length ? `, { ${options.join(", ")} }` : ""})`;
    const inline = h.calls.length === 1;
    if (!inline)
      edits.push([h.statement.getStart(), h.statement.getStart(), `const ${partsName} = ${make};\n`]);
    for (const call of h.calls) {
      const service = SERVICES[call.expression.text];
      const owner = inline ? make : partsName;
      edits.push([call.expression.getStart(), call.expression.getEnd(), `${owner}.${service}`]);
      const [arg] = call.arguments;
      if (!arg || !ts.isObjectLiteralExpression(arg)) continue;
      const gone = dropped.filter((d) => d.call === call).map((d) => d.property);
      if (!gone.length) continue;
      const kept = arg.properties.filter((p) => !gone.includes(p));
      // `bulkActions()` without options is the API process's own wiring, not the service with its defaults.
      if (!kept.length && call.arguments.length === 1 && !/\/[/*]/.test(arg.getText()))
        edits.push([arg.getStart(), arg.getEnd(), service === "bulkActions" ? "{}" : ""]);
      else for (const p of gone) edits.push(removal(source, arg, p));
    }
  }
  return apply(source, edits);
}

/** The edit that takes one property out of an object literal, with its comma and its own line's comment kept. */
function removal(source, object, property) {
  let start = property.getStart();
  let end = property.getEnd();
  const comma = /^\s*,/.exec(source.slice(end));
  if (comma) end += comma[0].length;
  while (/[ \t]/.test(source[start - 1])) start--;
  if (source[start - 1] === "\n" && source[end] === "\n") end++;
  return [start, end, ""];
}

/** Pass 2: `buildServer({ …, api: (a) => mountApi(a, wiring) })` → `testServer(db, wiring, options)`. */
function rewriteServer(source) {
  const file = analyse(source);
  const servers = [];
  walkTree(file.sf, (n) => {
    if (!ts.isCallExpression(n) || n.expression.getText() !== "buildServer") return;
    const [options] = n.arguments;
    if (!options || !ts.isObjectLiteralExpression(options)) return;
    const api = options.properties.find((p) => propName(p) === "api");
    if (!api) return;
    const arrow = ts.isPropertyAssignment(api) && api.initializer;
    if (!arrow || !ts.isArrowFunction(arrow)) return;
    let body = arrow.body;
    if (ts.isBlock(body) && body.statements.length === 1 && ts.isExpressionStatement(body.statements[0]))
      body = body.statements[0].expression;
    if (!ts.isCallExpression(body) || body.expression.getText() !== "mountApi") return;
    servers.push({ call: n, options, api, mount: body });
  });
  if (!servers.length) return source;
  const primary = database(receivers(file, file.sf));
  const edits = [];
  for (const { call, options, api, mount } of servers) {
    const wiring = mount.arguments[1];
    if (!wiring || !ts.isObjectLiteralExpression(wiring)) throw new Unsure("mountApi without a literal wiring");
    const props = wiring.properties;
    const named = new Map(props.map((p) => [propName(p), p]));
    const databases = named.get("databases");
    if (!databases) throw new Unsure("mountApi without databases");
    const value = propValue(databases);
    const match = /^([A-Za-z_$][\w$]*)\.databases$/.exec(value.getText());
    let arg;
    let dropDatabases = true;
    if (match) arg = match[1];
    else if (primary && canon(file, value) === primary.key) arg = primary.arg;
    else if (primary) {
      arg = primary.arg;
      dropDatabases = false;
    } else arg = value.getText() === "databases" ? "{ databases }" : `{ databases: ${value.getText()} }`;

    const spread = props.findIndex(ts.isSpreadAssignment);
    const after = (p) => spread >= 0 && props.indexOf(p) > spread;
    if (spread >= 0 && !(named.has("authenticate") && named.has("allowedOrigins")))
      throw new Unsure("a spread may or may not give authenticate and allowedOrigins");
    const defaults = {
      databases: () => dropDatabases,
      entitlements: (v) => canon(file, v) === '"all-enabled"',
      flags: (v) => ts.isCallExpression(v) && v.getText() === "fakeFlags()",
      authenticate: (v) => v.getText() === "testAuthenticate",
      allowedOrigins: (v) => canon(file, v) === 'new Set(["http://localhost:5173"])'.replace(/\s/g, " ") ||
        isWebOrigins(file, v),
    };
    const gone = props.filter((p) => {
      const test = defaults[propName(p)];
      return test && !after(p) && test(propValue(p));
    });
    const notes = commentsOf(source, gone);
    const kept = props.filter((p) => !gone.includes(p)).map((p) => withComments(source, p));
    for (const name of ["authenticate", "allowedOrigins"])
      if (!named.has(name)) kept.push(`${name}: undefined`);

    const rest = options.properties.filter((p) => {
      if (p === api) return false;
      return !(
        propName(p) === "readiness" && canon(file, propValue(p)) === "async()=>{ready:true}"
      );
    });
    const dropped = options.properties.filter((p) => p !== api && !rest.includes(p));
    notes.push(...commentsOf(source, [api, ...dropped]));
    const parts = [arg];
    if (kept.length || notes.length || rest.length) {
      const list = kept.length ? `${kept.join(",\n")},` : "";
      parts.push(`{ ${notes.join("")}${list} }`);
    }
    if (rest.length) parts.push(`{ ${rest.map((p) => withComments(source, p)).join(",\n")} }`);
    edits.push([call.getStart(), call.getEnd(), `testServer(${parts.join(", ")})`]);
  }
  return apply(source, edits);
}

/** `new Set([WEB])` of the local development origin. */
function isWebOrigins(file, v) {
  if (!ts.isNewExpression(v) || v.expression.getText() !== "Set") return false;
  const [list] = v.arguments ?? [];
  return !!list && canon(file, list) === '["http://localhost:5173"]';
}

/** Names a removed expression may have left unused and that are safe to delete: they only build things. */
const PURE = /^(create[A-Z]\w*|officialDatedRates|localKeyManagement|fakeFlags|householdSpaces|synthetic[A-Z]\w*)$/;
const isPure = (value) => {
  if (!value) return true;
  const v = unwrap(value);
  if (ts.isCallExpression(v)) return PURE.test(v.expression.getText());
  return ts.isObjectLiteralExpression(v) || ts.isArrowFunction(v) || ts.isArrayLiteralExpression(v);
};

/** The whole lines of a node. */
function lines(source, node) {
  let start = node.getStart();
  let end = node.getEnd();
  while (/[ \t]/.test(source[start - 1])) start--;
  while (/[ \t]/.test(source[end])) end++;
  if (source[end] === "\n") end++;
  return [start, end, ""];
}

/** Every identifier that uses `name`, leaving out its declaration and import. */
function uses(sf) {
  const count = new Map();
  walkTree(sf, (n) => {
    if (!ts.isIdentifier(n)) return;
    const p = n.parent;
    if (ts.isImportSpecifier(p) || ts.isImportClause(p)) return;
    if (ts.isVariableDeclaration(p) && p.name === n) return;
    if (ts.isPropertyAccessExpression(p) && p.name === n) return;
    if (ts.isPropertyAssignment(p) && p.name === n) return;
    if (ts.isPropertySignature(p) && p.name === n) return;
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      return;
    count.set(n.text, (count.get(n.text) ?? 0) + 1);
  });
  return count;
}

/** Pass 3: removes the variables and imports that the rewrite left unused. */
function cleanup(source, before) {
  const used = uses(analyse(before).sf);
  for (;;) {
    const file = analyse(source);
    const edits = [];
    for (const v of file.vars.values()) {
      if (v.refs.length || !used.has(v.name)) continue;
      const list = v.declaration.parent;
      const statement = list.parent;
      if (!ts.isVariableStatement(statement) || list.declarations.length !== 1) continue;
      if (statement.modifiers?.length || !v.values.every(isPure)) continue;
      if (v.assignments.some((a) => !ts.isExpressionStatement(a.parent))) continue;
      edits.push(lines(source, statement), ...v.assignments.map((a) => lines(source, a.parent)));
    }
    if (!edits.length) break;
    source = apply(source, edits);
  }
  const file = analyse(source);
  const now = uses(file.sf);
  const edits = [];
  for (const statement of file.sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || clause.name) continue;
    const kept = named.elements.filter((e) => now.has(e.name.text) || !used.has(e.name.text));
    if (kept.length === named.elements.length) continue;
    if (!kept.length) edits.push(lines(source, statement));
    else if (kept.every((e) => e.isTypeOnly)) {
      const names = kept.map((e) => e.getText().replace(/^type\s+/, "")).join(", ");
      const from = statement.moduleSpecifier.getText();
      edits.push([statement.getStart(), statement.getEnd(), `import type { ${names} } from ${from};`]);
    } else edits.push([named.getStart(), named.getEnd(), `{ ${kept.map((e) => e.getText()).join(", ")} }`]);
  }
  return apply(source, edits);
}

/** Adds the import of the builder after the last import. */
function addImport(source, fileName, builder) {
  const names = ["testParts", "testServer"].filter((n) => new RegExp(`\\b${n}\\(`).test(source));
  if (!names.length) return source;
  let from = relative(dirname(fileName), builder).replaceAll("\\", "/");
  if (!from.startsWith(".")) from = `./${from}`;
  const imports = analyse(source).sf.statements.filter(ts.isImportDeclaration);
  const at = imports.length ? imports.at(-1).getEnd() : 0;
  return `${source.slice(0, at)}\nimport { ${names.join(", ")} } from "${from}";${source.slice(at)}`;
}

/** Direct calls the guard (tools/test-guards) does not allow. */
export function directCalls(source) {
  const file = analyse(source);
  const found = serviceCalls(file).map((c) => c.expression.text);
  walkTree(file.sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "mountApi")
      found.push("mountApi");
  });
  return found;
}

/**
 * @returns {{output: string, status: "converted" | "nothing" | "left", reason?: string}}
 */
export function transform(source, fileName = "apps/api/test/x.test.ts", builder = "apps/api/test/test-server.ts") {
  try {
    if (!directCalls(source).length) return { output: source, status: "nothing" };
    if (/\btestParts\b|\btestServer\b/.test(source)) throw new Unsure("already uses the builder's names");
    let output = rewriteServer(rewriteServices(source));
    const left = directCalls(output);
    if (left.length) throw new Unsure(`${[...new Set(left)].join(", ")} outside the known forms`);
    output = addImport(cleanup(output, source), fileName, builder);
    analyse(output);
    return { output, status: "converted" };
  } catch (error) {
    if (!(error instanceof Unsure)) throw error;
    return { output: source, status: "left", reason: error.message };
  }
}

export function* walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") yield* walk(p);
    } else if (p.endsWith(".test.ts")) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const given = args.filter((a) => !a.startsWith("--"));
  const files = given.length ? given : [...walk("apps/api/test"), ...walk("apps/api/src")];
  let converted = 0;
  let left = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (isImportTest(file, source)) continue;
    const r = transform(source, file);
    if (r.status === "converted") {
      converted++;
      if (write) writeFileSync(file, r.output);
      console.log(`converted\t${file}`);
    } else if (r.status === "left") {
      left++;
      console.log(`left\t${file}\t${r.reason}`);
    }
  }
  console.log(`\n${write ? "written" : "dry run"}: ${converted} converted, ${left} left`);
}
