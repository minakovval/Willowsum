import { isCurrencyCode } from "@willowsum/domain-kernel";
import {
  IN_VALUES,
  OUT_VALUES,
  ROLES,
  type ColumnAnalysis,
  type Decision,
  type Role,
  type SignMode,
  type StatementAnalysis,
} from "./analysis.ts";
import { normalizeHeaderCell, preambleRows } from "./format.ts";
import { compilePattern, type SafePattern } from "./safe-pattern.ts";
import {
  dateCell,
  dateFormatLabel,
  holdsNoSum,
  numberCell,
  numberFormatLabel,
  readNumber,
  type DateCell,
  type DateOrder,
  type DecimalSeparator,
  type ThousandsSeparator,
} from "./values.ts";

/**
 * The recipe's overrides of the engine's decisions (IMP-06@PoC FR 4–6; rows and columns from 1, as in the recipe).
 * import-recipes maps its `Recipe` to these plain rules (`rulesOf`); the patterns are compiled and matched here, in
 * the parse worker only. An override is applied right after the stage it belongs to and only where it differs from
 * the engine's reading; a rule that equals an uncertain guess clears the guess's flags (FR 4). A rule that cannot be
 * applied is reported as a warning and skipped (FR 6), never an error. Pure: no clock, no randomness (FR 9).
 */
export interface ParseRules {
  readonly columns?:
    | readonly { readonly column: number; readonly role: string; readonly header?: string | undefined }[]
    | undefined;
  readonly dates?:
    | {
        readonly order?: DateOrder | undefined;
        readonly format?: string | undefined;
        readonly baseYear?: number;
      }
    | undefined;
  readonly numbers?: {
    readonly decimalSeparator?: DecimalSeparator | undefined;
    readonly thousandsSeparator?: ThousandsSeparator | undefined;
    readonly ambiguousIntegers?: "thousands" | "decimals" | undefined;
  };
  readonly sign?: {
    readonly mode: string;
    readonly column?: number | undefined;
    readonly outValues?: readonly string[] | undefined;
    readonly inValues?: readonly string[] | undefined;
  };
  readonly currency?: {
    readonly mode: string;
    readonly column?: number | undefined;
    readonly code?: string | undefined;
    readonly pattern?: string | undefined;
  };
  readonly file?:
    { readonly footerRows?: number | undefined; readonly footerPattern?: string | undefined } | undefined;
  readonly filters?: {
    readonly ignoreRows?: readonly string[] | undefined;
    readonly statusColumn?: number | undefined;
    readonly skipStatuses?: readonly string[] | undefined;
    readonly skipZeroAmounts?: boolean | undefined;
  };
  readonly extract?: readonly {
    readonly column: number;
    readonly pattern: string;
    readonly group: number;
    readonly target: string;
  }[];
  /** The format fingerprint the recipe was made for; null or absent — «unknown» (FR 6). */
  readonly expectedFingerprint?: string | null | undefined;
}

export const RULE_GROUPS = [
  "file",
  "columns",
  "dates",
  "numbers",
  "sign",
  "currency",
  "filters",
  "extract",
] as const;
export type RuleGroup = (typeof RULE_GROUPS)[number];

export const RULE_WARNINGS = [
  "header-mismatch",
  "column-out-of-range",
  "header-row-not-found",
  "pattern-unusable",
  "indicator-unrecognized",
] as const;
export type RuleWarningCode = (typeof RULE_WARNINGS)[number];

/** FR 6: a rule that cannot be applied, with the recipe's field path (FR 14). */
export interface RuleWarning {
  readonly code: RuleWarningCode;
  readonly path: string;
}

/** FR 5: a row the recipe left out of the events, kept in the result. Rows from 1. */
export interface RowNote {
  readonly row: number;
  readonly note: "skipped-by-recipe" | "filtered-by-recipe";
}

