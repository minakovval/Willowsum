import { amountMark, headerCurrency, isCodeLike, isCurrencyCell, recognizeCurrency } from "./currency.ts";
import * as debited from "./debited.ts";
import { detectDateParts, type DateParts } from "./date-parts.ts";
import { normalizeHeaderCell, preambleRows, repeatsHeader } from "./format.ts";
import * as guards from "./column-guards.ts";
import { chainShare, exclusivePair, PAIR_LIMITS } from "./pairs.ts";
import * as zeros from "./zero-amount.ts";
import { zeroDecimalSource, type ZeroDecimalSource } from "./zero-decimal.ts";
import {
  columnDateTest,
  dateCell,
  dateFormatLabel,
  isAmbiguousInteger,
  numberCell,
  numberFormatLabel,
  holdsNoSum,
  isCompactDateColumn,
  readDate,
  readNumber,
  type DateCell,
  type DateOrder,
  type DecimalSeparator,
  type NumberCell,
  type ThousandsSeparator,
} from "./values.ts";

/**
 * The engine's decisions on a statement table, each with its alternatives and its evidence (IMP-06@PoC FR 8, AC8):
 * the role of every column, the date format, the number format and the sign — the top hypotheses with a score (0–1, two
 * decimals), a label in the recipe's terms and live examples read from the file — and «why so» for each decision,
 * the currency and the table too. Evidence is a code with its numbers, never a sentence: the client words it in uk or
 * en. Rows and columns are numbered from 1, as in the recipe. Pure and deterministic (FR 9): ties go to a fixed order.
 */
export const ANALYSIS_LIMITS = {
  /** Data rows the decisions look at (the first ones). */
  sampleRows: 1000,
  /** Alternatives kept besides the chosen hypothesis. */
  alternatives: 3,
  /** Live examples per hypothesis. */
  examples: 3,
  /** Characters of a cell in an example. */
  exampleChars: 40,
  /** Characters of a column's header in the result. */
  headerChars: 120,
} as const;

/** Column roles, as the recipe names them (import-recipes' `COLUMN_ROLES`). */
export const ROLES = [
  "date",
  "value-date",
  "amount",
  "debit",
  "credit",
  "balance",
  "currency",
  "description",
  "counterparty",
  "reference",
  "status",
  "fee",
  "original-amount",
  "original-currency",
  "exchange-rate",
  // BUD-01@PoC FR 4 (AC1, AC9–AC11): the bank's own category and the merchant category code of the operation.
  "bank-category",
  "mcc",
  // IMP-06@main-flows FR 1, IMP-15@main-flows FR 1: the column that names the account of a row. Never given by the
  // engine's header words (the accounts' detection finds such a column on its own); the recipe or the person sets it.
  "account",
  "ignore",
] as const;
export type Role = (typeof ROLES)[number];

export type SignMode = "as-printed" | "invert" | "indicator" | "debit-credit";

export interface DateFormat {
  readonly order: DateOrder;
  /** The recipe's `dates.format`, e.g. «DD.MM.YYYY». */
  readonly format: string;
}

export interface NumberFormat {
  readonly decimalSeparator: DecimalSeparator;
  readonly thousandsSeparator: ThousandsSeparator;
}

/** A live example: a cell of the file and what it reads as under the hypothesis (null — it cannot be read so). */
export interface Example {
  readonly cell: string;
  readonly reads: string | null;
}

export interface Hypothesis<V> {
  readonly value: V;
  readonly label: string;
  readonly score: number;
  readonly examples: readonly Example[];
}

export type EvidenceCode =
  | "header-row"
  | "no-header-row"
  | "rows-before-header"
  | "data-rows"
  | "header-word"
  | "content"
  | "role-taken"
  | "day-first"
  | "month-first"
  | "year-first"
  | "no-day-over-12"
  | "conflicting-days"
  | "decimal-separator"
  | "thousands-separator"
  | "ambiguous-integers"
  | "mixed-separators"
  | "no-decimal-evidence"
  | "debit-credit-columns"
  | "negative-amounts"
  | "no-negative-amounts"
  | "indicator-column"
  | "currency-column"
  | "currency-in-header"
  | "no-currency"
  /** BUD-21 FR 4: a history file's column of transfer marks (count of marked cells of the sample). */
  | "transfer-values"
  /** BUD-21 FR 6: the user chose this on the review step. */
  | "user-choice"
  /** BUD-21 FR 27: the column is a part of the chosen source of the date (`word`: day, month or year). */
  | "date-part"
  /** BUD-21 FR 4: every data row of the column is empty (`of` data rows). */
  | "empty-column"
  /** IMP-06 FR 4: the recipe's rule decided this. */
  | "recipe-rule";

/** One piece of «why so»: a code and the numbers or words it speaks of (a column, a row, a count of cells, an example). */
export interface Evidence {
  readonly code: EvidenceCode;
  readonly column?: number;
  readonly row?: number;
  readonly count?: number;
  readonly of?: number;
  readonly word?: string;
  readonly example?: string;
}

/** Flags of an uncertain decision: FR 12 «порядок дати припущено», FR 11 «неоднозначне ціле». */
export type DecisionFlag = "date-order-assumed" | "ambiguous-integer" | "decimal-assumed" | "all-positive";

export interface Decision<V> {
  readonly chosen: Hypothesis<V>;
  readonly alternatives: readonly Hypothesis<V>[];
  readonly evidence: readonly Evidence[];
  readonly flags: readonly DecisionFlag[];
}

export interface ColumnAnalysis {
  readonly column: number;
  readonly header: string | null;
  readonly role: Decision<Role>;
}

export interface TableAnalysis {
  /** 1-based; null — no header row was found. */
  readonly headerRow: number | null;
  readonly dataRows: number;
  readonly evidence: readonly Evidence[];
}

export interface CurrencyAnalysis {
  readonly mode: "column" | "file" | "unknown";
  readonly code: string | null;
  readonly evidence: readonly Evidence[];
}

export interface StatementAnalysis {
  readonly table: TableAnalysis;
  readonly columns: readonly ColumnAnalysis[];
  readonly dates: Decision<DateFormat> | null;
  readonly numbers: Decision<NumberFormat> | null;
  readonly sign: Decision<SignMode> | null;
  readonly currency: CurrencyAnalysis;
  /**
   * IMP-06@main-flows FR 1: the date printed in three columns (day, month, year) — read for the rows whose own date column
   * is empty, a time only or «N/A». Absent — the table has no such columns.
   */
  readonly dateParts?: DateParts;
  /**
   * #2278: the decimal mark of the amounts and fees of a three-decimal currency, where it differs from `numbers` (the
   * balances' own) and only it agrees with them.
   */
  readonly amountDecimal?: DecimalSeparator;
  /** #2278: the other mark such amounts may be written with, where nothing settles it: they are asked about. */
  readonly unprovenDecimal?: DecimalSeparator;
}

const round2 = (x: number): number => Math.round(Math.min(1, Math.max(0, x)) * 100) / 100;
const clip = (cell: string): string => {
  const t = cell.trim();
  return t.length > ANALYSIS_LIMITS.exampleChars ? `${t.slice(0, ANALYSIS_LIMITS.exampleChars - 1)}…` : t;
};
const filled = (row: readonly string[]): number => row.filter((c) => c.trim() !== "").length;

function decide<V>(
  hypotheses: readonly Hypothesis<V>[],
  evidence: readonly Evidence[],
  flags: readonly DecisionFlag[] = [],
): Decision<V> {
  // Stable: equal scores keep the order given (the fixed order of the hypotheses).
  const sorted = [...hypotheses].sort((a, b) => b.score - a.score);
  return {
    chosen: sorted[0]!,
    alternatives: sorted.slice(1, 1 + ANALYSIS_LIMITS.alternatives),
    evidence,
    flags,
  };
}

// ——— Dates (FR 8, FR 12) ———

interface DateSample {
  readonly text: string;
  readonly cell: DateCell;
}

function decideDates(all: readonly DateSample[], locale?: string): Decision<DateFormat> | null {
  if (all.length === 0) return null;
  // «20260301» is year-first by its form: beside another date column it is no evidence of that column's order (FR 12).
  const printed = all.filter((s) => !s.cell.compact);
  const samples = printed.length > 0 ? printed : all;
  const cells = samples.map((s) => s.cell);
  const valid = (order: DateOrder) => samples.filter((s) => readDate(s.cell, order, locale) !== null);
  const share = (order: DateOrder) => valid(order).length / samples.length;
  // A month printed by name reads the same under every order: it is no evidence of one.
  const numeric = samples.filter((s) => !s.cell.named);
  const firstOver12 = numeric.filter((s) => s.cell.parts[0].length <= 2 && Number(s.cell.parts[0]) > 12);
  const secondOver12 = numeric.filter((s) => s.cell.parts[0].length <= 2 && Number(s.cell.parts[1]) > 12);
  const evidence: Evidence[] = [];
  const flags: DecisionFlag[] = [];
  const score: Record<DateOrder, number> = { dmy: share("dmy"), mdy: share("mdy"), ymd: share("ymd") };
  const yearFirst = samples.filter((s) => s.cell.parts[0].length === 4);
  if (yearFirst.length > 0)
    evidence.push({
      code: "year-first",
      count: yearFirst.length,
      of: samples.length,
      example: yearFirst[0]!.text,
    });
  else if (firstOver12.length > 0 && secondOver12.length === 0)
    evidence.push({
      code: "day-first",
      count: firstOver12.length,
      of: samples.length,
      example: firstOver12[0]!.text,
    });
  else if (secondOver12.length > 0 && firstOver12.length === 0)
    evidence.push({
      code: "month-first",
      count: secondOver12.length,
      of: samples.length,
      example: secondOver12[0]!.text,
    });
  else if (firstOver12.length > 0 && secondOver12.length > 0)
    evidence.push({
      code: "conflicting-days",
      count: firstOver12.length + secondOver12.length,
      of: samples.length,
      example: firstOver12[0]!.text,
    });
  else if (numeric.length > 0 && score.dmy === score.mdy && score.dmy > 0) {
    // FR 12: no day over 12 and no other evidence — day-month with 0.55 and the flag «порядок дати припущено»,
    // also when some cells (a «00.00.0000» placeholder) read under neither order.
    evidence.push({ code: "no-day-over-12", count: samples.length });
    flags.push("date-order-assumed");
    score.dmy = 0.55;
    score.mdy = 0.45;
  }
  // Examples that tell the orders apart come first.
  const telling = [...firstOver12, ...secondOver12, ...yearFirst];
  const shown = [...new Set([...telling, ...samples].map((s) => s.text))].slice(0, ANALYSIS_LIMITS.examples);
  const hypotheses = (["dmy", "mdy", "ymd"] as const)
    .filter((order) => score[order] > 0 || order !== "ymd")
    .map((order): Hypothesis<DateFormat> => ({
      value: { order, format: dateFormatLabel(cells, order) },
      label: dateFormatLabel(cells, order),
      score: round2(score[order]),
      examples: shown.map((text) => ({
        cell: clip(text),
        reads: readDate(samples.find((s) => s.text === text)!.cell, order, locale),
      })),
    }));
  return decide(hypotheses, evidence, flags);
}

// ——— Numbers (FR 8, FR 11) ———

interface NumberSample {
  readonly text: string;
  readonly cell: NumberCell;
}

