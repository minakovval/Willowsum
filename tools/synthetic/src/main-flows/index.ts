import { Decimal } from "@willowsum/domain-kernel";
import { addDays } from "../family/calendar.ts";
import { date, num, text, type XlsxCell } from "../family/xlsx.ts";
import { Rng } from "../random.ts";
import { workbook } from "./workbook.ts";

/**
 * The four file shapes of the main-flows release (G20 part 1, IMP-15, IMP-08; Q-071 «в», Q-074 «а»): invented
 * tables of the same form as a household's own spreadsheets, which are personal data and never committed.
 *   account-column  — one CSV, an «Account» column in every row
 *   sheets-account  — one workbook, one sheet per account
 *   sheets-year     — one workbook, one sheet per year: the sheets are NOT accounts
 *   category        — one CSV with a category column (some cells empty), a breakdown by category
 *   accounts-wide   — one CSV, one column per account (the wide format), a row per date
 * Amounts are decimal strings built from integer cents, sums are Decimal, never floats (NFR-06). The same seed
 * gives the same bytes. Names: «Synthetic …» only.
 */
export type Shape = "account-column" | "sheets-account" | "sheets-year" | "category" | "accounts-wide";

export interface MainFlowsAccount {
  readonly name: string;
  readonly currency: "UAH" | "EUR" | "USD";
}
export interface MainFlowsTransaction {
  /** Position among the data rows of the sheet (1-based, header excluded); the row on the sheet is `headerRow + row`. */
  readonly row: number;
  readonly sheet: string | null;
  readonly date: string;
  readonly account: string | null;
  readonly description: string;
  readonly category: string | null;
  readonly amount: string;
}
export interface SheetTruth {
  readonly name: string;
  readonly kind: "account" | "year";
  readonly account: string | null;
  readonly rows: number;
  readonly sum: string;
}
export interface MainFlowsFile {
  readonly path: string;
  readonly shape: Shape;
  readonly format: "csv" | "xlsx";
  readonly encoding: "utf-8" | null;
  readonly delimiter: "," | null;
  readonly headerRow: 1;
  readonly columns: readonly string[];
  readonly rowCount: number;
  readonly sum: string;
  /** Distinct accounts the importer must offer on the «Accounts» step; empty when the file has none. */
  readonly accounts: readonly { readonly name: string; readonly currency: string; readonly rows: number; readonly sum: string }[];
  readonly sheets: readonly SheetTruth[];
  readonly categories: readonly { readonly name: string; readonly rows: number; readonly sum: string }[];
  /** Rows with an empty category cell (category shape only). */
  readonly uncategorized: number;
  readonly transactions: readonly MainFlowsTransaction[];
}
export interface MainFlowsTruth {
  readonly generator: "willowsum-synthetic-main-flows";
  readonly version: 1;
  readonly synthetic: true;
  readonly seed: string;
  readonly accounts: readonly MainFlowsAccount[];
  readonly files: readonly MainFlowsFile[];
}
export interface MainFlowsFileBytes {
  readonly file: MainFlowsFile;
  readonly bytes: Buffer;
}
export interface MainFlowsDataset {
  readonly truth: MainFlowsTruth;
  readonly files: readonly MainFlowsFileBytes[];
}

export const MAIN_FLOWS_ACCOUNTS: readonly MainFlowsAccount[] = [
  { name: "Synthetic Card", currency: "UAH" },
  { name: "Synthetic Cash", currency: "UAH" },
  { name: "Synthetic Savings", currency: "UAH" },
];
export const MAIN_FLOWS_CATEGORIES = ["Groceries", "Transport", "Home", "Health", "Leisure", "Salary"] as const;

const SHOPS = ["Synthetic Market", "Synthetic Pharmacy", "Synthetic Fuel", "Synthetic Cafe", "Synthetic Cinema", "Synthetic Utilities"];
const BOM = "";

/** «12345» cents → «123.45»; negative keeps the sign. */
function fromCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = String(Math.abs(cents)).padStart(3, "0");
  return `${sign}${abs.slice(0, -2)}.${abs.slice(-2)}`;
}
const sumOf = (values: readonly string[]) => values.reduce((s, v) => s.plus(new Decimal(v)), new Decimal("0")).toFixed(2);