/** FR 6: what the recipe did to the reading. */
export interface RecipeReport {
  readonly format: "match" | "changed" | "unknown";
  readonly changed: readonly RuleGroup[];
  readonly warnings: readonly RuleWarning[];
  readonly notes: readonly RowNote[];
}

/** IMP-09@main-flows FR 2: the recipe's roles that name the person's own columns (no engine role). */
export const RECIPE_USER_ROLES = ["category", "subcategory", "transfer-flag", "note", "tags"] as const;

/** What the rules add to the events' options (the stages after the analysis). */
export interface RuleStatement {
  readonly signValues?: { readonly out: readonly string[]; readonly in: readonly string[] };
  readonly fixedCurrency?: string;
  /** IMP-09@main-flows FR 2: the columns the recipe gave the person's own roles (category, note…); read as printed. */
  readonly userCells?: readonly { readonly column: number; readonly role: string }[];
}

const filled = (row: readonly string[]): boolean => row.some((c) => c.trim() !== "");
const dataFrom = (headerRow: number | null, firstRow: number): number =>
  headerRow === null ? firstRow : headerRow + 1;

function compiled(source: string, path: string, warnings: RuleWarning[]): SafePattern | null {
  const c = compilePattern(source);
  if (c.ok) return c.pattern;
  warnings.push({ code: "pattern-unusable", path });
  return null;
}

/**
 * IMP-10@PoC FR 11: a table that does not start in column A (a title block or a margin to its left). Recipe columns are
 * numbered from the sheet's column A; when the first rule expects a header but its column is empty in the header row and
 * the table's first header cell lies further right, every column of the rules moves by that distance — only when more of
 * the rules' headers match the header row after the move than before it. Any other recipe is returned as it was.
 */
export function alignToTable(rules: ParseRules, headerCells: readonly string[]): ParseRules {
  const first = rules.columns?.reduce<(typeof rules.columns)[number] | null>(
    (m, r) => (m === null || r.column < m.column ? r : m),
    null,
  );
  if (!first || first.header === undefined || (headerCells[first.column - 1] ?? "").trim() !== "")
    return rules;
  const left = headerCells.findIndex((c) => c.trim() !== "");
  const shift = left + 1 - first.column;
  if (left < 0 || shift <= 0) return rules;
  // Only when the recipe's headers stand further right in this file: an empty first header cell alone (an index column
  // with no header, a header the bank left out) is no table offset, and moving the columns there would misread every row.
  const matches = (by: number) =>
    (rules.columns ?? []).filter(
      (r) =>
        r.header !== undefined &&
        normalizeHeaderCell(r.header) !== "" &&
        normalizeHeaderCell(r.header) === normalizeHeaderCell(headerCells[r.column - 1 + by] ?? ""),
    ).length;
  if (matches(shift) <= matches(0)) return rules;
  const by = (c: number | undefined) => (c === undefined ? undefined : c + shift);
  return {
    ...rules,
    ...(rules.columns ? { columns: rules.columns.map((r) => ({ ...r, column: r.column + shift })) } : {}),
    ...(rules.sign?.column !== undefined ? { sign: { ...rules.sign, column: by(rules.sign.column) } } : {}),
    ...(rules.currency?.column !== undefined
      ? { currency: { ...rules.currency, column: by(rules.currency.column) } }
      : {}),
    ...(rules.filters?.statusColumn !== undefined
      ? { filters: { ...rules.filters, statusColumn: by(rules.filters.statusColumn) } }
      : {}),
    ...(rules.extract ? { extract: rules.extract.map((e) => ({ ...e, column: e.column + shift })) } : {}),
  };
}