function decideNumbers(
  samples: readonly NumberSample[],
  zeroDecimal: ZeroDecimalSource | null = null,
): Decision<NumberFormat> | null {
  if (samples.length === 0) return null;
  const evidence: Evidence[] = [];
  const flags: DecisionFlag[] = [];
  const reads = (decimal: DecimalSeparator) =>
    samples.map((s) => readNumber(s.cell, decimal)).filter((r) => r !== null);
  const score: Record<DecimalSeparator, number> = {
    ",": reads(",").length / samples.length,
    ".": reads(".").length / samples.length,
  };
  for (const decimal of [",", "."] as const) {
    const only = samples.filter(
      (s) =>
        readNumber(s.cell, decimal)?.integer === false &&
        readNumber(s.cell, decimal === "," ? "." : ",") === null,
    );
    if (only.length > 0)
      evidence.push({
        code: "decimal-separator",
        word: decimal,
        count: only.length,
        of: samples.length,
        example: only[0]!.text,
      });
  }
  const ambiguous = samples.filter((s) => isAmbiguousInteger(s.cell));
  if (score[","] === score["."]) {
    if (ambiguous.length > 0)
      evidence.push({ code: "ambiguous-integers", count: ambiguous.length, of: samples.length });
    else evidence.push({ code: "no-decimal-evidence", count: samples.length });
    // FR 11: 4+ «d,ddd» values, at least 75 % ending in «00», are thousands; otherwise the comma decimal is assumed.
    // Both separators among them («1,200» and «2.500», #624): no one reading makes both thousands, so the rule does
    // not apply and the comma decimal is assumed, flagged as ambiguous integers too.
    const separators = new Set(ambiguous.map((s) => s.cell.body.match(/[.,]/)![0] as DecimalSeparator));
    const separator = separators.size === 1 ? [...separators][0] : undefined;
    const hundreds = ambiguous.filter((s) => s.cell.body.endsWith("00"));
    if (zeroDecimal !== null && separator !== undefined) {
      // FR 11: a currency without fractional units has no fractions — «1,234» is thousands, whatever the shares of «00».
      const decimal: DecimalSeparator = separator === "," ? "." : ",";
      score[decimal] = 0.9;
      score[separator] = 0.1;
    } else if (separators.size > 1) {
      evidence.push({ code: "mixed-separators", count: ambiguous.length, of: samples.length });
      flags.push("ambiguous-integer", "decimal-assumed");
      score[","] = 0.55;
      score["."] = 0.45;
    } else if (separator && ambiguous.length >= 4 && hundreds.length * 4 >= ambiguous.length * 3) {
      flags.push("ambiguous-integer");
      const decimal: DecimalSeparator = separator === "," ? "." : ",";
      score[decimal] = 0.55;
      score[separator] = 0.45;
    } else {
      flags.push("decimal-assumed");
      score[","] = 0.55;
      score["."] = 0.45;
    }
  }
  const hypotheses = ["," as const, "." as const].map((decimal): Hypothesis<NumberFormat> => {
    const counts = new Map<ThousandsSeparator, number>();
    for (const r of reads(decimal))
      if (r.thousands !== "none") counts.set(r.thousands, (counts.get(r.thousands) ?? 0) + 1);
    let thousands: ThousandsSeparator = "none";
    for (const [sep, n] of counts) if (n > (counts.get(thousands) ?? 0)) thousands = sep;
    return {
      value: { decimalSeparator: decimal, thousandsSeparator: thousands },
      label: numberFormatLabel(decimal, thousands),
      score: round2(score[decimal]),
      examples: telling(samples).map((s) => ({
        cell: clip(s.text),
        reads: readNumber(s.cell, decimal)?.value ?? null,
      })),
    };
  });
  const chosen = decide(hypotheses, evidence, flags).chosen;
  if (chosen.value.thousandsSeparator !== "none") {
    const withIt = samples.filter(
      (s) => readNumber(s.cell, chosen.value.decimalSeparator)?.thousands === chosen.value.thousandsSeparator,
    );
    evidence.push({
      code: "thousands-separator",
      word: chosen.value.thousandsSeparator,
      count: withIt.length,
      of: samples.length,
      example: withIt[0]!.text,
    });
  }
  return decide(hypotheses, evidence, flags);
}

/** Examples of numbers that tell the formats apart first: a separator, then the rest. */
function telling(samples: readonly NumberSample[]): NumberSample[] {
  const seen = new Set<string>();
  const ordered = [...samples.filter((s) => /[.,]/.test(s.cell.body)), ...samples].filter((s) => {
    if (seen.has(s.text)) return false;
    seen.add(s.text);
    return true;
  });
  return ordered.slice(0, ANALYSIS_LIMITS.examples);
}

// ——— Columns (FR 8) ———

type Kind = "date" | "number" | "currency" | "text" | "empty";

/** Header words of each role (normalised as `normalizeHeaderCell` does: lower case, no digits, codes or diacritics). */
const HEADER_WORDS: Readonly<Record<Exclude<Role, "ignore">, readonly string[]>> = {
  date: [
    "дата",
    "дата операции",
    "дата операції",
    "date",
    "transaction date",
    "booking date",
    "posting date",
    // IMP-02 FR 4 (S-047): a Spanish export («Fecha», BBVA-like).
    "fecha",
    "fecha operacion",
  ],
  "value-date": [
    "дата валютування",
    "дата проведення",
    "value date",
    "дата обробки",
    "f valor",
    "fecha valor",
  ],
  amount: ["сума", "сума операції", "amount", "transaction amount", "сумма", "importe"],
  debit: ["дебет", "списання", "витрата", "debit", "withdrawal", "money out", "paid out"],
  credit: ["кредит", "зарахування", "надходження", "credit", "deposit", "money in", "paid in"],
  balance: [
    "залишок",
    "баланс",
    "balance",
    "залишок після операції",
    "running balance",
    "saldo",
    "disponible",
  ],
  currency: ["валюта", "currency", "валюта рахунку", "ccy", "divisa"],
  description: [
    "опис",
    "призначення",
    "призначення платежу",
    "деталі операції",
    "description",
    "details",
    "narrative",
    // IMP-02 FR 4 (S-047): the bank's other text columns and its free-text notes are a part of its description.
    "concepto",
    "movimiento",
    "observaciones",
    "примітка",
    "примітки",
    "коментар",
    "notes",
    "remarks",
    "memo",
  ],
  counterparty: [
    "контрагент",
    "отримувач",
    "платник",
    "кореспондент",
    "counterparty",
    "payee",
    "payer",
    "merchant",
  ],
  reference: ["референс", "номер документа", "документ", "reference", "ref", "id операції", "transaction id"],
  status: ["статус", "status", "state"],
  fee: ["комісія", "комісія банку", "fee", "commission", "charges"],
  "original-amount": [
    "сума в валюті операції",
    "сума у валюті операції",
    "original amount",
    "сума операції у валюті картки",
  ],
  "original-currency": ["валюта операції", "original currency", "transaction currency"],
  "exchange-rate": ["курс", "курс валюти", "exchange rate", "rate"],
  // Only the headers that say it is the bank's: a bare «Категорія» is the user's own column of a history file (BUD-21)
  // and stays a text column; the user can give the role to any column by hand.
  "bank-category": ["категорія банку", "категорія операції", "bank category", "transaction category"],
  mcc: ["mcc", "mcc код", "mcc code", "merchant category code"],
  account: [],
};

/**
 * Header words besides the dictionary above, kept apart so the dictionary's lines stay as they are (#694). The amount
 * posted to a card names the card's currency («Сума в валюті картки (UAH)»): its own phrase, so it scores above the
 * other «Сума …» columns (the commission, the cashback, the operation's amount). The commission is «Сума комісій».
 */
const MORE_HEADER_WORDS: Readonly<Partial<Record<Exclude<Role, "ignore">, readonly string[]>>> = {
  amount: ["сума в валюті картки", "сума у валюті картки"],
  fee: ["сума комісій", "комісій"],
  // IMP-02 FR 4 (S-047, #696): a Spanish export's reference («Referencia»), never a figure.
  reference: ["referencia"],
};

/**
 * IMP-06@main-flows FR 1: words that name a side only as a pair — a lone «Витрати» is a person's own column of amounts,
 * so these count when the table has a column of each side.
 */
const PAIR_WORDS: Readonly<Record<"debit" | "credit", readonly string[]>> = {
  debit: ["withdrawals", "debits", "витрати", "видатки", "soll", "wypłaty", "obciążenia", "cargo"],
  credit: ["deposits", "credits", "доходи", "надходження", "haben", "wpłaty", "uznania", "abono"],
};

/**
 * Columns that are never an amount and are ignored by their header (IMP-02@PoC FR 4). Рішення ведучого (2026-11-21;
 * власник не схвалював; IMP-02): the cashback is not a part of the operation's amount (FR 4 lists no cashback, and the
 * bank posts it to the account as an operation of its own), so «Сума кешбеку» is ignored for the amount, not a note.
 */
const IGNORE_WORDS: readonly string[] = ["сума кешбеку", "кешбек", "кешбеку", "cashback"];

/** #2327: a card's points are no balance and no rate; «Amount (incl. reward points)» is still the amount. */
const POINTS_WORDS: readonly string[] = ["reward points", "reward point header"];
const ignoredWord = (header: string): { score: number; word: string } | null =>
  headerMatch(header, IGNORE_WORDS) ??
  ((["amount", "debit", "credit"] as const).every((r) => roleHeaderWord(header, r) === null)
    ? headerMatch(header, POINTS_WORDS)
    : null);

/** Words of a header that names a code (MCC, «код»): such a column of four-digit integers is never an amount (#694). */
const CODE_WORDS: readonly string[] = ["mcc", "код", "codigo"];

/** The roles that read a number as money or a rate: never a code column's (#694). */
const MONEY_ROLES: ReadonlySet<Role> = new Set([
  "amount",
  "debit",
  "credit",
  "balance",
  "fee",
  "original-amount",
  "exchange-rate",
]);

/** «—» and «–» print «nothing» in a number column (monobank's «Курс», «Сума комісій»): an empty cell (#694). */
const PLACEHOLDERS: ReadonlySet<string> = new Set(["—", "–"]);
const blankPlaceholder = (cell: string): string => (PLACEHOLDERS.has(cell.trim()) ? "" : cell);

const EXPECTS: Readonly<Record<Role, readonly Kind[]>> = {
  date: ["date"],
  "value-date": ["date"],
  amount: ["number"],
  debit: ["number"],
  credit: ["number"],
  balance: ["number"],
  fee: ["number"],
  "original-amount": ["number"],
  "exchange-rate": ["number"],
  currency: ["currency"],
  "original-currency": ["currency"],
  description: ["text"],
  counterparty: ["text"],
  reference: ["text", "number"],
  status: ["text"],
  "bank-category": ["text"],
  mcc: ["number", "text"],
  account: ["text"],
  ignore: ["date", "number", "currency", "text", "empty"],
};

/** The score a role gets from content alone (no header word). */
const CONTENT_ONLY: Readonly<Partial<Record<Kind, Partial<Record<Role, number>>>>> = {
  date: { date: 0.5, "value-date": 0.3 },
  number: { amount: 0.4, balance: 0.25, debit: 0.2, credit: 0.2, fee: 0.1, "exchange-rate": 0.1 },
  currency: { currency: 0.6, "original-currency": 0.3 },
  text: { description: 0.4, counterparty: 0.25, reference: 0.15, status: 0.1 },
};

/** Roles at most one column takes; several columns may be description, counterparty or ignored. */
const SINGLE: ReadonlySet<Role> = new Set(
  ROLES.filter((r) => !["description", "counterparty", "ignore"].includes(r)),
);

export function headerMatch(
  header: string,
  phrases: readonly string[],
): { score: number; word: string } | null {
  const words = normalizeHeaderCell(header);
  if (!words) return null;
  let best: { score: number; word: string } | null = null;
  for (const phrase of phrases) {
    // The dictionary is normalised as the header is («операції» → «операціі»), or a word with «ї» never matches.
    const normal = normalizeHeaderCell(phrase);
    const score =
      words === normal
        ? 0.7
        : ` ${words} `.includes(` ${normal} `)
          ? 0.35 + 0.05 * Math.min(3, phrase.split(" ").length)
          : 0;
    if (score > 0 && (!best || score > best.score)) best = { score, word: phrase };
  }
  return best;
}

/**
 * BUD-21@PoC FR 28: whether a header names this role by its words (the dictionary above and its additions), e.g. an
 * amount («Сума в гривнях»), a balance («Залишок») or a rate («Курс»); null — it does not.
 */
export function roleHeaderWord(
  header: string,
  role: Exclude<Role, "ignore">,
): { score: number; word: string } | null {
  return headerMatch(header, [...HEADER_WORDS[role], ...(MORE_HEADER_WORDS[role] ?? [])]);
}

/** Whether a header names a date or a value date. */
export const isDateHeader = (header: string): boolean =>
  roleHeaderWord(header, "date") !== null || roleHeaderWord(header, "value-date") !== null;

