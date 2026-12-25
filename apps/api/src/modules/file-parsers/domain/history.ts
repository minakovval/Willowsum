import {
  ANALYSIS_LIMITS,
  headerMatch,
  roleHeaderWord,
  type Decision,
  type DateFormat,
  type Evidence,
  type Hypothesis,
  type NumberFormat,
  type Role,
  type SignMode,
  type StatementAnalysis,
} from "./analysis.ts";
import type { EventFlag, StatementEvents } from "./events.ts";
import { repeatsHeader } from "./format.ts";
import type { Encoding } from "./encoding.ts";
import type { Delimiter } from "./table.ts";
import { dateCell, dateFormatLabel, type DateOrder, type DecimalSeparator } from "./values.ts";

/**
 * A history file with the user's own categorisation (BUD-21@PoC FR 1, FR 4): the statement engine's decisions on the
 * table (date, amount, description, counterparty, formats, sign) and, on top of them, the roles of the user's own
 * columns — «категорія», «підкатегорія», «позначка переказу», «теги», «рахунок» — each with its alternatives and its
 * evidence, as in a statement's parse. These roles belong to the history file's parse only, never to a recipe
 * (Рішення ведучого (2026-11-27), BUD-21 FR 4): the recipe's `ROLES` do not change. Pure and deterministic.
 */
// IMP-09@main-flows FR 2: «note» is only given by the person (the recipe, the reading's correction), never by a header.
export const HISTORY_ROLES = ["category", "subcategory", "transfer-flag", "tags", "account", "note"] as const;
export type HistoryRole = (typeof HISTORY_ROLES)[number];
/** A column's role in a history file: a statement role or one of the user's own. */
export type ColumnRole = Role | HistoryRole;

export const HISTORY_LIMITS = {
  /** Characters of a label, a tag cell, a transfer mark or an account value carried out of the worker. */
  valueChars: 200,
  /** Distinct values of the transfer column shown for the user's answer (more — the column is no flag). */
  transferValues: 50,
} as const;

/** What a history file must have for rules to be derived (FR 4, AC3, AC4); the client words each code. */
export const HISTORY_MISSING = ["date", "amount", "description", "categories"] as const;
export type HistoryMissing = (typeof HISTORY_MISSING)[number];

const HEADER_WORDS: Readonly<Record<HistoryRole, readonly string[]>> = {
  category: ["категорія", "категория", "category", "стаття", "стаття витрат"],
  subcategory: ["підкатегорія", "подкатегория", "subcategory", "sub category"],
  "transfer-flag": ["переказ", "перекази", "перевод", "transfer", "is transfer", "позначка переказу"],
  tags: ["теги", "тег", "мітки", "tags", "tag", "labels"],
  account: ["рахунок", "счет", "account", "картка", "гаманець", "wallet"],
  note: [],
};

/** A header that names a kind of operation («Тип»): a transfer column only when it holds a transfer mark. */
const TYPE_WORDS: readonly string[] = ["тип", "тип операції", "вид", "вид операції", "type", "kind"];

const TRANSFER_WORD = /переказ|перевод|трансфер|transfer/u;

/**
 * BUD-21@PoC FR 31: what a value of the operation-type column means — an expense, an income, a transfer, or «не
 * враховувати» (the user's answer for a value the engine did not place; unanswered, it is not counted either).
 */