interface Raw {
  date: string;
  account: string;
  description: string;
  category: string | null;
  amount: string;
}

/** `count` transactions for one account over `days` days from `start`, sorted by date. */
function raws(rng: Rng, account: string, start: string, days: number, count: number, categorized: boolean): Raw[] {
  const result: Raw[] = [];
  for (let i = 0; i < count; i++) {
    const income = rng.int(1, 100) <= 12;
    const category = income ? "Salary" : rng.pick(MAIN_FLOWS_CATEGORIES.slice(0, 5));
    result.push({
      date: addDays(start, rng.int(0, days - 1)),
      account,
      description: income ? "Synthetic Employer payroll" : `${rng.pick(SHOPS)} #${rng.int(100, 999)}`,
      category: categorized && rng.int(1, 100) > 10 ? category : null,
      amount: fromCents(income ? rng.int(500_00, 4000_00) : -rng.int(20_00, 1500_00)),
    });
  }
  return result.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.description < b.description ? -1 : 1));
}

function csvLine(fields: readonly string[]): string {
  return fields.map((f) => (/[",\r\n]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f)).join(",");
}
const csv = (lines: readonly (readonly string[])[]) => Buffer.from(`${BOM}${lines.map(csvLine).join("\n")}\n`, "utf8");

function tx(row: number, r: Raw, sheet: string | null, withAccount: boolean): MainFlowsTransaction {
  return { row, sheet, date: r.date, account: withAccount ? r.account : null, description: r.description, category: r.category, amount: r.amount };
}

function summarize(
  path: string,
  shape: Shape,
  format: "csv" | "xlsx",
  columns: readonly string[],
  transactions: readonly MainFlowsTransaction[],
  sheets: readonly SheetTruth[],
  uncategorizedCount: number,
): MainFlowsFile {
  const accountNames = MAIN_FLOWS_ACCOUNTS.map((a) => a.name).filter((n) => transactions.some((t) => t.account === n));
  const accountsOut = accountNames.map((name) => {
    const own = transactions.filter((t) => t.account === name);
    return { name, currency: MAIN_FLOWS_ACCOUNTS.find((a) => a.name === name)!.currency, rows: own.length, sum: sumOf(own.map((t) => t.amount)) };
  });
  const categoryNames = [...new Set(transactions.map((t) => t.category).filter((c): c is string => c !== null))].sort();
  return {
    path,
    shape,
    format,
    encoding: format === "csv" ? "utf-8" : null,
    delimiter: format === "csv" ? "," : null,
    headerRow: 1,
    columns,
    rowCount: transactions.length,
    sum: sumOf(transactions.map((t) => t.amount)),
    accounts: accountsOut,
    sheets,
    categories: categoryNames.map((name) => {
      const own = transactions.filter((t) => t.category === name);
      return { name, rows: own.length, sum: sumOf(own.map((t) => t.amount)) };
    }),
    uncategorized: uncategorizedCount,
    transactions,
  };
}

function accountColumn(seed: string): MainFlowsFileBytes {
  const rng = new Rng(`${seed}|account-column`);
  const all = MAIN_FLOWS_ACCOUNTS.flatMap((a, i) => raws(rng, a.name, "2025-03-01", 90, 18 + i * 4, false)).sort((a, b) =>
    a.date === b.date ? (a.account < b.account ? -1 : 1) : a.date < b.date ? -1 : 1,
  );
  const columns = ["Date", "Account", "Description", "Amount", "Currency"];
  const currency = (n: string) => MAIN_FLOWS_ACCOUNTS.find((a) => a.name === n)!.currency;
  const bytes = csv([columns, ...all.map((r) => [r.date, r.account, r.description, r.amount, currency(r.account)])]);
  return { file: summarize("account-column.csv", "account-column", "csv", columns, all.map((r, i) => tx(i + 1, r, null, true)), [], 0), bytes };
}

function sheetsByAccount(seed: string): MainFlowsFileBytes {
  const rng = new Rng(`${seed}|sheets-account`);
  const columns = ["Date", "Description", "Amount"];
  const transactions: MainFlowsTransaction[] = [];
  const sheets: SheetTruth[] = [];
  const book = MAIN_FLOWS_ACCOUNTS.map((a, i) => {
    const rows = raws(rng, a.name, "2025-03-01", 90, 15 + i * 5, false);
    const own = rows.map((r, k) => tx(k + 1, r, a.name, true));
    transactions.push(...own);
    sheets.push({ name: a.name, kind: "account", account: a.name, rows: rows.length, sum: sumOf(rows.map((r) => r.amount)) });
    const cells: XlsxCell[][] = [columns.map(text), ...rows.map((r) => [date(r.date), text(r.description), num(r.amount)])];
    return { name: a.name, rows: cells };
  });
  return { file: summarize("sheets-by-account.xlsx", "sheets-account", "xlsx", columns, transactions, sheets, 0), bytes: workbook(book) };
}

function sheetsByYear(seed: string): MainFlowsFileBytes {
  const rng = new Rng(`${seed}|sheets-year`);
  const columns = ["Date", "Description", "Amount"];
  const transactions: MainFlowsTransaction[] = [];
  const sheets: SheetTruth[] = [];
  const book = ["2023", "2024", "2025"].map((year, i) => {
    const rows = raws(rng, "Synthetic Card", `${year}-01-01`, 365, 20 + i * 3, false);
    transactions.push(...rows.map((r, k) => tx(k + 1, r, year, false)));
    sheets.push({ name: year, kind: "year", account: null, rows: rows.length, sum: sumOf(rows.map((r) => r.amount)) });
    const cells: XlsxCell[][] = [columns.map(text), ...rows.map((r) => [date(r.date), text(r.description), num(r.amount)])];
    return { name: year, rows: cells };
  });
  return { file: summarize("sheets-by-year.xlsx", "sheets-year", "xlsx", columns, transactions, sheets, 0), bytes: workbook(book) };
}

function categoryBreakdown(seed: string): MainFlowsFileBytes {
  const rng = new Rng(`${seed}|category`);
  const rows = raws(rng, "Synthetic Card", "2025-01-01", 180, 60, true);
  const columns = ["Date", "Description", "Category", "Amount"];
  const bytes = csv([columns, ...rows.map((r) => [r.date, r.description, r.category ?? "", r.amount])]);
  const transactions = rows.map((r, i) => tx(i + 1, r, null, false));
  return {
    file: summarize("category-breakdown.csv", "category", "csv", columns, transactions, [], rows.filter((r) => r.category === null).length),
    bytes,
  };
}

function accountsWide(seed: string): MainFlowsFileBytes {
  const rng = new Rng(`${seed}|accounts-wide`);
  const names = MAIN_FLOWS_ACCOUNTS.map((a) => a.name);
  const columns = ["Date", "Description", ...names];
  const lines: string[][] = [columns];
  const transactions: MainFlowsTransaction[] = [];
  let row = 0;
  for (let d = 0; d < 40; d++) {
    const filled = names.filter(() => rng.int(1, 100) <= 40);
    if (filled.length === 0) continue;
    row++;
    const day = addDays("2025-03-01", d * 2);
    const description = rng.pick(SHOPS);
    const cells = names.map((n) => (filled.includes(n) ? fromCents(rng.int(1, 100) <= 15 ? rng.int(500_00, 4000_00) : -rng.int(20_00, 1500_00)) : ""));
    lines.push([day, description, ...cells]);
    names.forEach((n, i) => {
      if (cells[i] !== "") transactions.push({ row, sheet: null, date: day, account: n, description, category: null, amount: cells[i]! });
    });
  }
  return { file: summarize("accounts-as-columns.csv", "accounts-wide", "csv", columns, transactions, [], 0), bytes: csv(lines) };
}

/** The five acceptance files and their ground truth. Same seed → same bytes. */
export function generateMainFlows(seed = "willowsum"): MainFlowsDataset {
  const files = [accountColumn(seed), sheetsByAccount(seed), sheetsByYear(seed), categoryBreakdown(seed), accountsWide(seed)];
  return {
    truth: {
      generator: "willowsum-synthetic-main-flows",
      version: 1,
      synthetic: true,
      seed,
      accounts: MAIN_FLOWS_ACCOUNTS,
      files: files.map((f) => f.file),
    },
    files,
  };
}