/** BUD-21@PoC FR 28: a header that names a cashback or a code (MCC): never an amount. */
export function notAmountHeader(header: string): boolean {
  const words = normalizeHeaderCell(header).split(" ");
  return ignoredWord(header) !== null || CODE_WORDS.some((w) => words.includes(w));
}

/** IMP-06@main-flows FR 1: whether a header names a side of a debit and credit pair, by any word of either list. */
export const namesSide = (header: string, role: "debit" | "credit"): boolean =>
  roleHeaderWord(header, role) !== null || headerMatch(header, PAIR_WORDS[role]) !== null;

/** The code a currency cell reads as (ISO, numeric or an unambiguous symbol), or null. */
const currencyOf = (cell: string): string | null => {
  const r = recognizeCurrency(cell);
  return r?.status === "code" ? r.code : null;
};

const TIME_ONLY = /^\d{1,2}:\d{2}(?::\d{2})?$/;
/** A short cell without a digit: «pending», «в обробці», «N/A». */
const WORDS_ONLY = /^\P{Nd}{1,40}$/u;
/** A cell that prints words and no digit («pending»). */
export const holdsWordsOnly = (cell: string): boolean => WORDS_ONLY.test(cell.trim());

function kindOf(
  cells: readonly string[],
  header: string | null = null,
): { kind: Kind; count: number; of: number } {
  const values = cells.map((c) => c.trim()).filter((c) => c !== "");
  if (values.length === 0) return { kind: "empty", count: 0, of: 0 };
  const share = (test: (c: string) => boolean, of: readonly string[] = values) => of.filter(test).length;
  // IMP-06@main-flows FR 1: a column of dates where some rows print only a time («14:05:00») is a date column: the
  // times are no evidence against it, when at least half of its cells are dates. The same for words («pending»): their
  // rows have no date.
  const dated = values.filter((c) => !TIME_ONLY.test(c) && !WORDS_ONLY.test(c));
  const isDate = columnDateTest(cells, { dateHeader: header !== null && isDateHeader(header) });
  if (dated.length > 0 && dated.length < values.length) {
    const n = share(isDate, dated);
    if (n * 5 >= dated.length * 4 && n * 2 >= values.length)
      return { kind: "date", count: n, of: values.length };
  }
  // #2303: a number is a currency's code only where the column may name currencies.
  const codes = guards.numericCodes({ header, cells }, namesOtherRole(header));
  const isCurrency = (c: string) => isCurrencyCell(c) && (codes || !/^\d{3}$/.test(c));
  for (const [kind, test] of [
    ["date", isDate],
    ["currency", isCurrency],
    ["number", (c: string) => numberCell(c) !== null],
  ] as const) {
    const n = share(test);
    if (n * 5 >= values.length * 4) return { kind, count: n, of: values.length };
  }
  return { kind: "text", count: values.length, of: values.length };
}

/** Whether a header names a role other than a currency: what it holds is not a currency. */
const namesOtherRole = (header: string | null): boolean =>
  header !== null &&
  ROLES.some(
    (r) =>
      r !== "ignore" && r !== "currency" && r !== "original-currency" && roleHeaderWord(header, r) !== null,
  );

interface ColumnFacts {
  readonly column: number;
  readonly header: string | null;
  readonly cells: readonly string[];
  readonly kind: { kind: Kind; count: number; of: number };
  /** Every filled cell is a three-letter upper-case code, known or not (RUR): a currency column with its header. */
  readonly codeLike: boolean;
  /** IMP-06@main-flows FR 1: the column is the day, the month or the year of a date printed in three columns. */
  readonly part?: "day" | "month" | "year";
  /** The column is dates printed as «20260301». */
  readonly compact?: true;
}

/**
 * #694: a column of integers 0000–9999 whose header names a code (MCC, «код») is a merchant category or another code,
 * never money: four-digit integers read as numbers, so without the guard the MCC took a free amount role (the debit,
 * beside the commission as the credit) and the amounts were imported from the codes. Returns the header's code word.
 */
function codeColumn(facts: ColumnFacts): string | null {
  const words = facts.header ? normalizeHeaderCell(facts.header).split(" ") : [];
  const word = CODE_WORDS.find((w) => words.includes(w));
  if (!word) return null;
  const values = facts.cells.map((c) => c.trim()).filter((c) => c !== "");
  // A numeric currency code (980, 840) is a currency, not a code to ignore (IMP-02@PoC FR 9, AC7).
  const currencies = guards.numericCodes(facts, namesOtherRole(facts.header));
  if (values.length === 0 || (currencies && values.every((c) => currencyOf(c) !== null))) return null;
  return values.every((c) => /^\d{1,4}$/.test(c)) ? word : null;
}

/** A header that is a side's name and nothing else («Cargo», «Debit amount»), never «Cargo comisión». */
const sideOnly = (header: string, side: "debit" | "credit"): boolean =>
  [header, debited.withoutSumWords(header)].some(
    (h) => headerMatch(h, [...HEADER_WORDS[side], ...PAIR_WORDS[side]])?.score === 0.7,
  );

/**
 * #2341: a purchase's header words count only beside a column of the account's side; a lone «Kwota transakcji» is the
 * amount. That side is a column the engine reads as the amount by its name, or a debit and a credit column together: a
 * bare «Total» may be a running balance, and beside a lone «Cargo» or «Paid» the purchase would leave no amount.
 */
function hasAccountSide(facts: readonly ColumnFacts[]): boolean {
  const purchase = [...HEADER_WORDS["original-amount"], ...debited.PURCHASE_AMOUNT_WORDS];
  const named = facts.flatMap((f) =>
    !f.part && f.kind.kind === "number" && f.header && headerMatch(f.header, purchase) === null
      ? [f.header]
      : [],
  );
  const amount = [
    ...HEADER_WORDS.amount,
    ...(MORE_HEADER_WORDS.amount ?? []),
    ...debited.ACCOUNT_AMOUNT_WORDS,
  ];
  return (
    named.some((h) => debited.isAccountSum(h) && headerMatch(h, amount) !== null) ||
    (["debit", "credit"] as const).every((side) => named.some((h) => sideOnly(h, side)))
  );
}

/** The header words of the charge and of the purchase beside it (#2341), of a statement only. */
function debitedWords(role: Role, purchase: boolean): readonly string[] {
  if (role === "amount") return debited.ACCOUNT_AMOUNT_WORDS;
  if (role === "currency") return debited.ACCOUNT_CURRENCY_WORDS;
  if (purchase && role === "original-amount") return debited.PURCHASE_AMOUNT_WORDS;
  if (purchase && role === "original-currency") return debited.PURCHASE_CURRENCY_WORDS;
  return [];
}

function roleScores(
  facts: ColumnFacts,
  purchase: boolean,
  history: boolean,
): Map<Role, { score: number; word?: string }> {
  const scores = new Map<Role, { score: number; word?: string }>();
  // The day, the month and the year are never an amount, a fee or a text of the row: the date reads from them.
  if (facts.part) {
    scores.set("ignore", { score: 0.97, word: facts.part });
    return scores;
  }
  const code = codeColumn(facts);
  // #2303: numbers refused as currency codes are not money in their place.
  const refused =
    guards.refusedCodes(facts, namesOtherRole(facts.header)) &&
    !(
      facts.header &&
      (["amount", "debit", "credit", "balance", "fee"] as const).some((r) => roleHeaderWord(facts.header!, r))
    );
  for (const role of ROLES) {
    const fits =
      EXPECTS[role].includes(facts.kind.kind) ||
      ((role === "currency" || role === "original-currency") && facts.codeLike);
    if (role === "ignore") {
      const ignored = facts.header ? ignoredWord(facts.header) : null;
      if (ignored) scores.set(role, { score: ignored.score + 0.3, word: ignored.word });
      else if (code) scores.set(role, { score: 0.9, word: code });
      else scores.set(role, { score: facts.kind.kind === "empty" ? 0.9 : 0.05 });
      continue;
    }
    if ((code || refused) && MONEY_ROLES.has(role)) continue;
    const words = history ? [] : debitedWords(role, purchase);
    const header = facts.header
      ? headerMatch(facts.header, [...HEADER_WORDS[role], ...(MORE_HEADER_WORDS[role] ?? []), ...words])
      : null;
    const score = header
      ? fits
        ? header.score + 0.3
        : header.score * 0.5
      : (CONTENT_ONLY[facts.kind.kind]?.[role] ?? 0);
    if (score > 0) scores.set(role, header ? { score, word: header.word } : { score });
  }
  return scores;
}

/**
 * IMP-02@PoC FR 4: a card statement names the currency posted to the account in the amount column's header («Сума в
 * валюті картки (UAH)») and prints the original operation's amount and currency beside it («Сума в валюті операції»,
 * «Валюта» — USD for a purchase abroad). There the bare currency column is the original currency, never each row's:
 * the rows are in the header's currency, so a purchase abroad does not make the file another currency's (IMP-05 EC3).
 * Only when the original amount has no currency column of its own; without a currency in the amount's header the
 * column stays the row's currency (FR 3).
 */
function postedCurrency(
  facts: readonly ColumnFacts[],
  assigned: ReadonlyMap<number, Role>,
  taken: ReadonlyMap<Role, number>,
): { column: number; from: number; code: string } | null {
  const column = taken.get("currency");
  if (column === undefined || !taken.has("original-amount") || taken.has("original-currency")) return null;
  for (const [i, f] of facts.entries()) {
    const role = assigned.get(i);
    const code = f.header ? headerCurrency(f.header) : null;
    if (code && (role === "amount" || role === "debit" || role === "credit"))
      return { column, from: i, code };
  }
  return null;
}

/**
 * IMP-05@PoC FR 4, BUD-21@PoC FR 28: whose currency a column of a pair holds, its name decides. One named as the
 * purchase's («Operation currency») is never the charge's: the only one, or beside a column not named so («Account
 * currency»), which then is the charge's. Returns the roles to exchange; null — they stand.
 */
function purchaseCurrency(
  facts: readonly ColumnFacts[],
  taken: ReadonlyMap<Role, number>,
): { purchase: number; charge: number | undefined } | null {
  const column = taken.get("currency");
  if (column === undefined || !taken.has("original-amount")) return null;
  const saysPurchase = (i: number | undefined): boolean => {
    const header = (i === undefined ? null : facts[i]!.header) ?? "";
    return (
      namesOperationCurrency(header) || headerMatch(header, ["purchase currency", "валюта покупки"]) !== null
    );
  };
  const charge = taken.get("original-currency");
  // «Account currency» beside a bare «Currency»: the account's name says whose it is as well as the purchase's does.
  const saysAccount = (i: number | undefined): boolean =>
    i !== undefined && headerMatch(facts[i]!.header ?? "", PAYMENT_CURRENCY_WORDS) !== null;
  const swapped = saysPurchase(column) ? !saysPurchase(charge) : saysAccount(charge) && !saysAccount(column);
  return swapped ? { purchase: column, charge } : null;
}

/** The operation's currency column beside a card amount whose header names the card's currency. */
function headerNamed(
  facts: readonly ColumnFacts[],
  taken: ReadonlyMap<Role, number>,
): { column: number; from: number; code: string } | null {
  const [column, from] = [taken.get("original-currency"), taken.get("amount")];
  if (column === undefined || from === undefined || taken.has("currency")) return null;
  const header = facts[from]!.header;
  const code = header ? headerCurrency(header) : null;
  return code ? { column, from, code } : null;
}

/** The share of the sampled rows the column has a value in. */
const fillOf = (f: ColumnFacts): number =>
  f.cells.length === 0 ? 0 : f.cells.filter((c) => c.trim() !== "").length / f.cells.length;

/** The roles whose header words, when stronger than an amount's, say the column is not the amount. */
const NOT_AMOUNT_ROLES = [
  "balance",
  "fee",
  "exchange-rate",
  "mcc",
  "reference",
  "debit",
  "credit",
  "date",
  "value-date",
] as const;

