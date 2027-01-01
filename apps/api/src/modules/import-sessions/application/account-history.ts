// ENG-09@engine FR 9: before memory's hints are kept, the file is compared with the operations the account already has
// and with where its previous statement ended. Pure but for the two ports, each asked at most once.
import { maskText } from "../domain/mask.ts";
import { Decimal } from "@willowsum/domain-kernel";
import { normalizeDescription } from "../../duplicate-matching/index.ts";
import type { EngineAnswers, EngineReading } from "../../file-parsers/index.ts";

/** FR 9 ✱: fewer shared operations than this prove nothing, neither way. */
const MIN_SHARED = 3;
/** FR 9 ✱: the file continues the previous statement when its first date is this close to that statement's last. */
const CONTINUES_DAYS_BEFORE = 3;
const CONTINUES_DAYS_AFTER = 45;
/** A lead's choice: one chance match contradicts nothing; this many, and most of those compared, do. */
const MIN_CONTRADICTING = 2;

/** One imported operation of the account, as the bank gave it: the sum is signed. */
export interface AccountOperation {
  readonly date: string;
  readonly amount: Decimal;
  readonly currency: string;
  readonly description: string | null;
}

/** The names of the hints a comparison may take back. */
export type CheckedField =
  "date-order" | "primary-date" | "direction" | "amount" | "balance" | "balance-meaning";

export interface Offer {
  readonly table: number;
  readonly field: string;
  readonly answers: EngineAnswers;
}

export interface CheckInput {
  /** The reading with memory's hints: the «stored reading» of FR 9. */
  readonly current: EngineReading;
  /** The reading without hints: it tells which other readings of a date the file has. */
  readonly reading: EngineReading;
  /** Tables that are not of the account. */
  readonly skip: ReadonlySet<number>;
  readonly person: EngineAnswers;
  readonly offers: readonly Offer[];
  /** The description of a row as an import would keep it. */
  readonly descriptions: ReadonlyMap<number, string | null>;
  /** The account's only currency, for a row that prints none; null — it has several. */
  readonly currency: string | null;
  /** The account is a card or a loan. */
  readonly debt: boolean;
  /** The account's imported operations of these days; null — more than are read. */
  readonly operations: (from: string, to: string) => Promise<readonly AccountOperation[] | null>;
  /** The last day of the account's previous statement; null — none. */
  readonly previousEnd: () => Promise<string | null>;
}

export interface CheckResult {
  /** False — the card says «not checked against previous operations». */
  readonly checked: boolean;
  /** Hints not to be filled: «differs this time». */
  readonly differs: ReadonlySet<CheckedField>;
}

const DAY = 86_400_000;
const shifted = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

/** The same digits with the day and the month the other way round; null — that is no date. */
function swapped(date: string): string | null {
  const [year, month, day] = date.split("-") as [string, string, string];
  return Number(day) <= 12 ? `${year}-${day}-${month}` : null;
}

interface Row {
  readonly table: number;
  readonly record: number;
  /** The date of the stored reading. */
  readonly date: string | null;
  /** Its date in the other readings of the file. */
  readonly others: readonly string[];
  readonly sum: Decimal;
  readonly key: string;
}

const keyOf = (description: string, sum: Decimal, currency: string) =>
  JSON.stringify([description, sum.abs().toFixed(), currency]);