export const OPERATION_KINDS = ["expense", "income", "transfer", "ignore"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
const EXPENSE_WORDS: ReadonlySet<string> = new Set([
  "витрата",
  "витрати",
  "видаток",
  "видатки",
  "расход",
  "расходы",
  "expense",
  "expenses",
  "spending",
]);
const INCOME_WORDS: ReadonlySet<string> = new Set([
  "дохід",
  "доходи",
  "доход",
  "доходы",
  "прихід",
  "приход",
  "надходження",
  "income",
  "revenue",
]);

/** FR 31: the beginnings of the words of an expense and of an income, as people cut or spell them. */
const EXPENSE_STEM = /^(?:expen|spend|витрат|видат|расход)/u;
const INCOME_STEM = /^(?:дох|надходж|incom|revenu|прихід|приход)/u;
/** Words a loose spelling must never be taken for an expense or an income near (FR 31: a transfer, «не враховувати»). */
const GUARD_WORDS: readonly string[] = ["transfer", "переказ", "перевод", "трансфер", "ignore", "ігнорувати"];

/** The optimal string alignment distance of two words (a transposition is one edit), or `limit + 1` when more. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  return d[a.length]![b.length]!;
}

/** The edits a word of `length` letters may differ by: none under 5 letters, 1 under 8, else 2. */
const tolerance = (length: number): number => (length >= 8 ? 2 : length >= 5 ? 1 : 0);

const near = (word: string, known: Iterable<string>): boolean => {
  for (const k of known) {
    const limit = tolerance(Math.min(word.length, k.length));
    if (limit > 0 && editDistance(word, k, limit) <= limit) return true;
  }
  return false;
};

/** FR 31: the value is a word a transfer or «ignore» is spelt near (never preselected by the sign). */
const nearGuard = (value: string): boolean => {
  const v = value
    .normalize("NFC")
    .toLocaleLowerCase("uk")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return TRANSFER_WORD.test(v) || near(v.split(" ")[0] ?? "", GUARD_WORDS);
};

/**
 * FR 31: the kind the engine reads a value of the operation-type column as; null — none (a question). The value is
 * compared without case, spaces and punctuation; a known word, a known beginning of one («Expens», «Надходження
 * коштів») or a word a letter or two off it («Expence», «витрта») places it. A transfer is only by its word, and a value
 * near a transfer's word or near both kinds is no expense nor income.
 */
export function operationKind(value: string): Exclude<OperationKind, "ignore"> | null {
  const v = value
    .normalize("NFC")
    .toLocaleLowerCase("uk")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (v === "") return null;
  if (TRANSFER_WORD.test(v)) return "transfer";
  if (EXPENSE_WORDS.has(v)) return "expense";
  if (INCOME_WORDS.has(v)) return "income";
  const first = v.split(" ")[0]!;
  if (near(first, GUARD_WORDS)) return null;
  const expense = EXPENSE_STEM.test(first) || near(first, EXPENSE_WORDS);
  const income = INCOME_STEM.test(first) || near(first, INCOME_WORDS);
  return expense === income ? null : expense ? "expense" : "income";
}
/** Marks of «yes» in a column whose header says «переказ». */
const YES_MARKS: ReadonlySet<string> = new Set([
  "так",
  "yes",
  "true",
  "1",
  "x",
  "х",
  "+",
  "✓",
  "✔",
  "да",
  "y",
]);

/** Whether a value of the transfer column marks a transfer (the user may change the set on the review step). */
export function isTransferMark(value: string, transferHeader: boolean): boolean {
  const v = value.trim().toLocaleLowerCase("uk");
  if (v === "") return false;
  return TRANSFER_WORD.test(v) || (transferHeader && YES_MARKS.has(v));
}

/**
 * Whether «1», «+», «x» in a transfer column of a statement mean «yes»: under a header that says «переказ», or in a
 * column the person chose — but never under a header that names the kind of operation («Тип»), where they are codes.
 */
export function readsYesMarks(header: string | null, chosenByPerson: boolean): boolean {
  if (header !== null && headerMatch(header, HEADER_WORDS["transfer-flag"]) !== null) return true;
  return chosenByPerson && (header === null || headerMatch(header, TYPE_WORDS) === null);
}

export interface HistoryColumn {
  readonly column: number;
  readonly header: string | null;
  readonly role: Decision<ColumnRole>;
}

/**
 * The user's corrections on the review step (FR 6): the structure (encoding, delimiter, header row — FR 4), a column's
 * role and the formats; the file is read again.
 */
export interface HistoryReadOptions {
  readonly encoding?: Encoding;
  readonly delimiter?: Delimiter;
  /** 1-based, as `TableAnalysis.headerRow` shows it. */
  readonly headerRow?: number;
  readonly columns?: readonly { readonly column: number; readonly role: ColumnRole }[];
  readonly dateOrder?: DateOrder;
  readonly decimalSeparator?: DecimalSeparator;
  readonly sign?: Extract<SignMode, "as-printed" | "invert">;
  /** FR 27: the source of the date — one column, or the day, the month and the year columns (1-based). */
  readonly dateSource?: readonly number[];
  /** FR 28: the amount column (1-based). */
  readonly amountColumn?: number;
}

/** One row of the history file as read (FR 5): the statement's fields and the user's own, as printed (trimmed). */
export interface HistoryRow {
  /** The row of the file, from 1. */
  readonly row: number;
  readonly date: string | null;
  /** Signed decimal text in the row's currency; null — unreadable. */
  readonly amount: string | null;
  readonly currency: string | null;
  readonly description: string | null;
  readonly counterparty: string | null;
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly transferMark: string | null;
  readonly tags: string | null;
  readonly account: string | null;
  /** IMP-09@main-flows FR 2: the cell of the column the person gave the role «нотатка»; absent — none. */
  readonly note?: string | null;
  /** BUD-21 FR 32: the row's MCC (four digits) when the file has such a column; absent — none. */
  readonly mcc?: string | null;
  /**
   * BUD-21 FR 9: the cells of the row's text columns (trimmed, «» when empty) in the order the merchant is looked for —
   * the counterparty, the description (a column with a description header first), then the other text columns from
   * left to right. Absent — the file has one text column or none (`counterparty` / `description` say it all), or the
   * parse is older than this field.
   */
  readonly texts?: readonly string[];
  readonly flags: readonly EventFlag[];
  /**
   * FR 28: the row's currency is the code in the amount column's header — the row has no currency column, no mark in
   * its amount cell; a matched account's currency comes before it. Absent — not so.
   */
  readonly currencyFromHeader?: true;
  /**
   * #2408: the sum is a purchase's, printed beside the charge, and nothing says its currency: a matched account's is
   * not lent to it. Absent — not so.
   */
  readonly currencyUnknown?: true;
}

export interface TransferValue {
  readonly value: string;
  readonly count: number;
  /** The engine's suggestion: this value marks a transfer. */
  readonly transfer: boolean;
}

/** Roles a single column takes at most (the statement's free ones: description, counterparty, ignore). */
const MULTI: ReadonlySet<ColumnRole> = new Set(["description", "counterparty", "ignore"]);

const filled = (row: readonly string[]): number => row.filter((c) => c.trim() !== "").length;

const clipExample = (cell: string): string => {
  const t = cell.trim();
  return t.length > ANALYSIS_LIMITS.exampleChars ? t.slice(0, ANALYSIS_LIMITS.exampleChars) : t;
};

interface Scored {
  readonly role: HistoryRole;
  readonly score: number;
  readonly word?: string;
  /** The transfer marks counted over every data row (`typeColumnTransfer`); absent — over the first ones. */
  readonly seen?: { readonly count: number; readonly of: number };
}

/** The scores of the user's roles for one column: its header word, else what its cells hold. */
function historyScores(
  header: string | null,
  cells: readonly string[],
  text: boolean,
  typeKinds: boolean,
): Scored[] {
  const scored: Scored[] = [];
  const transferHeader = header ? headerMatch(header, HEADER_WORDS["transfer-flag"]) !== null : false;
  const marks = cells.filter((c) => isTransferMark(c, transferHeader)).length;
  const distinct = new Set(cells.map((c) => c.trim().toLocaleLowerCase("uk")).filter((c) => c !== "")).size;
  const typeHeader = header ? headerMatch(header, TYPE_WORDS) !== null : false;
  // FR 31: a «Тип» column of expenses and incomes without a transfer value is the operation-type column too.
  const kinds = typeHeader && typeKinds ? cells.filter((c) => operationKind(c) !== null).length : 0;
  for (const role of Object.keys(HEADER_WORDS) as HistoryRole[]) {
    const match = header ? headerMatch(header, HEADER_WORDS[role]) : null;
    if (match) {
      scored.push({ role, score: match.score + (text ? 0.3 : 0.15), word: match.word });
      continue;
    }
    if (role === "transfer-flag" && (marks > 0 || kinds > 0) && distinct <= 12) {
      const type = header ? headerMatch(header, TYPE_WORDS) : null;
      scored.push(type ? { role, score: type.score + 0.1, word: type.word } : { role, score: 0.5 });
    }
  }
  return scored;
}

/**
 * FR 31: a «Тип» column with a transfer mark in any data row, however many values it has — for a column the first rows
 * and the limit on values did not give the transfer mark. One pass; only a header that names the kind of operation.
 */
function typeColumnTransfer(
  header: string | null,
  rows: readonly (readonly string[])[],
  column: number,
): Scored | null {
  const type = header ? headerMatch(header, TYPE_WORDS) : null;
  if (!type) return null;
  let count = 0;
  let of = 0;
  for (const r of rows) {
    // As much of the cell as a row's mark keeps (`historyRows`): the work is bounded, and a mark counted is a mark read.
    const cell = (r[column - 1] ?? "").trim().slice(0, HISTORY_LIMITS.valueChars);
    if (cell === "") continue;
    of++;
    if (isTransferMark(cell, false)) count++;
  }
  if (count === 0) return null;
  return { role: "transfer-flag", score: type.score + 0.1, word: type.word, seen: { count, of } };
}

const round2 = (x: number): number => Math.round(Math.min(1, Math.max(0, x)) * 100) / 100;

/**
 * FR 4: the role of every column of a history file — the statement engine's, unless a role of the user's own scores
 * higher; each user role goes to one column, the strongest first. The alternatives mix both kinds of roles.
 */
export function analyzeHistoryColumns(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  analysis: StatementAnalysis,
  /** FR 31: a «Тип» column of expenses and incomes is the operation-type column (false — the statement wizard's). */
  typeKinds = true,
): HistoryColumn[] {
  const from = headerRow === null ? firstRow : headerRow + 1;
  const header = headerRow === null ? null : (rows[headerRow] ?? []);
  const data = rows
    .slice(from)
    .filter((r) => filled(r) >= 2 && (header === null || !repeatsHeader(r, header)));
  const sample = data.slice(0, ANALYSIS_LIMITS.sampleRows);
  const scored = analysis.columns.map((c) => {
    const cells = sample.map((r) => r[c.column - 1] ?? "");
    const text = c.role.evidence.some((e) => e.code === "content" && e.word === "text");
    return { c, cells, scores: historyScores(c.header, cells, text, typeKinds) };
  });
  const pairs = scored.flatMap((s, i) => s.scores.map((h) => ({ i, h })));
  pairs.sort(
    (a, b) =>
      b.h.score - a.h.score || a.i - b.i || HISTORY_ROLES.indexOf(a.h.role) - HISTORY_ROLES.indexOf(b.h.role),
  );
  const assigned = new Map<number, Scored>();
  const taken = new Set<HistoryRole>();
  for (const { i, h } of pairs) {
    if (assigned.has(i) || taken.has(h.role)) continue;
    if (h.score <= scored[i]!.c.role.chosen.score) continue;
    assigned.set(i, h);
    taken.add(h.role);
  }
  // After the choice above, so that a column read as the transfer mark from the first rows keeps the role.
  if (!taken.has("transfer-flag")) {
    // The only column the operation is described by stays its description: without one no rule is derived (FR 4), and a
    // file imported as a statement would lose the text. The transfer mark is then an alternative.
    const described = (i: number) =>
      scored.some(
        ({ c }, j) =>
          j !== i && !assigned.has(j) && ["description", "counterparty"].includes(c.role.chosen.value),
      );
    let best: { i: number; h: Scored } | null = null;
    for (const [i, s] of scored.entries()) {
      if (s.scores.some((h) => h.role === "transfer-flag")) continue;
      const h = typeColumnTransfer(s.c.header, data, s.c.column);
      if (!h) continue;
      s.scores.push(h);
      if (assigned.has(i) || h.score <= s.c.role.chosen.score || !described(i)) continue;
      if (!best || h.score > best.h.score) best = { i, h };
    }
    if (best) assigned.set(best.i, best.h);
  }
  return scored.map(({ c, cells, scores }, i) => {
    const examples = cells.filter((x) => x.trim() !== "").slice(0, ANALYSIS_LIMITS.examples);
    const own = (s: Scored): Hypothesis<ColumnRole> => ({
      value: s.role,
      label: s.role,
      score: round2(s.score),
      examples: examples.map((x) => ({ cell: clipExample(x), reads: clipExample(x) })),
    });
    const mine = assigned.get(i);
    const statement: Hypothesis<ColumnRole>[] = [c.role.chosen, ...c.role.alternatives];
    const candidates = [...statement, ...scores.map(own)];
    const chosen = mine ? own(mine) : c.role.chosen;
    const alternatives = candidates
      .filter((h) => h.value !== chosen.value)
      .sort((a, b) => b.score - a.score)
      .slice(0, ANALYSIS_LIMITS.alternatives);
    const evidence: readonly Evidence[] = mine
      ? [
          ...(mine.word ? [{ code: "header-word" as const, column: c.column, word: mine.word }] : []),
          ...(mine.role === "transfer-flag"
            ? [
                {
                  code: "transfer-values" as const,
                  column: c.column,
                  ...(mine.seen ?? {
                    count: cells.filter((x) => isTransferMark(x, true)).length,
                    of: cells.filter((x) => x.trim() !== "").length,
                  }),
                },
              ]
            : []),
          ...c.role.evidence.filter((e) => e.code === "content"),
        ]
      : c.role.evidence;
    return { column: c.column, header: c.header, role: { chosen, alternatives, evidence, flags: [] } };
  });
}

/** FR 6: the user's role for a column; a single role leaves the column that had it («ignore»). */
export function withColumnRoles(
  columns: readonly HistoryColumn[],
  given: HistoryReadOptions["columns"] = [],
  /** False — the engine's own choice (FR 27, FR 28): no «user-choice» evidence, a column with the role kept. */
  user = true,
): HistoryColumn[] {
  let out = [...columns];
  for (const { column, role } of given) {
    const at = out.findIndex((c) => c.column === column);
    if (at < 0) continue;
    if (!MULTI.has(role))
      out = out.map((c, i) => (i !== at && c.role.chosen.value === role ? choose(c, "ignore") : c));
    if (user || out[at]!.role.chosen.value !== role) out[at] = choose(out[at]!, role, user);
  }
  return out;
}

/** FR 27: the parts of a source of the date made of three columns, in its order. */
const DATE_PARTS = ["day", "month", "year"] as const;

/**
 * FR 4, FR 27: the columns as the review step shows them, once the rows are read. Each column of a chosen source of the
 * date made of the day, the month and the year has the role «дата» with the part it gives and the rows the source reads
 * (the rows are read from the source, not from one column); a column empty in every data row says so.
 */
export function shownColumns(
  columns: readonly HistoryColumn[],
  rows: readonly (readonly string[])[],
  data: readonly number[],
  source: { readonly columns: readonly number[]; readonly rows: number } | null,
): HistoryColumn[] {
  return columns.map((c) => {
    const part = source && source.columns.length === 3 ? source.columns.indexOf(c.column) : -1;
    let out = c;
    // The engine's own find of the day, month and year columns shows only where the chosen source is that find.
    if (part < 0 && c.role.evidence.some((e) => e.code === "date-part"))
      out = {
        ...c,
        role: { ...c.role, evidence: c.role.evidence.filter((e) => e.code !== "date-part") },
      };
    if (part >= 0) {
      const date = choose(c, "date");
      out = {
        ...date,
        role: {
          ...date.role,
          evidence: [
            {
              code: "date-part",
              column: c.column,
              word: DATE_PARTS[part]!,
              count: source!.rows,
              of: data.length,
            },
            ...date.role.evidence.filter((e) => e.code !== "role-taken"),
          ],
        },
      };
    }
    if (data.every((i) => (rows[i]![c.column - 1] ?? "").trim() === ""))
      out = {
        ...out,
        role: {
          ...out.role,
          evidence: [
            { code: "empty-column", column: c.column, count: 0, of: data.length },
            ...out.role.evidence,
          ],
        },
      };
    return out;
  });
}

function choose(c: HistoryColumn, role: ColumnRole, user = false): HistoryColumn {
  const all = [c.role.chosen, ...c.role.alternatives];
  const chosen = all.find((h) => h.value === role) ?? {
    value: role,
    label: role,
    score: 0,
    examples: c.role.chosen.examples.map((e) => ({ cell: e.cell, reads: e.cell })),
  };
  return {
    ...c,
    role: {
      chosen,
      alternatives: all.filter((h) => h.value !== role).slice(0, ANALYSIS_LIMITS.alternatives),
      evidence: user ? [{ code: "user-choice", column: c.column }, ...c.role.evidence] : c.role.evidence,
      flags: [],
    },
  };
}

const userChoice = (column?: number): Evidence => ({ code: "user-choice", ...(column ? { column } : {}) });

/**
 * The statement analysis the rows are read with: the user's own columns are «ignore» (never a description or a
 * reference), the formats as the user chose them (FR 6, AC9).
 */
export function statementView(
  analysis: StatementAnalysis,
  columns: readonly HistoryColumn[],
  options: HistoryReadOptions,
): StatementAnalysis {
  const own = new Set<string>(HISTORY_ROLES);
  const roles = analysis.columns.map((c) => {
    const h = columns.find((x) => x.column === c.column)!;
    const value = h.role.chosen.value;
    if (own.has(value) || value === c.role.chosen.value) {
      if (!own.has(value)) return c;
      const ignore = c.role.alternatives.find((a) => a.value === "ignore") ?? {
        value: "ignore" as const,
        label: "ignore",
        score: 0,
        examples: [],
      };
      return { ...c, role: { ...c.role, chosen: ignore } };
    }
    return { ...c, role: h.role as Decision<Role> };
  });
  // FR 28: the amount chosen from one column leaves no debit and credit columns to read a split sign from.
  const split = roles.some((c) => c.role.chosen.value === "debit" || c.role.chosen.value === "credit");
  const sign =
    analysis.sign?.chosen.value === "debit-credit" && !split
      ? withSign(analysis.sign, "as-printed")
      : analysis.sign;
  return {
    ...analysis,
    columns: roles,
    dates:
      options.dateOrder && analysis.dates ? withDateOrder(analysis.dates, options.dateOrder) : analysis.dates,
    numbers:
      options.decimalSeparator && analysis.numbers
        ? withDecimal(analysis.numbers, options.decimalSeparator)
        : analysis.numbers,
    sign: options.sign ? withSign(sign, options.sign) : sign,
  };
}

function withDateOrder(d: Decision<DateFormat>, order: DateOrder): Decision<DateFormat> {
  if (d.chosen.value.order === order) return d;
  const all = [d.chosen, ...d.alternatives];
  const cells = d.chosen.examples.flatMap((e) => dateCell(e.cell, { compact: true }) ?? []);
  const chosen = all.find((h) => h.value.order === order) ?? {
    value: { order, format: cells.length > 0 ? dateFormatLabel(cells, order) : order },
    label: cells.length > 0 ? dateFormatLabel(cells, order) : order,
    score: 0,
    examples: [],
  };
  return {
    chosen,
    alternatives: all.filter((h) => h !== chosen),
    evidence: [userChoice(), ...d.evidence],
    flags: [],
  };
}

function withDecimal(n: Decision<NumberFormat>, decimal: DecimalSeparator): Decision<NumberFormat> {
  if (n.chosen.value.decimalSeparator === decimal) return n;
  const all = [n.chosen, ...n.alternatives];
  const chosen = all.find((h) => h.value.decimalSeparator === decimal) ?? {
    value: { decimalSeparator: decimal, thousandsSeparator: "none" as const },
    label: decimal,
    score: 0,
    examples: [],
  };
  return {
    chosen,
    alternatives: all.filter((h) => h !== chosen),
    evidence: [userChoice(), ...n.evidence],
    flags: [],
  };
}

function withSign(s: Decision<SignMode> | null, sign: "as-printed" | "invert"): Decision<SignMode> {
  const all = s ? [s.chosen, ...s.alternatives] : [];
  const chosen = all.find((h) => h.value === sign) ?? { value: sign, label: sign, score: 0, examples: [] };
  return {
    chosen,
    alternatives: all.filter((h) => h !== chosen),
    evidence: [userChoice(), ...(s?.evidence ?? [])],
    flags: [],
  };
}

/** FR 4, AC3, AC4: what the file lacks for rules to be derived. */
export function historyMissing(columns: readonly HistoryColumn[], dated = false): HistoryMissing[] {
  const has = (...roles: ColumnRole[]) => columns.some((c) => roles.includes(c.role.chosen.value));
  const missing: HistoryMissing[] = [];
  if (!has("date") && !dated) missing.push("date");
  if (!has("amount", "debit", "credit")) missing.push("amount");
  if (!has("description", "counterparty")) missing.push("description");
  if (!has("category", "subcategory", "transfer-flag")) missing.push("categories");
  return missing;
}

/**
 * BUD-21 FR 9: the text columns of a history file in the order the merchant is looked for — the counterparty, the
 * description, the other text columns left to right (a text column the engine recognised in no other role reads as a
 * description, so a column with a description header comes before the rest of them).
 */
export function textColumns(columns: readonly HistoryColumn[]): number[] {
  const of = (role: ColumnRole) =>
    columns.filter((c) => c.role.chosen.value === role && c.column > 0).sort((a, b) => a.column - b.column);
  const described = (c: HistoryColumn) =>
    c.header !== null && roleHeaderWord(c.header, "description") !== null ? 0 : 1;
  return [
    ...of("counterparty"),
    ...of("description").sort((a, b) => described(a) - described(b) || a.column - b.column),
  ].map((c) => c.column);
}

/** FR 5: each row's fields — the statement's from its events, the user's own from their columns. */
export function historyRows(
  rows: readonly (readonly string[])[],
  columns: readonly HistoryColumn[],
  events: StatementEvents,
): HistoryRow[] {
  const at = (role: HistoryRole): number => columns.find((c) => c.role.chosen.value === role)?.column ?? 0;
  const cols = Object.fromEntries(HISTORY_ROLES.map((r) => [r, at(r)])) as Record<HistoryRole, number>;
  const texts = textColumns(columns);
  return events.events.map((e) => {
    const r = rows[e.row - 1] ?? [];
    const flags = new Set<EventFlag>(e.flags);
    const value = (role: HistoryRole): string | null => {
      const c = cols[role];
      const t = c > 0 ? (r[c - 1] ?? "").trim() : "";
      if (t === "") return null;
      if (t.length <= HISTORY_LIMITS.valueChars) return t;
      flags.add("text-cut");
      return t.slice(0, HISTORY_LIMITS.valueChars);
    };
    const row = {
      row: e.row,
      date: e.date,
      amount: e.legs[0]?.amount ?? null,
      currency: e.currency,
      description: e.description,
      counterparty: e.counterparty,
      category: value("category"),
      subcategory: value("subcategory"),
      transferMark: value("transfer-flag"),
      tags: value("tags"),
      account: value("account"),
      ...(cols.note > 0 ? { note: value("note") } : {}),
    };
    // FR 9: each text column's cell, cut at the bound of a value like the user's own columns.
    const textsOf =
      texts.length < 2
        ? {}
        : {
            texts: texts.map((c) => {
              const t = (r[c - 1] ?? "").trim();
              if (t.length <= HISTORY_LIMITS.valueChars) return t;
              flags.add("text-cut");
              return t.slice(0, HISTORY_LIMITS.valueChars);
            }),
          };
    return { ...row, ...(e.mcc ? { mcc: e.mcc } : {}), ...textsOf, flags: [...flags].sort() };
  });
}

/** The values shown, at most the limit; over it the transfer ones are kept first, so none is cut and left unmarked. */
const shownValues = <T>(all: readonly T[], isTransfer: (v: T) => boolean): T[] =>
  all.length <= HISTORY_LIMITS.transferValues
    ? [...all]
    : [...all]
        .sort((a, b) => Number(isTransfer(b)) - Number(isTransfer(a)))
        .slice(0, HISTORY_LIMITS.transferValues);

/** FR 5: the transfer column's values with their counts and whether each marks a transfer (the engine's suggestion). */
export function transferValues(
  rows: readonly HistoryRow[],
  columns: readonly HistoryColumn[],
): { readonly values: readonly TransferValue[]; readonly more: boolean } {
  const column = columns.find((c) => c.role.chosen.value === "transfer-flag");
  if (!column) return { values: [], more: false };
  const transferHeader =
    column.header !== null && headerMatch(column.header, HEADER_WORDS["transfer-flag"]) !== null;
  const counts = new Map<string, number>();
  for (const r of rows)
    if (r.transferMark !== null) counts.set(r.transferMark, (counts.get(r.transferMark) ?? 0) + 1);
  const all = [...counts]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([value, count]) => ({ value, count, transfer: isTransferMark(value, transferHeader) }));
  return {
    values: shownValues(all, (v) => v.transfer),
    more: all.length > HISTORY_LIMITS.transferValues,
  };
}