/** The score a free role scores for a column (set when the role is new to it). */
function setScore(scores: Map<Role, { score: number; word?: string }>, role: Role, like: Role): void {
  const from = scores.get(like);
  const own = scores.get(role);
  // The header word that named the column stays its evidence: without it a table with no other worded amount column is
  // taken for the wide format (IMP-15 FR 6) and every number column becomes rows.
  const word = own?.word ?? from?.word;
  scores.set(role, { score: Math.max(own?.score ?? 0, from?.score ?? 0.5), ...(word ? { word } : {}) });
}

/**
 * IMP-06@main-flows FR 1: two columns named like an amount — one is filled in far more rows than the engine's choice (a
 * bank's «Сума в валюті картки» that is empty for the operations that did not touch the card, beside «Operation amount»
 * of every row): the fuller column is the amount, because a row must not lose its amount to the header's score alone.
 * The columns' headers decide only what they are, never which of two is the amount when one is mostly empty.
 */
function fullerAmount(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
): void {
  const a = taken.get("amount");
  if (a === undefined) return;
  const named = [
    ...HEADER_WORDS.amount,
    ...(MORE_HEADER_WORDS.amount ?? []),
    ...HEADER_WORDS["original-amount"],
  ];
  let best: number | null = null;
  for (const [j, f] of facts.entries()) {
    if (j === a || f.part || f.kind.kind !== "number" || !f.header || notAmountHeader(f.header)) continue;
    const own = headerMatch(f.header, named)?.score ?? 0;
    const other = Math.max(0, ...NOT_AMOUNT_ROLES.map((r) => roleHeaderWord(f.header!, r)?.score ?? 0));
    if (own === 0 || other >= own || fillOf(f) < fillOf(facts[a]!) + 0.2) continue;
    // IMP-05@PoC FR 4, BUD-21@PoC FR 28: a purchase's column never stands in for the charge, however many of the
    // charge's cells are empty, so a row's sum and currency stay on one side.
    if (purchaseBeside(facts[a]!.header, f.header)) continue;
    if (best === null || fillOf(f) > fillOf(facts[best]!)) best = j;
  }
  if (best === null) return;
  const before = assigned.get(best);
  if (before && SINGLE.has(before) && taken.get(before) === best) taken.delete(before);
  setScore(scored[best]!, "amount", "original-amount");
  assigned.set(a, "ignore");
  assigned.set(best, "amount");
  taken.set("amount", best);
}

const headerWords = (header: string): readonly string[] => header.split(/[\s()[\],/]+/).filter(Boolean);

const withoutCurrency = (header: string): string =>
  headerWords(header)
    .filter((w) => currenciesOf(w).length === 0)
    .join(" ");

export const namesPurchase = (header: string): boolean =>
  headerMatch(header, [...HEADER_WORDS["original-amount"], ...debited.PURCHASE_AMOUNT_WORDS]) !== null;

/** `charge` names the account's sum (a currency in it aside) and `other` the purchase's. */
export const purchaseBeside = (charge: string | null, other: string): boolean =>
  namesAccountAmount(withoutCurrency(charge ?? "")) && namesPurchase(other);

/** A header that names the account's sum, a currency in it aside («Amount (USD)»). */
export const isAccountSumHeader = (header: string): boolean => namesAccountAmount(withoutCurrency(header));

/** A currency column's header that names the account's side: a bare «Currency», or «Billing currency». */
export const isAccountCurrencyHeader = (header: string): boolean =>
  isOnlyPhrase(header, [...HEADER_WORDS.currency, ...PAYMENT_CURRENCY_WORDS]);

/**
 * IMP-05@PoC FR 4, BUD-21@PoC FR 28 (#2491, #2494): the charge beside a purchase is a column of numbers also where any
 * number of its cells are empty or hold words («pending») — those rows are unread; the purchase does not stand in.
 * Only a header with a sum's word: «Payment», «Paid», «Total» may head a text («card», «Coffee», «yes»).
 */
function chargesBeside(facts: readonly ColumnFacts[]): readonly ColumnFacts[] {
  if (!facts.some((f) => f.kind.kind === "number" && f.header !== null && namesPurchase(f.header)))
    return facts;
  const amount = [
    ...HEADER_WORDS.amount,
    ...(MORE_HEADER_WORDS.amount ?? []),
    ...debited.ACCOUNT_AMOUNT_WORDS,
    ...TITLE_SUM_WORDS,
  ];
  return facts.map((f) => {
    const words = f.kind.kind === "text" || f.kind.kind === "empty";
    if (!words || f.part || !f.header || headerMatch(f.header, amount) === null) return f;
    if (!namesAccountAmount(withoutCurrency(f.header))) return f;
    const values = f.cells.map((c) => c.trim()).filter((c) => c !== "");
    const read = values.filter((c) => numberCell(c) !== null);
    if (!values.every((c) => numberCell(c) !== null || WORDS_ONLY.test(c))) return f;
    return { ...f, kind: { kind: "number" as const, count: read.length, of: values.length } };
  });
}

/** The currencies a word of a header may name; none — it names no currency. */
function currenciesOf(word: string): readonly string[] {
  const key = word.toLowerCase().replace(/\.$/, "");
  if (key === "rs") return debited.RUPEES;
  const c = recognizeCurrency(word);
  return c?.status === "code" ? [c.code] : c?.status === "ambiguous" ? c.candidates : [];
}

/**
 * #2327: an amount's name with nothing more than a currency («Amount(in Rs)») and the currencies it names; null — another
 * sum («Original Amount», «Tax Amount», «Total Amount», «Amount Available»).
 */
function onlyAmount(header: string): { readonly named: readonly string[] } | null {
  const words = headerWords(header);
  const rest = normalizeHeaderCell(
    words.filter((w) => w.toLowerCase() !== "in" && currenciesOf(w).length === 0).join(" "),
  );
  if (!HEADER_WORDS.amount.some((p) => normalizeHeaderCell(p) === rest)) return null;
  return { named: words.flatMap(currenciesOf) };
}

/**
 * #2327: the sums would be written in another currency than their header names: the replaced header names a currency of
 * its own, or a currency column of the table is not in this one's. Where the replaced column holds nothing but zeros
 * (`empty`), the column's mismatch is no refusal (#2410): the rows are asked about, never left as zeros.
 */
function otherCurrency(
  facts: readonly ColumnFacts[],
  assigned: ReadonlyMap<number, Role>,
  from: string | null,
  named: readonly string[],
  empty: boolean,
): boolean {
  const replaced = from ? headerCurrency(from) : null;
  if (replaced !== null && !named.includes(replaced)) return true;
  // «Amount (€)», «Сума (грн)»: a symbol or a short name says the currency as well as a code does.
  const marked = headerWords(from ?? "").flatMap(currenciesOf);
  if (marked.length > 0 && !marked.some((c) => named.includes(c))) return true;
  return facts.some((f, i) => {
    if (f.part || !(f.kind.kind === "currency" || f.codeLike)) return false;
    if (named.length === 0) return assigned.get(i) !== "currency";
    return !empty && f.cells.some((c) => c.trim() !== "" && !named.includes(currencyOf(c) ?? ""));
  });
}

/**
 * #2327: the chosen amount is nearly always zero and one column named as an amount holds the sums (`zeros`): that one is
 * the amount, the zeros are ignored.
 */
function notZeros(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
  read: (cell: string) => string | null,
): void {
  const a = taken.get("amount");
  if (a === undefined) return;
  const named = [
    ...HEADER_WORDS.amount,
    ...(MORE_HEADER_WORDS.amount ?? []),
    ...HEADER_WORDS["original-amount"],
  ];
  const candidates = facts.flatMap((f, j) => {
    if (j === a || f.part || f.kind.kind !== "number" || !f.header || notAmountHeader(f.header)) return [];
    const own = headerMatch(f.header, named)?.score ?? 0;
    const other = Math.max(0, ...NOT_AMOUNT_ROLES.map((r) => roleHeaderWord(f.header!, r)?.score ?? 0));
    return own > other ? [j] : [];
  });
  const best = zeros.insteadOfZeros(facts, a, candidates, read);
  const own = best === null ? null : onlyAmount(facts[best]!.header!);
  if (best === null || own === null) return;
  if (otherCurrency(facts, assigned, facts[a]!.header, own.named, zeros.allZero(facts[a]!, read))) return;
  // A sum that holds the fee would have it counted twice.
  const fee = taken.get("fee");
  if (fee !== undefined && zeros.holdsFee(facts[a]!, facts[best]!, facts[fee]!, read)) return;
  const before = assigned.get(best);
  if (before && taken.get(before) === best) taken.delete(before);
  // As in `notConverted`: the header word that named a column stays with the role.
  const [from, held] = [scored[a]!.get("amount")!, scored[best]!.get("amount")];
  const word = held?.word ?? from.word;
  scored[best]!.set("amount", { score: Math.max(from.score, held?.score ?? 0), ...(word ? { word } : {}) });
  assigned.set(a, "ignore");
  assigned.set(best, "amount");
  taken.set("amount", best);
}

/**
 * #2327: a column of zeros with no balance's word is no balance beside a column of sums: a chain over it would call a
 * file «перевірено» or «розбіжність» with nothing to go by.
 */
function noZeroBalance(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
  read: (cell: string) => string | null,
): void {
  const balance = taken.get("balance");
  if (balance === undefined || scored[balance]!.get("balance")?.word) return;
  if (!zeros.allZero(facts[balance]!, read)) return;
  const sums = (["amount", "debit", "credit"] as const).flatMap((role) => taken.get(role) ?? []);
  if (!sums.some((j) => zeros.anySum(facts[j]!, read))) return;
  assigned.set(balance, "ignore");
  taken.delete("balance");
}

/** Headers that say an amount is the one posted to the card or the account. */
const CARD_AMOUNT_WORDS: readonly string[] = [
  "сума в валюті картки",
  "сума у валюті картки",
  "сума в валюті рахунку",
  "сума у валюті рахунку",
  "card amount",
  "amount in card currency",
  "amount in account currency",
  "account amount",
  "billing amount",
  "card currency amount",
  ...debited.ACCOUNT_AMOUNT_WORDS,
];
/** «Сумма платежа» beside «Сумма операции»: the payment side is the account's, «Валюта платежа» its currency. */
const PAYMENT_AMOUNT_WORDS: readonly string[] = ["сумма платежа", "сума платежу"];
const PAYMENT_CURRENCY_WORDS: readonly string[] = [
  "валюта платежа",
  "валюта платежу",
  "billing ccy",
  "billing currency",
  "валюта картки",
  "валюта рахунку",
  "card currency",
  "card ccy",
  "account currency",
  "account ccy",
  ...debited.ACCOUNT_CURRENCY_WORDS,
];
/** Headers of the operation's amount beside the card's, besides the dictionary's «original-amount». */
const OPERATION_AMOUNT_WORDS: readonly string[] = [
  "operation amount",
  "transaction amount",
  "txn amount",
  "amount foreign currency",
  "foreign amount",
  "foreign currency amount",
  ...debited.PURCHASE_AMOUNT_WORDS,
];
const OPERATION_CURRENCY_WORDS: readonly string[] = [
  "валюта операции",
  "operation currency",
  "txn ccy",
  "txn currency",
  "type foreign currency",
  "foreign currency type",
  "foreign currency",
  ...debited.PURCHASE_CURRENCY_WORDS,
  ...debited.OPERATION_PURCHASE_CURRENCY_WORDS,
];

/** The header of a currency column that names the operation's currency, never the one the amount column is in. */
export const namesOperationCurrency = (header: string): boolean =>
  headerMatch(header, [...HEADER_WORDS["original-currency"], ...OPERATION_CURRENCY_WORDS]) !== null;

/** The header of an amount column that names the operation's amount, never the one debited from the account. */
export const namesOperationAmount = (header: string): boolean =>
  headerMatch(header, [
    ...HEADER_WORDS["original-amount"],
    ...OPERATION_AMOUNT_WORDS,
    ...debited.OPERATION_PURCHASE_AMOUNT_WORDS,
    "сума операції",
    "сумма операции",
  ]) !== null;

/** The header of an amount column that says nothing but the account's sum («Сума», «Kwota na rachunku»): any other word («Сума покупки») may name another one. */
export const namesAccountAmount = (header: string): boolean =>
  debited.isAccountSum(header) && !namesOperationAmount(header);