/** The rows the recipe leaves out before the analysis: skipped rows, the footer, the filters. Rows are 0-based. */
export function ruleRows(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  rules: ParseRules | undefined,
): {
  readonly excluded: ReadonlySet<number>;
  readonly notes: readonly RowNote[];
  readonly warnings: readonly RuleWarning[];
} {
  const excluded = new Set<number>();
  const notes: RowNote[] = [];
  const warnings: RuleWarning[] = [];
  const note = (i: number, kind: RowNote["note"]) => {
    if (excluded.has(i)) return;
    excluded.add(i);
    notes.push({ row: i + 1, note: kind });
  };
  // FR 5, EC3: the rows before the table that the recipe skips stay in the result as notes.
  for (let i = 0; i < Math.min(firstRow, rows.length); i++)
    if (filled(rows[i]!)) note(i, "skipped-by-recipe");
  const from = dataFrom(headerRow, firstRow);
  if (rules?.file?.footerPattern !== undefined) {
    const p = compiled(rules.file.footerPattern, "file.footerPattern", warnings);
    if (p)
      for (let i = from; i < rows.length; i++)
        if (filled(rows[i]!) && rows[i]!.some((c) => p.match(c) !== null)) note(i, "skipped-by-recipe");
  }
  if (rules?.file?.footerRows) {
    let left = rules.file.footerRows;
    for (let i = rows.length - 1; i >= from && left > 0; i--)
      if (filled(rows[i]!)) {
        note(i, "skipped-by-recipe");
        left--;
      }
  }
  const filters = rules?.filters;
  if (filters) {
    const patterns = (filters.ignoreRows ?? []).map((s, k) =>
      compiled(s, `filters.ignoreRows[${k}]`, warnings),
    );
    const skip = new Set((filters.skipStatuses ?? []).map((s) => s.trim().toLowerCase()));
    for (let i = from; i < rows.length; i++) {
      const row = rows[i]!;
      if (!filled(row)) continue;
      const status = filters.statusColumn ? (row[filters.statusColumn - 1] ?? "").trim().toLowerCase() : "";
      if (
        patterns.some((p) => p && row.some((c) => c.trim() !== "" && p.match(c) !== null)) ||
        (status !== "" && skip.has(status))
      )
        note(i, "filtered-by-recipe");
    }
  }
  return { excluded, notes, warnings };
}

/**
 * Rows of a zero amount (`filters.skipZeroAmounts`), 0-based, over the analysed table. A row with a sum that did not
 * read is no zero row (#2287): it stays, unread.
 */
export function zeroAmountRows(
  rows: readonly (readonly string[])[],
  from: number,
  analysis: StatementAnalysis,
  skip: ReadonlySet<number>,
): ReadonlySet<number> {
  const decimal = analysis.numbers?.chosen.value.decimalSeparator ?? ",";
  const columns = analysis.columns
    .filter((c) => ["amount", "debit", "credit"].includes(c.role.chosen.value))
    .map((c) => c.column);
  const out = new Set<number>();
  if (columns.length === 0) return out;
  for (let i = from; i < rows.length; i++) {
    if (skip.has(i) || !filled(rows[i]!)) continue;
    const zero = columns.map((c) => {
      const cell = rows[i]![c - 1] ?? "";
      const n = numberCell(cell);
      const r = n ? readNumber(n, decimal) : null;
      if (r === null && !holdsNoSum(cell)) return false;
      return r === null ? null : /^-?0+(\.0*)?$/.test(r.value);
    });
    if (zero.some((v) => v !== null) && zero.every((v) => v === null || v)) out.add(i);
  }
  return out;
}

const ruled = <V>(value: V, label: string, column?: number): Decision<V> => ({
  chosen: { value, label, score: 1, examples: [] },
  alternatives: [],
  evidence: [{ code: "recipe-rule", ...(column ? { column } : {}) }],
  flags: [],
});

/** «DD.MM.YYYY» → the order its day, month and year tokens come in. */
export function orderOfFormat(format: string): DateOrder | null {
  const tokens = [...format.matchAll(/YYYY|YY|MM|M|DD|D/g)].map((m) => m[0][0]);
  const order = tokens.map((t) => (t === "D" ? "d" : t === "M" ? "m" : "y")).join("");
  return order === "dmy" || order === "mdy" || order === "ymd" ? order : null;
}