/** FR 31: the transfer column names the kind of operation — by its header («Тип», «Вид операції»). */
const isTypeColumn = (column: HistoryColumn): boolean =>
  column.header !== null &&
  headerMatch(column.header, TYPE_WORDS) !== null &&
  headerMatch(column.header, HEADER_WORDS["transfer-flag"]) === null;

/** FR 31: the operation-type column's values, with their row counts and what the engine reads each as. */
export interface OperationTypes {
  readonly column: number;
  /** An amount of the chosen column is negative: the sign gives each row's direction, not the kinds. */
  readonly signed: boolean;
  readonly values: readonly {
    readonly value: string;
    readonly count: number;
    readonly kind: Exclude<OperationKind, "ignore"> | null;
    /**
     * The kind is the engine's choice by the sign of the value's amounts, not by its word: the amounts have a sign, no
     * word places the value, and all its amounts are negative (an expense) or all positive (an income).
     */
    readonly bySign: boolean;
  }[];
  readonly more: boolean;
}

/**
 * FR 31: the operation-type column — the transfer column named as a kind of operation, or one with an expense or an
 * income value — with its values; null — none. `signed`: the amounts read have a negative one.
 */
export function operationTypes(
  rows: readonly HistoryRow[],
  columns: readonly HistoryColumn[],
): OperationTypes | null {
  const column = columns.find((c) => c.role.chosen.value === "transfer-flag");
  if (!column) return null;
  const counts = new Map<string, number>();
  // The signs of each value's amounts (a zero has none): «-» negative, «+» positive.
  const signs = new Map<string, Set<"-" | "+">>();
  for (const r of rows) {
    if (r.transferMark === null) continue;
    counts.set(r.transferMark, (counts.get(r.transferMark) ?? 0) + 1);
    if (r.amount === null || /^-?0(?:\.0*)?$/.test(r.amount)) continue;
    const set = signs.get(r.transferMark) ?? new Set();
    set.add(r.amount.startsWith("-") ? "-" : "+");
    signs.set(r.transferMark, set);
  }
  const signed = rows.some((r) => r.amount !== null && r.amount.startsWith("-"));
  const bySign = (value: string): Exclude<OperationKind, "ignore"> | null => {
    const set = signs.get(value);
    if (!signed || !set || set.size !== 1 || nearGuard(value)) return null;
    return set.has("-") ? "expense" : "income";
  };
  const all = [...counts]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([value, count]) => {
      const word = operationKind(value);
      const sign = word === null ? bySign(value) : null;
      return { value, count, kind: word ?? sign, bySign: sign !== null };
    });
  const typed = all.some((v) => !v.bySign && (v.kind === "expense" || v.kind === "income"));
  if (!typed && !isTypeColumn(column)) return null;
  return {
    column: column.column,
    signed,
    values: shownValues(all, (v) => v.kind === "transfer"),
    more: all.length > HISTORY_LIMITS.transferValues,
  };
}