/** A header that can name an amount of the row («Сума списання»): no balance, commission, cashback or code. */
const namesRowAmount = (header: string): boolean =>
  !notAmountHeader(header) &&
  !/коміс|комисс/iu.test(header) &&
  (["balance", "fee"] as const).every((r) => roleHeaderWord(header, r) === null) &&
  ((["amount", "debit", "credit"] as const).some((r) => roleHeaderWord(header, r) !== null) ||
    (["debit", "credit"] as const).some((r) => namesSide(header, r)) ||
    debited.isAccountSum(header) ||
    /списан|сплачен|оплачен|charged|billed|debited|paid|obciąż|kwota/iu.test(header));

/**
 * Whether a column may hold an amount of the row that nobody read: an ignored one (or a side beside an amount column)
 * whose header names one, or a figure taken for a balance, a fee or a rate by its cells only, its header not saying so
 * (or being blank).
 */
export function mayHoldUnreadAmount(c: ColumnAnalysis, besideAmount: boolean): boolean {
  const role = c.role.chosen.value;
  if (c.header === null || c.header.trim() === "") {
    // No header says what its figures are; a column with none (a trailing separator) holds no amount.
    const money = [c.role.chosen, ...c.role.alternatives].some((h) =>
      (["amount", "debit", "credit", "balance", "fee", "exchange-rate"] as const).some((r) => r === h.value),
    );
    return money && ((role !== "debit" && role !== "credit") || besideAmount) && role !== "amount";
  }
  if (role === "ignore") return namesRowAmount(c.header);
  if (role === "debit" || role === "credit") return besideAmount;
  if (role !== "balance" && role !== "fee" && role !== "exchange-rate") return false;
  return roleHeaderWord(c.header, role) === null && !namesOperationAmount(c.header);
}

const FOREIGN_WORDS: readonly string[] = [
  ...HEADER_WORDS["original-amount"],
  "amount foreign currency",
  "foreign amount",
  "foreign currency amount",
];

/**
 * Whether a header is one of the phrases and nothing more but a currency («Card amount, (UAH)», «Amount in EUR»). One
 * structural rule instead of a list of balance, fee and limit words in every language: «Account amount balance» and
 * «Комісія, сума в валюті картки» hold the words of an amount and name something else.
 */
function isOnlyPhrase(header: string, phrases: readonly string[], fillers: readonly string[] = []): boolean {
  const rest = (text: string): string =>
    normalizeHeaderCell(text)
      .split(" ")
      .filter((w) => !fillers.includes(w) && recognizeCurrency(w)?.status !== "code")
      .join(" ");
  const own = rest(header);
  return own !== "" && phrases.some((p) => rest(p) === own);
}

/** The amount column's header says whose amount it is: the card's by its words, or a currency's by its code. */
export function isCardAmountHeader(header: string | null): boolean {
  return !!header && (isOnlyPhrase(header, CARD_AMOUNT_WORDS) || headerCurrency(header) !== null);
}

/** «Сумма платежа»: the card's amount only beside the operation's amount and currency (`cardAndOperation`). */
export const isPaymentAmountHeader = (header: string | null): boolean =>
  !!header && isOnlyPhrase(header, PAYMENT_AMOUNT_WORDS);

/** Money by its look: a sign in any place («(150)», «150-»), a currency mark or decimals. */
const isMoneyCell = (c: string): boolean =>
  /[.,]\d{1,2}\s*$/.test(c) ||
  numberCell(c)?.negative === true ||
  (c.trim() !== "" && amountMark(c) !== null);

/**
 * IMP-02@main-flows FR 1, IMP-06@main-flows FR 1: a table with the amount posted to the card (or the account) beside
 * the operation's amount and the operation's currency. The card's is the amount however empty it is; the operation's
 * are the original ones, never the row's amount and currency. The card's amount is told by its header's words, or —
 * beside a foreign amount — by the currency its header names («Amount (EUR)»). Returns whether it assigned the three.
 */
function cardAndOperation(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
): boolean {
  const numeric = (f: ColumnFacts) =>
    !f.part &&
    f.kind.kind === "number" &&
    !!f.header &&
    !notAmountHeader(f.header) &&
    // «Account amount balance», «Комісія, сума в валюті картки»: the words of an amount, but no amount of the row.
    (["balance", "fee"] as const).every((r) => roleHeaderWord(f.header!, r) === null);
  const currencies = [...HEADER_WORDS["original-currency"], ...OPERATION_CURRENCY_WORDS];
  const codes = (f: ColumnFacts) => !f.part && (f.kind.kind === "currency" || f.codeLike) && !!f.header;
  let currency = facts.findIndex((f) => codes(f) && headerMatch(f.header!, currencies));
  // A bare «Валюта» is the operation's beside a column that says it is the card's amount and one that says it is the
  // operation's (monobank).
  if (
    currency < 0 &&
    facts.some((f) => numeric(f) && isOnlyPhrase(f.header!, CARD_AMOUNT_WORDS)) &&
    facts.some((f) => numeric(f) && headerMatch(f.header!, HEADER_WORDS["original-amount"]) !== null)
  )
    currency = facts.findIndex(
      (f) => codes(f) && ["валюта", "currency"].includes(f.header!.trim().toLowerCase()),
    );
  if (currency < 0) return false;
  let card = facts.findIndex((f) => numeric(f) && isOnlyPhrase(f.header!, CARD_AMOUNT_WORDS));
  let words: readonly string[] = [...HEADER_WORDS["original-amount"], ...OPERATION_AMOUNT_WORDS];
  if (card < 0) card = facts.findIndex((f) => numeric(f) && isOnlyPhrase(f.header!, PAYMENT_AMOUNT_WORDS));
  // Beside a column that says it is the card's, «Сума операції» is the operation's.
  if (card >= 0)
    words = [...words, "сумма операции", "сума операції", ...debited.OPERATION_PURCHASE_AMOUNT_WORDS];
  if (card < 0) {
    // By its currency code alone, only beside a column that says it is the foreign or original amount, and only when no
    // other column can hold the row's amount, whatever its header's words («Sum», «Value», «Debit»): the column with the
    // code is then the bank's conversion («Amount in EUR»; IMP-06 FR 1).
    card = facts.findIndex(
      (f) =>
        numeric(f) &&
        headerCurrency(f.header!) !== null &&
        isOnlyPhrase(f.header!, HEADER_WORDS.amount, ["in"]) &&
        headerMatch(f.header!, FOREIGN_WORDS) === null,
    );
    const another = facts.some(
      (f, i) =>
        i !== card &&
        numeric(f) &&
        headerMatch(f.header!, FOREIGN_WORDS) === null &&
        roleHeaderWord(f.header!, "exchange-rate") === null &&
        // A header that says so («Amount», «Debit»), or money by its cells: a sign in any place («(150)», «150-»), a
        // currency mark or decimals; a card's last digits and a row's number have none of them.
        ((["amount", "debit", "credit"] as const).some((r) => roleHeaderWord(f.header!, r) !== null) ||
          f.cells.some(isMoneyCell)),
    );
    if (another) card = -1;
    words = FOREIGN_WORDS;
  }
  if (card < 0) return false;
  const operation = facts.findIndex(
    (f, i) => i !== card && numeric(f) && headerMatch(f.header!, words) !== null,
  );
  if (operation < 0) return false;
  const roles: (readonly [number, Role])[] = [
    [card, "amount"],
    [operation, "original-amount"],
    [currency, "original-currency"],
  ];
  // The account's own currency column beside the operation's («Валюта платежа», «Billing CCY»).
  // Else, when the operation's column held the role, the other currency column that is no operation's, fee's or balance's.
  const others = facts.flatMap((f, i) => (i !== currency && codes(f) ? [i] : []));
  const own =
    others.find((i) => headerMatch(facts[i]!.header!, PAYMENT_CURRENCY_WORDS) !== null) ??
    (taken.get("currency") === currency
      ? others.find(
          (i) =>
            roleHeaderWord(facts[i]!.header!, "currency") !== null &&
            headerMatch(facts[i]!.header!, currencies) === null &&
            (["balance", "fee"] as const).every((r) => roleHeaderWord(facts[i]!.header!, r) === null),
        )
      : undefined);
  if (own !== undefined) roles.push([own, "currency"]);
  for (const [column, role] of roles) {
    const holder = taken.get(role);
    if (holder !== undefined && holder !== column) assigned.set(holder, "ignore");
    const before = assigned.get(column);
    if (before && before !== role && taken.get(before) === column) taken.delete(before);
    setScore(scored[column]!, role, before ?? role);
    assigned.set(column, role);
    taken.set(role, column);
  }
  // Whole numbers no header calls a rate (a card's last digits) are not checked against the two amounts.
  const rate = taken.get("exchange-rate");
  if (rate !== undefined && !scored[rate]!.get("exchange-rate")?.word) {
    if (facts[rate]!.cells.every((c) => !/[.,]/.test(c))) {
      assigned.set(rate, "ignore");
      taken.delete("exchange-rate");
    }
  }
  return true;
}

/**
 * IMP-06@main-flows FR 1: the currency of the rows is the currency column filled where the amount is. A column of the
 * card's currency printed for some rows beside the operation's currency printed for all of them: the second is the
 * rows' currency, whatever the order of their headers' words. Not for a file with a separate original amount (FR 3 of
 * IMP-02: there the bare currency column is the posted one). `titled` — the amounts are a pair titled by its sides
 * (`titledPair`, or «Debit» and «Credit» alone, #2435): «Transaction Currency» beside it is the rows' currency, as
 * beside the one amount column.
 */
function currencyOfRows(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
  titled: boolean,
): void {
  const amounts = (titled ? (["debit", "credit"] as const) : (["amount"] as const)).flatMap(
    (role) => taken.get(role) ?? [],
  );
  if (amounts.length === 0 || taken.has("original-amount")) return;
  const rows = facts[amounts[0]!]!.cells.map((_, r) =>
    amounts.some((i) => (facts[i]!.cells[r] ?? "").trim() !== ""),
  );
  const cover = (j: number): number => {
    const total = rows.filter(Boolean).length;
    if (total === 0) return 0;
    return facts[j]!.cells.filter((c, r) => rows[r] && c.trim() !== "").length / total;
  };
  const holder = taken.get("currency");
  let best: number | null = null;
  for (const [j, f] of facts.entries()) {
    if (f.part || !(f.kind.kind === "currency" || f.codeLike)) continue;
    const role = assigned.get(j);
    if (role !== "currency" && role !== "original-currency" && role !== "ignore") continue;
    if (best === null || cover(j) > cover(best)) best = j;
  }
  if (best === null || best === holder) return;
  if (holder !== undefined ? cover(best) < cover(holder) + 0.2 : cover(best) < 0.8) return;
  const before = assigned.get(best);
  if (before && SINGLE.has(before) && taken.get(before) === best) taken.delete(before);
  if (holder !== undefined) assigned.set(holder, "ignore");
  setScore(scored[best]!, "currency", "original-currency");
  assigned.set(best, "currency");
  taken.set("currency", best);
}

/**
 * #2336: the chosen amount is a conversion into the currency its header names (`debited.paidColumn`): the paid column is
 * the amount, the converted one is ignored.
 */
function notConverted(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
  readCell: (role: Role, cell: string) => string | null,
): void {
  const [amount, currency] = [taken.get("amount"), taken.get("currency")];
  if (amount === undefined || currency === undefined || taken.has("original-amount")) return;
  const canBeAmount = (j: number): boolean => {
    const f = facts[j]!;
    return (
      !f.part &&
      f.kind.kind === "number" &&
      !!f.header &&
      !notAmountHeader(f.header) &&
      (["balance", "fee", "exchange-rate", "mcc", "reference", "debit", "credit", "date"] as const).every(
        (r) => roleHeaderWord(f.header!, r) === null,
      ) &&
      f.cells.some(isMoneyCell)
    );
  };
  const paid = debited.paidColumn(facts, amount, currency, canBeAmount, (c) => readCell("amount", c));
  if (paid === null) return;
  const before = assigned.get(paid);
  if (before && taken.get(before) === paid) taken.delete(before);
  // The word that named the converted column goes with the role: without one the table is taken for the wide format.
  const from = scored[amount]!.get("amount")!;
  scored[paid]!.set("amount", {
    ...from,
    score: Math.max(from.score, scored[paid]!.get("amount")?.score ?? 0),
  });
  assigned.set(amount, "ignore");
  assigned.set(paid, "amount");
  taken.set("amount", paid);
}