/** The rows of the account's tables that can be compared: a sum, a currency and a description. */
function rowsOf(input: CheckInput) {
  const out: Row[] = [];
  const days: string[] = [];
  const otherOrder: (string | null)[] = [];
  let orderOpen = false;
  // Looked up by table: a hostile file has tens of thousands of them.
  const opened = new Map<number | null, Set<string>>();
  for (const { table, field } of input.reading.open) {
    const fields = opened.get(table);
    if (fields) fields.add(field);
    else opened.set(table, new Set([field]));
  }
  const unhinted = new Map(input.reading.tables.map((x) => [x.firstRecord, x]));
  for (const table of input.current.tables) {
    const t = table.firstRecord;
    if (input.skip.has(t)) continue;
    const open = opened.get(t);
    const swaps = open?.has("date-order") ?? false;
    orderOpen ||= swaps;
    const plain = new Map(
      open?.has("primary-date") || swaps
        ? unhinted.get(t)?.operations.map((o) => [o.record, o.date] as const)
        : [],
    );
    for (const operation of table.operations) {
      const { record, row, date, amount } = operation;
      if (date !== null) {
        days.push(date);
        if (swaps) otherOrder.push(swapped(date));
      }
      const currency = operation.currency ?? input.currency;
      // Both sides of the comparison under one mask: a text stored before the stronger one still matches.
      const description = normalizeDescription(maskText(input.descriptions.get(row) ?? operation.text));
      if (amount === null || currency === null || description === "") continue;
      const sum = new Decimal(amount);
      const base = [date, plain.get(record)].filter((d): d is string => !!d);
      const all = swaps ? base.flatMap((d) => [d, swapped(d) ?? d]) : base;
      const others = [...new Set(all)].filter((d) => d !== date);
      out.push({ table: t, record, date, others, sum, key: keyOf(description, sum, currency) });
    }
  }
  return { rows: out, days, otherOrder, orderOpen };
}

interface Match {
  readonly row: Row;
  readonly operation: AccountOperation;
  readonly storedDate: boolean;
}

/**
 * Each operation of the account pairs with one row at most. Looked up by description, sum, day and side, so the work
 * grows with the rows and the operations, not with their product. Exact pairs are taken first.
 */
function matched(rows: readonly Row[], operations: readonly AccountOperation[]): Match[] {
  const held = new Map<string, AccountOperation[]>();
  const slot = (key: string, date: string, negative: boolean) => `${negative ? "-" : "+"}${date}${key}`;
  for (const operation of operations) {
    const { description, amount, currency, date } = operation;
    const at = slot(
      keyOf(normalizeDescription(maskText(description)), amount, currency),
      date,
      amount.isNegative(),
    );
    const list = held.get(at);
    if (list) list.push(operation);
    else held.set(at, [operation]);
  }
  const out: Match[] = [];
  const done = new Set<Row>();
  for (const storedDate of [true, false]) {
    for (const sameSide of [true, false]) {
      for (const row of rows) {
        if (done.has(row)) continue;
        const negative = row.sum.isNegative() === sameSide;
        for (const date of storedDate ? (row.date === null ? [] : [row.date]) : row.others) {
          const operation = held.get(slot(row.key, date, negative))?.pop();
          if (!operation) continue;
          done.add(row);
          out.push({ row, operation, storedDate });
          break;
        }
      }
    }
  }
  return out;
}

/** How the balance moved on each record, where the order of the rows and both balances are known. */
function movements({ current }: CheckInput): Map<number, Decimal> {
  const out = new Map<number, Decimal>();
  for (const { operations, chronological } of current.tables) {
    if (!chronological) continue;
    const balances = new Map(operations.map((o) => [o.record, o.balance]));
    for (let i = 1; i < chronological.length; i++) {
      const before = balances.get(chronological[i - 1]!);
      const after = balances.get(chronological[i]!);
      if (before != null && after != null) out.set(chronological[i]!, new Decimal(after).minus(before));
    }
  }
  return out;
}

/** Whether a table's balance grows with a debt; null — not told. */
function growsWithDebt(input: CheckInput): (table: number) => boolean | null {
  const offered = new Map<number, string>();
  for (const { table, answers } of input.offers) {
    const told = answers.tables?.[String(table)]?.moneyOrDebt;
    if (told && !offered.has(table)) offered.set(table, told);
  }
  return (table) => {
    const told = input.person.tables?.[String(table)]?.moneyOrDebt ?? offered.get(table);
    if (told !== undefined) return told === "debt";
    return input.debt ? null : false;
  };
}