/**
 * FR 31: a row's amount with the direction its operation kind gives — only where the amounts have no sign (so a row's
 * amount as printed is its absolute value): an expense negative, any other row (an income too) as printed.
 */
export function directedAmount(amount: string | null, kind: OperationKind | null | undefined): string | null {
  if (amount === null) return null;
  const abs = amount.replace(/^-/, "");
  return kind === "expense" && !/^0(?:\.0*)?$/.test(abs) ? `-${abs}` : abs;
}

/**
 * BUD-21@PoC FR 2, IMP-08@PoC FR 17 (wave 2 row 243): the columns of the user's own analysis — «категорія»,
 * «підкатегорія», «позначка переказу», «теги». A statement whose file has any of them is asked about in the wizard; a
 * file imported as a statement has them not read. The account column is no analysis: a bank's statement may name its
 * card in a column too.
 */
export const USER_ANALYSIS_ROLES = ["category", "subcategory", "transfer-flag", "tags"] as const;
export type UserAnalysisRole = (typeof USER_ANALYSIS_ROLES)[number];

/** The roles that make a file look like a history file (FR 2: «колонка категорії або позначки переказу»). */
const HISTORY_SIGNS: ReadonlySet<UserAnalysisRole> = new Set(["category", "subcategory", "transfer-flag"]);