/** The words of a pair score the columns of their side, when the table has both sides. */
function pairWords(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
): void {
  const sides = (["debit", "credit"] as const).map((role) =>
    facts.map((f) => (f.header && f.kind.kind === "number" ? headerMatch(f.header, PAIR_WORDS[role]) : null)),
  );
  const present = (side: 0 | 1) =>
    sides[side]!.some((m) => m !== null) ||
    scored.some((s) => s.get(side === 0 ? "debit" : "credit")?.word !== undefined);
  if (!present(0) || !present(1)) return;
  (["debit", "credit"] as const).forEach((role, side) =>
    sides[side]!.forEach((m, i) => {
      if (m && m.score + 0.3 > (scored[i]!.get(role)?.score ?? 0))
        scored[i]!.set(role, { score: m.score + 0.3, word: m.word });
    }),
  );
}

/** Words that name a sum, and words that may stand beside it and a side's name («NET_CREDIT_AMOUNT»). */
const TITLE_SUM_WORDS: ReadonlySet<string> = new Set(
  ["amount", "sum", "сума", "сумма", "importe", "kwota"].map((w) => normalizeHeaderCell(w)),
);
const TITLE_FILLERS: ReadonlySet<string> = new Set([
  "net",
  "transaction",
  "currency",
  "local",
  "in",
  "of",
  "the",
]);
/** #2283: the names a side has in a title; «expense» and «income» only here, where both sides are asked for. */
const TITLE_WORDS: Readonly<Record<"debit" | "credit", readonly string[]>> = {
  debit: [...HEADER_WORDS.debit, ...PAIR_WORDS.debit, "expense", "expenses"],
  credit: [...HEADER_WORDS.credit, ...PAIR_WORDS.credit, "income"],
};

/** The side a header names and nothing else but words of a sum; null — neither. */
function sideTitle(header: string): { side: "debit" | "credit"; word: string; sum: boolean } | null {
  const words = normalizeHeaderCell(header).split(" ");
  const bare = words.filter((w) => !TITLE_SUM_WORDS.has(w));
  // #2459: the whole name first — the «in» of «Money in» and «Paid in» is no filler.
  for (const rest of [bare.join(" "), bare.filter((w) => !TITLE_FILLERS.has(w)).join(" ")])
    for (const side of ["debit", "credit"] as const) {
      const word = TITLE_WORDS[side].find((p) => normalizeHeaderCell(p) === rest);
      if (word) return { side, word, sum: words.some((w) => TITLE_SUM_WORDS.has(w)) };
    }
  return null;
}

/** Header words of a role that is no sum of the row. */
const NO_AMOUNT = ["exchange-rate", "mcc", "reference"] as const;
/**
 * #2465: beside one filled side another column of numbers may be the row's sum («Сума платежу» beside the account number
 * in «Дебет», «Kwota» beside «Debit»): then an empty side makes no pair. A tax, a balance, a number («UTR No») is none.
 */
function otherAmount(facts: readonly ColumnFacts[], read: (cell: string) => string | null): boolean {
  const numbers = facts.filter((f) => f.kind.kind === "number");
  const found = guards.identifiers(numbers, read);
  return numbers.some(
    (f, k) =>
      !f.part &&
      !(
        f.header &&
        (sideTitle(f.header) !== null || namesOtherSum(f.header) || guards.numberNamed(f.header))
      ) &&
      !(f.header && NO_AMOUNT.some((role) => roleHeaderWord(f.header!, role) !== null)) &&
      (!found.has(k) || namesSum(f.header)),
  );
}

/**
 * IMP-02@PoC FR 9 (#2283): «Debit Amount» beside «Credit Amount» («Expense amount» and «Income amount») are a debit and
 * a credit column: the word «amount» alone would make the first one the amount and read an outflow as money in or as a
 * zero. Only for exactly one column of each side and no plain «Amount» beside them. A row with a sum in both is marked
 * by itself (`readEvents`, #2432), and takes the pair from no other row.
 */
function titledPair(
  facts: readonly ColumnFacts[],
  scored: readonly Scores[],
  read: (cell: string) => string | null,
): boolean {
  const titled = facts.flatMap((f, i) => {
    const title =
      !f.part && f.header && (f.kind.kind === "number" || f.kind.kind === "empty")
        ? sideTitle(f.header)
        : null;
    return title ? [{ i, ...title }] : [];
  });
  const [a, b] = titled;
  if (titled.length !== 2 || !a || !b || a.side === b.side) return false;
  const [first, second] = [facts[a.i]!, facts[b.i]!];
  if (first.kind.kind !== "number" && second.kind.kind !== "number") return false;
  // #2465: «Withdrawal» beside an empty «Deposit» is a pair too — alone it is not read.
  const emptySide = [first, second].some((f) => f.cells.every(holdsNoSum));
  if (!(a.sum || b.sum || emptySide)) return false;
  const amount = (f: ColumnFacts) =>
    f.kind.kind === "number" && !!f.header && onlyAmount(f.header) !== null && sideTitle(f.header) === null;
  const worded = (f: ColumnFacts) =>
    !emptySide && f.kind.kind === "number" && !!f.header && onlyAmount(f.header) !== null;
  if (facts.some((f) => amount(f) || worded(f))) return false;
  if (!(a.sum || b.sum) && otherAmount(facts, read)) return false;
  for (const scores of scored) drop(scores, ["amount", "debit", "credit"]);
  // The pair leaves the amount's role free: «Fee Amount» is still the fee and «BALANCE_AMOUNT» the balance.
  for (const scores of scored)
    if ((["fee", "balance"] as const).some((role) => scores.get(role)?.word)) scores.delete("amount");
  for (const { i, side, word } of titled) {
    scored[i]!.clear();
    scored[i]!.set(side, { score: 0.95, word });
  }
  return true;
}

/**
 * #2465: beside a side that reads («Withdrawal»), a column of numbers («UTR No», «Cheque No», nine digits and more) is
 * no sum, whether the other side is empty or absent.
 */
function noNumberBesideSide(
  facts: readonly ColumnFacts[],
  scored: readonly Scores[],
  read: (cell: string) => string | null,
): void {
  const beside = (names: (header: string) => boolean): boolean =>
    facts.some((f) => f.kind.kind === "number" && !!f.header && names(f.header));
  const titled = beside((h) => sideTitle(h) !== null);
  // «Withdrawal Amt» is no title of a side, yet a cheque's number is no sum beside it either (#2472).
  if (!titled && !beside((h) => namesSide(h, "debit") || namesSide(h, "credit"))) return;
  const numbers = facts.flatMap((f, i) => (f.kind.kind === "number" ? [{ f, i }] : []));
  const found = guards.identifiers(
    numbers.map(({ f }) => f),
    read,
  );
  numbers.forEach(({ f, i }, k) => {
    const numbered = guards.documentNumbers(f) || (titled && (found.has(k) || guards.numberNamed(f.header)));
    if (numbered && !namesSum(f.header))
      drop(scored[i]!, ["amount", "debit", "credit", "balance", "fee", "original-amount", "exchange-rate"]);
  });
}

/**
 * IMP-02@PoC FR 9 (#2510): a column of numbers whose header names no sum does not stand in for a side the header names
 * («Витрата;Разом», «Debit;Points»): with a sum in such a side and no column named as the amount, nothing is the amount,
 * a side or a fee by its cells alone. The column that would have been the amount is no balance or rate either: a running
 * total of expenses is not the account's balance. A column headed by a currency's code («CAD$») names its sums and stays,
 * and so does one that prints its own minus signs (#2465), unless it is the running total of the other columns' sums.
 */
function noStandInForSide(
  facts: readonly ColumnFacts[],
  scored: readonly Scores[],
  read: (cell: string) => string | null,
): void {
  const numbers = facts.filter((f) => f.kind.kind === "number");
  const found = guards.identifiers(numbers, read);
  // «Debit» with account numbers, «Credit card» with «1234» and «Available credit» hold no sums of a side.
  const sides = facts.filter(
    (f, i) =>
      f.kind.kind === "number" &&
      !guards.numberNamed(f.header) &&
      !found.has(numbers.indexOf(f)) &&
      !guards.noSideSums(f) &&
      (["debit", "credit"] as const).some((role) => scored[i]!.get(role)?.word !== undefined) &&
      !f.cells.every(holdsNoSum),
  );
  // A column named as the amount counts when it holds numbers and its name says no other role better («Original amount»).
  const named = facts.some((f, i) => {
    const own = scored[i]!.get("amount");
    return (
      f.kind.kind === "number" &&
      own?.word !== undefined &&
      [...scored[i]!].every(([role, s]) => role === "amount" || !s.word || s.score <= own.score)
    );
  });
  if (sides.length === 0 || named) return;
  const runningTotal = guards.runningTotals(numbers, new Set(sides.map((f) => numbers.indexOf(f))), read);
  const signed = (f: ColumnFacts) =>
    f.cells.some((c) => numberCell(c)?.negative === true) && !runningTotal(numbers.indexOf(f));
  const taken = facts.flatMap((f, i) =>
    scored[i]!.has("amount") && guards.codeHeader(f.header) === null && !signed(f) ? [i] : [],
  );
  // The first of them that no header word names at all would have been the amount.
  const unworded = (i: number) => [...scored[i]!].every(([role, s]) => role === "ignore" || !s.word);
  const first = taken.find(unworded);
  for (const i of taken)
    drop(scored[i]!, [
      "amount",
      "debit",
      "credit",
      "fee",
      ...(i === first ? (["balance", "exchange-rate"] as const) : []),
    ]);
}

/**
 * The debit and the credit columns are both titled by their side and nothing more («Debit», «Transaction Credit»); a side
 * that names its currency («Debit (UAH)») is in that one, not in «Transaction Currency».
 */
const sideTitled = (facts: readonly ColumnFacts[], taken: ReadonlyMap<Role, number>): boolean =>
  (["debit", "credit"] as const).every((side) => {
    const header = facts[taken.get(side) ?? -1]?.header;
    return !!header && sideTitle(header)?.side === side && debited.sumCurrencies(header) === null;
  });

/** «Transaction Debit», «Transaction Debit Amount»: a side of the operation, never the one debited from the account. */
export const namesOperationSide = (header: string): boolean =>
  sideTitle(header) !== null && normalizeHeaderCell(header).split(" ").includes("transaction");

/** The roles whose header words name the amounts of a table: with one of them no pair is guessed from the cells. */
const NAMED_AMOUNT: readonly Role[] = ["amount", "debit", "credit", "original-amount"];

/**
 * IMP-06@main-flows FR 1: no header word names an amount, and exactly one pair of number columns is filled by turns —
 * they are the debit and the credit (see `pairs.ts`) when the balance chain says which is which; it takes its column as
 * the balance. Without a chain no pair is guessed.
 */