/** The indicator values of the rules over the engine's defaults. */
export function signValuesOf(rules: ParseRules["sign"]): RuleStatement["signValues"] | undefined {
  if (!rules || rules.mode !== "indicator" || (!rules.outValues && !rules.inValues)) return undefined;
  return {
    out: (rules.outValues ?? [...OUT_VALUES]).map((v) => v.trim().toLowerCase()),
    in: (rules.inValues ?? [...IN_VALUES]).map((v) => v.trim().toLowerCase()),
  };
}

/**
 * The engine's analysis with the recipe's overrides (FR 4) — columns, dates, numbers, sign, currency — the groups that
 * changed something, and the warnings of rules that do not fit the file (FR 6). Unchanged decisions are returned as
 * they were, so a recipe made of the analysis gives the analysis back (AC1).
 */
export function applyRules(
  analysis: StatementAnalysis,
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  rules: ParseRules,
  about: readonly (readonly string[])[] = preambleRows(rows, firstRow, headerRow),
): {
  analysis: StatementAnalysis;
  changed: ReadonlySet<RuleGroup>;
  warnings: readonly RuleWarning[];
  statement: RuleStatement;
} {
  const changed = new Set<RuleGroup>();
  const warnings: RuleWarning[] = [];
  const statement: {
    signValues?: NonNullable<RuleStatement["signValues"]>;
    fixedCurrency?: string;
    userCells?: NonNullable<RuleStatement["userCells"]>;
  } = {};
  const userCells: { column: number; role: string }[] = [];
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const headerCells = headerRow === null ? [] : (rows[headerRow] ?? []);
  const from = dataFrom(headerRow, firstRow);
  let columns: ColumnAnalysis[] = [...analysis.columns];

  const setRole = (column: number, role: Role, group: RuleGroup): void => {
    const at = columns.findIndex((c) => c.column === column);
    if (at >= 0 && columns[at]!.role.chosen.value === role) return;
    const entry: ColumnAnalysis = {
      column,
      header: at >= 0 ? columns[at]!.header : (headerCells[column - 1] ?? "").trim() || null,
      role: ruled(role, "recipe", column),
    };
    if (at >= 0) columns[at] = entry;
    else columns = [...columns, entry].sort((a, b) => a.column - b.column);
    changed.add(group);
  };

  const given = rules.columns ?? [];
  given.forEach((rule, i) => {
    if (rule.column < 1 || rule.column > width) {
      warnings.push({ code: "column-out-of-range", path: `columns[${i}].column` });
      return;
    }
    if ((RECIPE_USER_ROLES as readonly string[]).includes(rule.role)) {
      // The column is no figure or text of the engine's: it is ignored there and its cells are the row's own fields.
      userCells.push({ column: rule.column, role: rule.role });
      setRole(rule.column, "ignore", "columns");
      return;
    }
    if (!(ROLES as readonly string[]).includes(rule.role)) return;
    const role = rule.role as Role;
    const printed = headerCells[rule.column - 1] ?? "";
    if (rule.header !== undefined && normalizeHeaderCell(rule.header) !== normalizeHeaderCell(printed))
      warnings.push({ code: "header-mismatch", path: `columns[${i}].header` });
    // A role the engine reads from one column only is not left on another one.
    if (role !== "description" && role !== "ignore")
      for (const c of [...columns])
        if (
          c.column !== rule.column &&
          c.role.chosen.value === role &&
          !given.some((r) => r.column === c.column)
        )
          setRole(c.column, "ignore", "columns");
    setRole(rule.column, role, "columns");
  });
  if (headerRow === null && given.some((r) => r.header !== undefined))
    warnings.push({ code: "header-row-not-found", path: "file.headerRow" });

  if (userCells.length > 0) statement.userCells = userCells;

  const roleColumn = (role: Role) => columns.find((c) => c.role.chosen.value === role)?.column ?? 0;
  const sample = (column: number): string[] =>
    rows
      .slice(from)
      .flatMap((r) => (column > 0 && (r[column - 1] ?? "").trim() !== "" ? [r[column - 1]!] : []));

  let { dates, numbers, sign, currency } = analysis;

  // Dates (FR 1 «формат або порядок»).
  const order = rules.dates?.order ?? (rules.dates?.format ? orderOfFormat(rules.dates.format) : null);
  if (order && dates) {
    if (dates.chosen.value.order !== order) {
      const cells = sample(roleColumn("date")).flatMap(
        (c) => dateCell(c, { compact: true }) ?? [],
      ) as DateCell[];
      const label = cells.length > 0 ? dateFormatLabel(cells, order) : dates.chosen.value.format;
      dates = ruled({ order, format: label }, label);
      changed.add("dates");
    } else if (dates.flags.length > 0) dates = { ...dates, flags: [] };
  }

  // Numbers (FR 1 «десятковий роздільник, роздільник тисяч, тлумачення неоднозначних цілих»).
  const nr = rules.numbers;
  if (nr && numbers && (nr.decimalSeparator || nr.thousandsSeparator || nr.ambiguousIntegers)) {
    const was = numbers.chosen.value;
    let decimal = nr.decimalSeparator ?? was.decimalSeparator;
    let thousands = nr.thousandsSeparator ?? was.thousandsSeparator;
    if (nr.ambiguousIntegers && numbers.flags.includes("ambiguous-integer") && !nr.decimalSeparator) {
      decimal = nr.ambiguousIntegers === "thousands" ? "." : ",";
      if (!nr.thousandsSeparator) thousands = nr.ambiguousIntegers === "thousands" ? "," : "none";
    }
    if (decimal !== was.decimalSeparator || thousands !== was.thousandsSeparator) {
      numbers = ruled(
        { decimalSeparator: decimal, thousandsSeparator: thousands },
        numberFormatLabel(decimal, thousands),
      );
      changed.add("numbers");
    } else if (numbers.flags.length > 0) numbers = { ...numbers, flags: [] };
  }

  // Sign (FR 1 «знак»).
  const sr = rules.sign;
  if (sr && ["as-printed", "invert", "indicator"].includes(sr.mode)) {
    const mode = sr.mode as SignMode;
    const column = mode === "indicator" ? (sr.column ?? 0) : 0;
    if (column > width) warnings.push({ code: "column-out-of-range", path: "sign.column" });
    else {
      const was = sign?.evidence.find((e) => e.code === "indicator-column")?.column ?? 0;
      if (sign?.chosen.value !== mode || (mode === "indicator" && column !== was)) {
        const next = ruled(mode, mode);
        sign =
          column > 0 ? { ...next, evidence: [{ code: "indicator-column", column }, ...next.evidence] } : next;
        changed.add("sign");
      } else if (sign.flags.length > 0) sign = { ...sign, flags: [] };
      const values = signValuesOf(sr);
      if (values) statement.signValues = values;
      if (mode === "indicator" && column > 0) {
        const known = new Set([...(values?.out ?? [...OUT_VALUES]), ...(values?.in ?? [...IN_VALUES])]);
        if (sample(column).some((c) => !known.has(c.trim().toLowerCase())))
          warnings.push({ code: "indicator-unrecognized", path: "sign.column" });
      }
    }
  } else if ((!sr || sr.mode === "auto") && roleColumn("debit") > 0 && roleColumn("credit") > 0) {
    // Debit and credit columns given by the recipe's roles are read as such (FR 1 «дебет, кредит»).
    if (sign?.chosen.value !== "debit-credit") {
      sign = ruled<SignMode>("debit-credit", "debit-credit");
      changed.add("sign");
    }
  }

  // Currency (FR 1 «валюта»).
  const cr = rules.currency;
  // IMP-05@PoC FR 4: the person made the purchase's column the sum and named no currency: it keeps the purchase's
  // currency column, never the charge's.
  const roleOf = (column: number) => analysis.columns.find((c) => c.column === column)?.role.chosen.value;
  const bought = given.some((r) => r.role === "amount" && roleOf(r.column) === "original-amount");
  const code = analysis.columns.find((c) => c.role.chosen.value === "original-currency")?.column;
  const named =
    given.some((r) => r.role === "currency") || ["column", "fixed", "row"].includes(cr?.mode ?? "");
  if (bought && code !== undefined && !named) {
    const charge = roleColumn("currency");
    if (charge > 0) setRole(charge, "ignore", "columns");
    // The person took the purchase's currency column away («ignore»): the currency is asked, not the charge's lent.
    if (given.some((r) => r.column === code && r.role !== "original-currency"))
      currency = { mode: "unknown", code: null, evidence: [{ code: "no-currency" }] };
    else {
      setRole(code, "currency", "columns");
      currency = { mode: "column", code: null, evidence: [{ code: "currency-column", column: code }] };
    }
  }
  if (cr?.mode === "column" && cr.column) {
    if (cr.column > width) warnings.push({ code: "column-out-of-range", path: "currency.column" });
    else {
      setRole(cr.column, "currency", "currency");
      if (currency.mode !== "column")
        currency = { mode: "column", code: null, evidence: [{ code: "currency-column", column: cr.column }] };
    }
  } else if (cr?.mode === "fixed" && cr.code && isCurrencyCode(cr.code)) {
    statement.fixedCurrency = cr.code;
    if (currency.mode !== "file" || currency.code !== cr.code) {
      currency = { mode: "file", code: cr.code, evidence: [{ code: "recipe-rule" }] };
      changed.add("currency");
    }
  } else if (cr?.mode === "row" && cr.pattern !== undefined) {
    const p = compiled(cr.pattern, "currency.pattern", warnings);
    const preamble = about.flat();
    const hit = p ? preamble.map((c) => p.match(c)).find((m) => m !== null) : undefined;
    const code = (hit?.[1] ?? hit?.[0] ?? "").trim().toUpperCase();
    if (isCurrencyCode(code)) {
      statement.fixedCurrency = code;
      currency = { mode: "file", code, evidence: [{ code: "recipe-rule" }] };
      changed.add("currency");
    } else if (p) warnings.push({ code: "pattern-unusable", path: "currency.pattern" });
  }

  return { analysis: { ...analysis, columns, dates, numbers, sign, currency }, changed, warnings, statement };
}

/** FR 1 «витяг полів»: a pattern's group over a column's cell replaces the row's counterparty, reference or description. */
export function applyExtract<
  E extends {
    row: number;
    counterparty: string | null;
    reference: string | null;
    description: string | null;
  },
>(
  events: readonly E[],
  rows: readonly (readonly string[])[],
  rules: ParseRules["extract"],
  textChars: number,
): { events: readonly E[]; changed: boolean; warnings: readonly RuleWarning[] } {
  const warnings: RuleWarning[] = [];
  const patterns = (rules ?? []).map((r, i) => ({
    r,
    p: compiled(r.pattern, `extract[${i}].pattern`, warnings),
  }));
  let changed = false;
  const out = events.map((e) => {
    let next = e;
    for (const { r, p } of patterns) {
      if (!p || !["counterparty", "reference", "description"].includes(r.target)) continue;
      const value = p.match(rows[e.row - 1]?.[r.column - 1] ?? "")?.[r.group]?.trim();
      if (!value) continue;
      const cut = value.slice(0, textChars);
      const target = r.target as "counterparty" | "reference" | "description";
      if (next[target] !== cut) {
        next = { ...next, [target]: cut };
        changed = true;
      }
    }
    return next;
  });
  return { events: out, changed, warnings };
}