/** One column of the user's analysis found in a statement's file: its number and role, never a value. */
export interface UserAnalysisColumn {
  readonly column: number;
  readonly role: UserAnalysisRole;
}

/**
 * FR 2: the columns of a statement's table that the history file's engine (`analyzeHistoryColumns`) gives a role of the
 * user's analysis — the same recognition as an uploaded history file's, in column order.
 */
export function userAnalysisColumns(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  analysis: StatementAnalysis,
): UserAnalysisColumn[] {
  const own = new Set<string>(USER_ANALYSIS_ROLES);
  // A bank's «Тип» of debits and credits is no sign of a history file: only a transfer value is (FR 2).
  return analyzeHistoryColumns(rows, headerRow, firstRow, analysis, false).flatMap((c) =>
    own.has(c.role.chosen.value) ? [{ column: c.column, role: c.role.chosen.value as UserAnalysisRole }] : [],
  );
}

/** FR 2: whether these columns make the file a history file to ask about (a category or a transfer mark). */
export function looksLikeHistory(columns: readonly UserAnalysisColumn[]): boolean {
  return columns.some((c) => HISTORY_SIGNS.has(c.role));
}

/**
 * FR 2: «імпортувати як виписку» — the columns of the user's analysis are not read: each is «ignore» in the analysis
 * the rows are read with, so no cell of them becomes a description, a counterparty, a reference or a category.
 */
export function ignoringColumns(
  analysis: StatementAnalysis,
  columns: readonly UserAnalysisColumn[],
): StatementAnalysis {
  if (columns.length === 0) return analysis;
  const skip = new Set(columns.map((c) => c.column));
  return {
    ...analysis,
    columns: analysis.columns.map((c) => {
      if (!skip.has(c.column) || c.role.chosen.value === "ignore") return c;
      const all = [c.role.chosen, ...c.role.alternatives];
      const chosen = all.find((h) => h.value === "ignore") ?? {
        value: "ignore" as const,
        label: "ignore",
        score: 0,
        examples: c.role.chosen.examples.map((e) => ({ cell: e.cell, reads: e.cell })),
      };
      return {
        ...c,
        role: {
          chosen,
          alternatives: all.filter((h) => h.value !== "ignore").slice(0, ANALYSIS_LIMITS.alternatives),
          evidence: [userChoice(c.column), ...c.role.evidence],
          flags: [],
        },
      };
    }),
  };
}