function contentPair(
  facts: readonly ColumnFacts[],
  scored: readonly Map<Role, { score: number; word?: string }>[],
  assigned: Map<number, Role>,
  taken: Map<Role, number>,
  readCell: (role: Role, cell: string) => string | null,
): ReadonlySet<number> {
  const none: ReadonlySet<number> = new Set();
  if (scored.some((s) => NAMED_AMOUNT.some((r) => s.get(r)?.word !== undefined))) return none;
  const free = facts.flatMap((f, i) =>
    f.kind.kind === "number" &&
    !f.part &&
    codeColumn(f) === null &&
    ![...scored[i]!].some(([role, s]) => role !== "ignore" && s.word !== undefined)
      ? [i]
      : [],
  );
  const pairs = free.flatMap((i, n) =>
    free.slice(n + 1).flatMap((j) => (exclusivePair(facts[i]!, facts[j]!) ? [[i, j] as const] : [])),
  );
  if (pairs.length !== 1) return none;
  const [i, j] = pairs[0]!;
  const values = (k: number) => facts[k]!.cells.map((c) => readCell("amount", c));
  let chain: { share: number; out: number; in: number; held: number } | null = null;
  for (const [k, f] of facts.entries()) {
    if (k === i || k === j || f.part || f.kind.kind !== "number" || fillOf(f) < 1 - PAIR_LIMITS.maxNone)
      continue;
    const balance = values(k);
    for (const [out, into] of [
      [i, j],
      [j, i],
    ] as const) {
      const share = chainShare(balance, values(out), values(into));
      if (share >= PAIR_LIMITS.minLinkShare && share > (chain?.share ?? 0))
        chain = { share, out, in: into, held: k };
    }
  }
  // Without a balance chain neither the side nor «a pair, not two accounts» (IMP-15@main-flows FR 6) is known: the
  // engine keeps its reading until the owner decides (PR #2183, questions 1 and 2).
  if (!chain) return none;
  const [out, into] = [chain.out, chain.in];
  const give = (column: number, role: Role): void => {
    const before = assigned.get(column);
    if (before && taken.get(before) === column) taken.delete(before);
    const holder = taken.get(role);
    if (holder !== undefined) assigned.set(holder, "ignore");
    scored[column]!.set(role, { score: 0.9 });
    assigned.set(column, role);
    taken.set(role, column);
  };
  // A number column taken for the amount by its cells alone is no amount beside the pair.
  const amount = taken.get("amount");
  if (amount !== undefined) {
    assigned.set(amount, "ignore");
    taken.delete("amount");
  }
  give(out, "debit");
  give(into, "credit");
  if (chain) give(chain.held, "balance");
  return new Set([out, into]);
}

/** The header names a sum of the row: an amount, a side or the operation's amount. */
const namesSum = (header: string | null): boolean =>
  header !== null &&
  (namesSide(header, "debit") ||
    namesSide(header, "credit") ||
    (["amount", "original-amount"] as const).some((r) => roleHeaderWord(header, r) !== null) ||
    onlyAmount(header) !== null);

type Scores = Map<Role, { score: number; word?: string }>;

/** Takes from a column the roles it has by its content alone. */
function drop(scores: Scores, roles: readonly Role[]): void {
  for (const role of roles) if (!scores.get(role)?.word) scores.delete(role);
}

/** Sums of the row by another name than the amount's and the sides' («Amount Paid»; #2427). */
const PAID_WORDS: ReadonlySet<string> = new Set(
  "amount paid|paid amount|amount debited|debited amount|amount credited|credited amount".split("|"),
);
/** A header that names the row's own sum, a side of it included. */
const namesRowSum = (header: string): boolean =>
  onlyAmount(header) !== null || sideTitle(header) !== null || PAID_WORDS.has(normalizeHeaderCell(header));

/** #2427: a sum that is not the operation's: a tax, a commission, a balance or what is still available. */
const OTHER_SUM =
  /(?:^| )(?:tax|vat|gst|tds|пдв|податок|податку|available|доступно|outstanding|limit|ліміт)(?: |$)/u;
const namesOtherSum = (header: string): boolean =>
  OTHER_SUM.test(normalizeHeaderCell(header)) ||
  (["balance", "fee"] as const).some((r) => roleHeaderWord(header, r) !== null);

/**
 * #2290: a column named as the amount whose cells did not read («฿ 450») leaves the rows unread — no numbers under
 * another name take its place, as the amount or as a balance. Not beside debit and credit columns. #2427: the same for
 * an unread side or «Amount Paid» with no sum of the row that reads; a tax or an available balance is no amount then.
 */
function noStandIn(facts: readonly ColumnFacts[], scored: readonly Scores[]): void {
  // A side that holds accounts («Кредит» with an IBAN) is no unread sum: only a number's column stays out beside it.
  const lost = (f: ColumnFacts, names: (header: string) => boolean, accounts = false): boolean =>
    !f.part &&
    f.kind.kind !== "date" &&
    f.header !== null &&
    names(f.header) &&
    guards.unreadNumbers(
      f,
      (c) => numberCell(c) !== null || (!accounts && onlyAmount(f.header!) === null && guards.accountCell(c)),
    );
  const readSum = facts.some((f) => f.kind.kind === "number" && !!f.header && namesRowSum(f.header));
  const unread = facts.some((f) => lost(f, namesRowSum, true));
  const held = facts.some((f) => lost(f, namesRowSum));
  // Beside a sum of the row that reads, only a number's column («UTR No») or another sum may not stand in for the unread.
  const whole = (held && !readSum) || facts.some((f) => lost(f, (h) => onlyAmount(h) !== null));
  // Both sides: «Debit Card No» alone is no pair.
  const sides = (["debit", "credit"] as const).every((side) =>
    facts.some((f) => f.kind.kind === "number" && !!f.header && namesSide(f.header, side)),
  );
  if (!unread || sides) return;
  facts.forEach((f, i) => {
    if (f.kind.kind !== "number" || guards.codeHeader(f.header) !== null) return;
    if (held && f.header !== null && !namesRowSum(f.header) && namesOtherSum(f.header))
      for (const role of ["amount", "debit", "credit", "original-amount"] as const) scored[i]!.delete(role);
    else if (namesSum(f.header) || (!whole && !guards.numberNamed(f.header))) return;
    drop(scored[i]!, ["amount", "debit", "credit", "balance", "fee", "exchange-rate", "original-amount"]);
  });
}

/** #2290: a column of identifiers is no balance and no rate by its content. */
function noIdentifierBalance(
  facts: readonly ColumnFacts[],
  scored: readonly Scores[],
  read: (cell: string) => string | null,
): void {
  const numbers = facts.flatMap((f, i) => (f.kind.kind === "number" ? [{ f, i }] : []));
  const found = guards.identifiers(
    numbers.map(({ f }) => f),
    read,
  );
  numbers.forEach(({ i }, k) => {
    if (found.has(k) && !scored[i]!.get("balance")?.word) drop(scored[i]!, ["balance", "exchange-rate"]);
  });
}

/**
 * #2303: beside a column headed by a currency's code alone («CAD$») and no column named as a sum, a number's column
 * («Cheque Number») is not the amount; of two such currencies filled by turns neither is the other's balance.
 */
function codeAmounts(facts: readonly ColumnFacts[], scored: readonly Scores[]): void {
  const numbers = facts.map((f, i) => ({ f, i })).filter(({ f }) => f.kind.kind === "number");
  const coded = numbers.filter(({ f }) => guards.codeHeader(f.header) !== null);
  if (coded.length === 0 || numbers.some(({ f }) => namesSum(f.header))) return;
  for (const { f, i } of numbers)
    if (guards.numberNamed(f.header)) drop(scored[i]!, ["amount", "debit", "credit", "balance", "fee"]);
  for (const { f, i } of coded)
    if (coded.some((o) => o.i !== i && guards.byTurns(f, o.f)))
      drop(scored[i]!, ["balance", "fee", "debit", "credit", "exchange-rate"]);
}