const contradicts = (bad: number, of: number) => bad >= MIN_CONTRADICTING && bad * 2 > of;

/** Told by the whole file or by one table with enough shared operations: another table's rows do not outvote it. */
function contradicted(of: readonly Match[], bad: (match: Match) => boolean): boolean {
  const tables = new Map<number, { of: number; bad: number }>();
  let all = 0;
  for (const match of of) {
    const count = tables.get(match.row.table) ?? { of: 0, bad: 0 };
    tables.set(match.row.table, count);
    count.of++;
    if (!bad(match)) continue;
    count.bad++;
    all++;
  }
  return (
    contradicts(all, of.length) ||
    [...tables.values()].some((t) => t.of >= MIN_SHARED && contradicts(t.bad, t.of))
  );
}

export async function checkAgainstAccount(input: CheckInput): Promise<CheckResult> {
  const { rows, days, otherOrder, orderOpen } = rowsOf(input);
  const all = rows.flatMap((r) => [...(r.date === null ? [] : [r.date]), ...r.others]).sort();
  const operations = all.length > 0 ? await input.operations(all[0]!, all.at(-1)!) : [];
  if (operations === null) return { checked: false, differs: new Set() };
  const pairs = matched(rows, operations);
  const shared = pairs.length >= MIN_SHARED;

  // The previous statement is continued by the stored order, by the other one, by both or by neither.
  let stored = false;
  let other = false;
  const swappable = otherOrder.length > 0 && otherOrder.every((d) => d !== null);
  if (orderOpen && days.length > 0) {
    const end = await input.previousEnd();
    if (end !== null) {
      const from = shifted(end, -CONTINUES_DAYS_BEFORE);
      const to = shifted(end, CONTINUES_DAYS_AFTER);
      const continues = (dates: readonly string[]) => {
        const first = dates.reduce((a, b) => (a < b ? a : b));
        return first >= from && first <= to;
      };
      stored = continues(days);
      other = swappable && continues(otherOrder as string[]);
    }
  }

  const differs = new Set<CheckedField>();
  if (!shared) {
    if (other && !stored) differs.add("date-order");
    return { checked: false, differs };
  }
  const dated = pairs.filter((p) => p.row.date !== null);
  if (contradicted(dated, (p) => !p.storedDate)) differs.add("date-order").add("primary-date");
  // FR 9: a previous statement only the other order continues says so too.
  if (other && !stored) differs.add("date-order");

  const sign = contradicted(
    pairs,
    ({ row, operation: { amount } }) => !amount.isZero() && row.sum.isNegative() !== amount.isNegative(),
  );
  if (sign) differs.add("direction");

  const moved = movements(input);
  const debtOf = growsWithDebt(input);
  const compared: Match[] = [];
  const against = new Set<Match>();
  for (const pair of pairs) {
    const { row, operation } = pair;
    const delta = moved.get(row.record);
    const debt = debtOf(row.table);
    if (delta === undefined || debt === null || delta.isZero()) continue;
    if (!delta.abs().equals(operation.amount.abs())) continue;
    compared.push(pair);
    if (!delta.equals(debt ? operation.amount.negated() : operation.amount)) against.add(pair);
  }
  const balance = contradicted(compared, (p) => against.has(p));
  if (balance) differs.add("direction").add("balance").add("balance-meaning");

  // The roles are one answer: it goes when two columns are what gives the sign, or when it brings the balance.
  for (const { table, answers } of input.offers) {
    const roles = answers.tables?.[String(table)]?.roles;
    if (!roles) continue;
    if ((sign && typeof roles.amount !== "number") || (balance && roles.balance !== null))
      differs.add("amount").add("balance");
  }
  // FR 9: a previous statement both orders continue says so whatever is shared.
  return { checked: !(stored && other), differs };
}