function decideColumns(
  facts: readonly ColumnFacts[],
  readCell: (role: Role, cell: string, compact?: boolean) => string | null,
  history: boolean,
): ColumnAnalysis[] {
  // A history file keeps its reading (BUD-21): its amount is chosen apart, and the currency must stay that amount's.
  const purchase = hasAccountSide(facts);
  const scored = facts.map((f) => roleScores(f, purchase, history));
  pairWords(facts, scored);
  const titled = !history && titledPair(facts, scored, (c) => readCell("amount", c));
  noIdentifierBalance(facts, scored, (c) => readCell("amount", c));
  if (!history) {
    codeAmounts(facts, scored);
    noStandIn(facts, scored);
    noNumberBesideSide(facts, scored, (c) => readCell("amount", c));
    noStandInForSide(facts, scored, (c) => readCell("amount", c));
  }
  // Greedy: the strongest (column, role) pairs first; a single role goes to one column only.
  const pairs = scored.flatMap((scores, i) => [...scores].map(([role, s]) => ({ i, role, score: s.score })));
  pairs.sort((a, b) => b.score - a.score || a.i - b.i || ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
  const assigned = new Map<number, Role>();
  const taken = new Map<Role, number>();
  for (const { i, role } of pairs) {
    if (assigned.has(i) || (SINGLE.has(role) && taken.has(role))) continue;
    // #694: a file has an amount column or a debit and a credit column. Once the amount is taken, a number column
    // without a debit or credit header word is not a debit or credit by its content alone: two such columns (a zero
    // commission and cashback) would switch the sign to «debit-credit» and import the amounts from them.
    if ((role === "debit" || role === "credit") && taken.has("amount") && !scored[i]!.get(role)?.word)
      continue;
    // A number column is no fee by its content alone once the amount is taken (a converted sum, a balance in another currency).
    if (role === "fee" && taken.has("amount") && !scored[i]!.get(role)?.word) continue;
    assigned.set(i, role);
    if (SINGLE.has(role)) taken.set(role, i);
  }
  const paired = contentPair(facts, scored, assigned, taken, readCell);
  const cardBeside = !history && cardAndOperation(facts, scored, assigned, taken);
  if (!cardBeside) {
    fullerAmount(facts, scored, assigned, taken);
    if (!history) notZeros(facts, scored, assigned, taken, (c) => readCell("amount", c));
    const sides = !history && !taken.has("amount") && sideTitled(facts, taken);
    currencyOfRows(facts, scored, assigned, taken, titled || sides);
    if (!history) notConverted(facts, scored, assigned, taken, readCell);
  }
  if (!history) noZeroBalance(facts, scored, assigned, taken, (c) => readCell("amount", c));
  // A history file reads the column as the row's currency (BUD-21); its pair is told apart by this reading.
  const posted = postedCurrency(facts, assigned, taken);
  const purchaseOnly = posted || history ? null : purchaseCurrency(facts, taken);
  // The card's amount header names its currency: that is why the other currency column is the operation's.
  const inHeader = posted ?? (cardBeside ? headerNamed(facts, taken) : null);
  const moved = posted?.column ?? purchaseOnly?.purchase;
  if (moved !== undefined) {
    // The bare currency column is the original operation's: its score is the one it had as the row's currency.
    const scores = scored[moved]!;
    scores.set("original-currency", { score: scores.get("currency")!.score });
    assigned.set(moved, "original-currency");
    taken.delete("currency");
    taken.set("original-currency", moved);
  }
  const charge = purchaseOnly?.charge;
  if (charge !== undefined) {
    const scores = scored[charge]!;
    scores.set("currency", { score: scores.get("original-currency")!.score });
    assigned.set(charge, "currency");
    taken.set("currency", charge);
  }
  return facts.map((f, i) => {
    const scores = scored[i]!;
    const chosenRole = assigned.get(i) ?? "ignore";
    const examples = f.cells.filter((c) => c.trim() !== "").slice(0, ANALYSIS_LIMITS.examples);
    const hypothesis = (role: Role): Hypothesis<Role> => ({
      value: role,
      label: role,
      score: round2(scores.get(role)?.score ?? 0),
      examples: examples.map((c) => ({ cell: clip(c), reads: readCell(role, c, f.compact) })),
    });
    const evidence: Evidence[] = [];
    const word = scores.get(chosenRole)?.word;
    if (f.part) evidence.push({ code: "date-part", column: f.column, word: f.part });
    else if (word) evidence.push({ code: "header-word", column: f.column, word });
    evidence.push({
      code: "content",
      column: f.column,
      word: f.kind.kind,
      count: f.kind.count,
      of: f.kind.of,
    });
    if (paired.has(i)) evidence.push({ code: "debit-credit-columns", column: f.column });
    if (inHeader?.column === i)
      evidence.push({
        code: "currency-in-header",
        column: facts[inHeader.from]!.column,
        word: inHeader.code,
      });
    const ranked = [...scores].sort((a, b) => b[1].score - a[1].score);
    const better = ranked.find(
      ([role]) => role !== chosenRole && SINGLE.has(role) && taken.has(role) && taken.get(role) !== i,
    );
    if (better && better[1].score > (scores.get(chosenRole)?.score ?? 0))
      evidence.push({ code: "role-taken", word: better[0], column: facts[taken.get(better[0])!]!.column });
    const alternatives = ranked
      .map(([role]) => role)
      .filter((role) => role !== chosenRole)
      .slice(0, ANALYSIS_LIMITS.alternatives)
      .map(hypothesis);
    return {
      column: f.column,
      header: f.header,
      role: { chosen: hypothesis(chosenRole), alternatives, evidence, flags: [] },
    };
  });
}

// ——— Sign (FR 8) ———

export const OUT_VALUES: ReadonlySet<string> = new Set([
  "дт",
  "дебет",
  "d",
  "dr",
  "debit",
  "списання",
  "витрата",
  "-",
  "out",
]);
export const IN_VALUES: ReadonlySet<string> = new Set([
  "кт",
  "кредит",
  "c",
  "cr",
  "credit",
  "зарахування",
  "надходження",
  "+",
  "in",
]);

/** A direction-mark column: exactly two distinct words, one of an outflow and one of an inflow. */
function isDirectionColumn(cells: readonly string[]): boolean {
  const seen = new Set(cells.map((c) => c.trim().toLowerCase()).filter((c) => c !== ""));
  return (
    seen.size === 2 && [...seen].some((v) => OUT_VALUES.has(v)) && [...seen].some((v) => IN_VALUES.has(v))
  );
}

function decideSign(
  columns: readonly ColumnAnalysis[],
  facts: readonly ColumnFacts[],
  read: (cell: string) => NumberCell | null,
  render: (cell: NumberCell, negate: boolean) => string | null,
): Decision<SignMode> | null {
  const byRole = (role: Role) => columns.findIndex((c) => c.role.chosen.value === role);
  const debit = byRole("debit");
  const credit = byRole("credit");
  const amount = byRole("amount");
  const hypothesis = (value: SignMode, score: number, examples: Example[]): Hypothesis<SignMode> => ({
    value,
    label: value,
    score: round2(score),
    examples,
  });
  if (debit >= 0 && credit >= 0) {
    const cells = facts[debit]!.cells.filter((c) => read(c)).slice(0, ANALYSIS_LIMITS.examples);
    const show = (negate: boolean) => cells.map((c) => ({ cell: clip(c), reads: render(read(c)!, negate) }));
    return decide(
      [hypothesis("debit-credit", 0.9, show(true)), hypothesis("as-printed", 0.1, show(false))],
      [{ code: "debit-credit-columns", column: facts[debit]!.column, word: String(facts[credit]!.column) }],
    );
  }
  if (amount < 0) return null;
  const values = facts[amount]!.cells.filter((c) => read(c));
  const negatives = values.filter((c) => read(c)!.negative);
  const shown = [...negatives.slice(0, 1), ...values].filter((c, i, all) => all.indexOf(c) === i);
  const show = (negate: boolean) =>
    shown.slice(0, ANALYSIS_LIMITS.examples).map((c) => ({ cell: clip(c), reads: render(read(c)!, negate) }));
  if (negatives.length > 0)
    return decide(
      [hypothesis("as-printed", 0.9, show(false)), hypothesis("invert", 0.1, show(true))],
      [
        {
          code: "negative-amounts",
          column: facts[amount]!.column,
          count: negatives.length,
          of: values.length,
          example: negatives[0]!.trim(),
        },
      ],
    );
  const indicator = facts.find(
    (f, i) => i !== amount && f.kind.kind === "text" && isDirectionColumn(f.cells),
  );
  if (indicator) {
    const rowsOf = facts[amount]!.cells;
    const examples = rowsOf
      .map((c, row) => ({ c, mark: indicator.cells[row]!.trim() }))
      .filter(({ c }) => read(c))
      .slice(0, ANALYSIS_LIMITS.examples)
      .map(({ c, mark }) => ({
        cell: clip(`${mark} ${c}`),
        reads: render(read(c)!, OUT_VALUES.has(mark.toLowerCase())),
      }));
    return decide(
      [hypothesis("indicator", 0.8, examples), hypothesis("as-printed", 0.2, show(false))],
      [{ code: "indicator-column", column: indicator.column }],
    );
  }
  return decide(
    [hypothesis("as-printed", 0.5, show(false)), hypothesis("invert", 0.4, show(true))],
    [{ code: "no-negative-amounts", column: facts[amount]!.column, count: values.length }],
    ["all-positive"],
  );
}

// ——— Currency (FR 8: evidence only) ———

function decideCurrency(columns: readonly ColumnAnalysis[], facts: readonly ColumnFacts[]): CurrencyAnalysis {
  const column = columns.findIndex((c) => c.role.chosen.value === "currency");
  if (column >= 0) {
    const counts = new Map<string, number>();
    for (const c of facts[column]!.cells) {
      const code = currencyOf(c);
      if (code !== null) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const codes = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      mode: "column",
      code: codes.length === 1 ? codes[0]![0] : null,
      evidence: codes.map(([code, count]) => ({
        code: "currency-column" as const,
        column: facts[column]!.column,
        word: code,
        count,
      })),
    };
  }
  const pair = columns.some((c) => c.role.chosen.value === "original-amount");
  for (const f of facts) {
    const code = f.header ? headerCurrency(f.header) : null;
    const role = columns[facts.indexOf(f)]!.role;
    // Beside a purchase, a converted sum («SUM in EUR») taken for a balance by its cells alone does not say the
    // charge's currency: it is asked.
    const converted =
      pair && role.chosen.value === "balance" && namesAccountAmount(withoutCurrency(f.header!));
    if (code && !converted && ["amount", "balance", "debit", "credit"].includes(role.chosen.value))
      return { mode: "file", code, evidence: [{ code: "currency-in-header", column: f.column, word: code }] };
  }
  return { mode: "unknown", code: null, evidence: [{ code: "no-currency" }] };
}

// ——— The table ———

/** What the caller knows about the file besides its cells (IMP-06@import FR 10, FR 11). */
export interface AnalysisContext {
  /** The file's locale (a BCP 47 tag): settles a Persian or Hijri year, and thousands against fractions. */
  readonly locale?: string;
  /** The currency the caller names for the file (a recipe's fixed currency, the account's): a hint of FR 11. */
  readonly currencyHint?: string;
  /**
   * The history reading (BUD-21) asks which columns can be the amount itself: the card's and the operation's amounts
   * are not told apart for it (`cardAndOperation` is for a statement's rows).
   */
  readonly history?: boolean;
  /** The rows whose currency codes tell a currency without fractions (FR 11); default `preambleRows` of the table. */
  readonly preamble?: readonly (readonly string[])[];
}

/**
 * The analysis of a read table. `headerRow` and `firstRow` are 0-based (as `readDelimitedFile` gives them); the
 * result is 1-based.
 */
export function analyzeTable(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow = 0,
  context: AnalysisContext = {},
): StatementAnalysis {
  const from = headerRow === null ? firstRow : headerRow + 1;
  const data = rows.slice(from).filter((r) => filled(r) >= 2);
  const header = headerRow === null ? null : rows[headerRow]!;
  // The rows the columns' facts are told from: a header repeated below holds no values (`dataRows` still counts it).
  const valued = header === null ? data : data.filter((r) => !repeatsHeader(r, header));
  const sample = valued.slice(0, ANALYSIS_LIMITS.sampleRows);
  const width = Math.max(header?.length ?? 0, ...sample.map((r) => r.length), 0);
  const tableEvidence: Evidence[] =
    headerRow === null
      ? [{ code: "no-header-row" }]
      : [{ code: "header-row", row: headerRow + 1, count: filled(header!) }];
  if (headerRow !== null && headerRow > firstRow)
    tableEvidence.push({ code: "rows-before-header", count: headerRow - firstRow });
  tableEvidence.push({ code: "data-rows", count: data.length });
  // IMP-06@main-flows FR 1: the date in three columns, by the headers' words or by the cells (a mixed-language table).
  const dateParts = detectDateParts(
    valued,
    valued.map((_, i) => i),
    Array.from({ length: width }, (_, i) => header?.[i]?.trim() || null),
  );
  const partOf = (column: number): ColumnFacts["part"] =>
    dateParts === null ? undefined : (["day", "month", "year"] as const)[dateParts.columns.indexOf(column)];
  const printedColumns = Array.from({ length: width }, (_, i) => {
    const cells = sample.map((r) => blankPlaceholder(r[i] ?? ""));
    const h = header?.[i]?.trim();
    const part = partOf(i + 1);
    // Header words are matched on the first characters only: a longer header is not a bank's column name.
    const name = h ? h.slice(0, ANALYSIS_LIMITS.headerChars) : null;
    // «20260301» is also a number: a date only without a header or under a date's header, never under an id's.
    const compact =
      isCompactDateColumn(cells) &&
      (name === null || headerMatch(name, [...HEADER_WORDS.date, ...HEADER_WORDS["value-date"]]) !== null);
    return { cells, name, compact, printed: kindOf(cells, name), part };
  });
  // A column without a header is weaker evidence: its 8 digits are dates only where nothing else dates the rows.
  const dated =
    dateParts !== null ||
    printedColumns.some((c) => c.printed.kind === "date" || (c.compact && c.name !== null));
  const printedFacts: ColumnFacts[] = printedColumns.map((c, i) => {
    const { cells, name, part, printed } = c;
    const compact = c.compact && (name !== null || !dated);
    const filledCells = cells.filter((x) => x.trim() !== "").length;
    return {
      column: i + 1,
      header: name,
      cells,
      kind: compact ? { kind: "date", count: filledCells, of: filledCells } : printed,
      ...(compact ? { compact } : {}),
      codeLike: cells.some((x) => x.trim() !== "") && cells.every((x) => x.trim() === "" || isCodeLike(x)),
      ...(part ? { part } : {}),
    };
  });
  const facts = chargesBeside(printedFacts);
  const dateSamples = facts
    .filter((f) => f.kind.kind === "date")
    .flatMap((f) =>
      f.cells.flatMap((text) => {
        const cell = dateCell(text, f);
        return cell ? [{ text: text.trim(), cell }] : [];
      }),
    );
  const dates = decideDates(dateSamples, context.locale);
  const numberSamples = facts
    .filter((f) => f.kind.kind === "number")
    .flatMap((f) =>
      f.cells.flatMap((text) => (numberCell(text) ? [{ text: text.trim(), cell: numberCell(text)! }] : [])),
    );
  const zeroDecimal = zeroDecimalSource({
    ...(context.currencyHint !== undefined ? { hint: context.currencyHint } : {}),
    headers: (header ?? []).map((h) => h.trim().slice(0, ANALYSIS_LIMITS.headerChars)),
    preamble: (context.preamble ?? preambleRows(rows, firstRow, headerRow)).flat(),
    texts: facts.filter((f) => f.kind.kind !== "number").flatMap((f) => f.cells),
    ...(context.locale !== undefined ? { locale: context.locale } : {}),
  });
  const numbers = decideNumbers(numberSamples, zeroDecimal);
  const decimal = numbers?.chosen.value.decimalSeparator ?? ",";
  const readCell = (role: Role, cell: string, compact = false): string | null => {
    const kinds = EXPECTS[role];
    if (role !== "ignore" && kinds.includes("date") && dates) {
      const d = dateCell(cell, { compact });
      return d ? readDate(d, dates.chosen.value.order, context.locale) : null;
    }
    if (role !== "ignore" && kinds[0] === "number") {
      const n = numberCell(cell);
      return n ? (readNumber(n, decimal)?.value ?? null) : null;
    }
    if (role === "currency" || role === "original-currency") return currencyOf(cell);
    return clip(cell);
  };
  const columns = decideColumns(facts, readCell, context.history === true);
  const render = (cell: NumberCell, negate: boolean): string | null => {
    const value = readNumber({ ...cell, negative: false }, decimal)?.value;
    if (value === undefined) return null;
    const negative = cell.negative !== negate;
    return negative && !/^0(?:\.0*)?$/.test(value) ? `-${value}` : value;
  };
  const sign = decideSign(columns, facts, numberCell, render);
  return {
    table: {
      headerRow: headerRow === null ? null : headerRow + 1,
      dataRows: data.length,
      evidence: tableEvidence,
    },
    columns,
    dates,
    numbers,
    sign,
    currency: decideCurrency(columns, facts),
    ...(dateParts ? { dateParts } : {}),
  };
}
