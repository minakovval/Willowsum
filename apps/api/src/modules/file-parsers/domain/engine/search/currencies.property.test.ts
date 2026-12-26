// Random invented statements with a known truth, in one or two currencies, each with its own named balance (ENG-06
// FR 3): amounts are proven only when they are the whole true reading, and never where the file counts two moneys.
// PROPERTY_RUNS and PROPERTY_FROM (the first seed) set a heavy run.
import { describe, expect, it } from "vitest";

import { day, search, uncovered } from "./fixtures.test-helper.ts";
import { SearchError, type SearchResult } from "./search.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 1200);
const FROM = Number(process.env.PROPERTY_FROM ?? 1);

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    chance: (n: number) => below(n) === 0,
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const print = (cents: number, mark: "," | "."): string => {
  const size = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(size / 100)}${mark}${String(size % 100).padStart(2, "0")}`;
};

/**
 * `two`: a debit and credit pair where some rows print both; `once`: exactly one row does, one that a balance link
 * checks. `fee` and `triple`: a fee column beside the amounts, taken off beside them (ENG-03 FR 8).
 */
const SHAPES = ["signed", "pair", "two", "once", "fee", "triple"] as const;
type Shape = (typeof SHAPES)[number];

interface Column {
  readonly header: string;
  readonly cells: string[];
  /** A figure that a bank may fail to print well. */
  readonly figure?: boolean;
}

/** One money of the file: its columns and what each row moves, in cents. */
function money(r: Random, count: number, currency: string, scale: number, shape: Shape, seldom: boolean) {
  const pool = r.pick([[100, 200], [100, 250, 375, 5000, 1], [999, 1999, 299, 15_000, 7, 4321], null]);
  const constant = r.chance(12);
  const zeros = r.chance(4);
  const onlyOut = r.chance(5);
  const edge = r.pick([0, count - 1, r.below(count)]);
  // Whole amounts beside the word of a local unit, which is no currency sign and no code.
  const unit = r.chance(8) ? r.pick([" Ft", " kr", " Kč"]) : "";
  const unitBalance = unit && r.chance(2) ? unit : "";
  // Debits that grow by exactly 1, printed whole, as row numbers are.
  const steps = r.chance(8) ? 1 + r.below(2_000) : 0;
  const once = 1 + r.below(count - 1);
  let debits = 0;
  const rows = Array.from({ length: count }, (_, i) => {
    const size = constant ? 500 : pool && r.chance(2) ? r.pick(pool) : 1 + r.below(20_000);
    const drawn = zeros && i > 1 && r.chance(5) ? 0 : size * scale;
    const value = unit ? drawn * 100 : drawn;
    const coming = (shape !== "signed" && shape !== "fee" && i < 2 ? i === 0 : r.chance(4)) && !onlyOut;
    const amount = coming ? value : steps ? -(steps + debits++) * 100 : -value;
    const fee = (shape === "fee" || shape === "triple") && r.chance(3) ? (1 + r.below(300)) * scale : 0;
    const both = shape === "once" ? i === once : shape === "two" && (i === edge || r.chance(10));
    const extra = both ? (1 + r.below(900)) * scale * (unit ? 100 : 1) : 0;
    const out = (amount < 0 ? -amount : 0) + extra;
    const into = (amount > 0 ? amount : 0) + extra;
    return { amount, fee, out, into, moved: amount - fee };
  });
  const mark: "," | "." = r.chance(6) ? "." : ",";
  const column = (header: string, cell: (row: (typeof rows)[number]) => string): Column => ({
    header: currency ? `${header} ${currency}` : header,
    cells: rows.map(cell),
    figure: true,
  });
  /** A figure as this money prints it: whole with its unit word, or whole where the debits are steps. */
  const figure = (cents: number, word = unit): string =>
    (word || steps) && cents % 100 === 0 ? `${cents / 100}${word}` : `${print(cents, mark)}${word}`;
  const side = (value: number) => (value === 0 ? "" : figure(value));
  const fees = column(r.pick(["Fee", "Commission", "Комісія"]), (row) =>
    row.fee === 0 ? r.pick(["", print(0, mark)]) : print(row.fee, mark),
  );
  const zero = r.chance(5) ? print(0, mark) : "";
  const sides = [
    column("Debit", (row) => side(row.out) || zero),
    column("Credit", (row) => side(row.into) || zero),
  ];
  const signed = column(r.pick(["Amount", "Sum", "Сума", "Operation"]), (row) => figure(row.amount));
  const amounts =
    shape === "signed"
      ? [signed]
      : shape === "fee"
        ? [signed, fees]
        : shape === "triple"
          ? [...sides, fees]
          : sides;
  let balance = (5_000 + r.below(5_000)) * 100 * scale * (unit ? 100 : 1);
  const after = rows.map((row) => (balance += row.moved));
  const gaps = r.chance(3) ? r.pick([2, 3, 6]) : 0;
  // The balance of a second money may stand only every few rows.
  const every = seldom ? 5 + r.below(12) : 0;
  const offset = every ? r.below(every) : 0;
  const printed = after.map((value, i) =>
    (every ? i % every !== offset : gaps && r.chance(gaps)) ? "" : figure(value, unitBalance),
  );
  const unreadEdge = r.chance(12) ? r.pick([0, count - 1]) : null;
  if (unreadEdge !== null) printed[unreadEdge] = "?";
  const header = r.pick(["Balance", "Saldo", "Account balance", "Залишок", "Solde"]);
  return {
    truth: rows.map(({ moved, amount, fee }) => ({ moved, amount, fee })),
    amounts,
    balance: { header: currency ? `${header} ${currency}` : header, cells: printed, figure: true },
    after,
    mark,
    gaps,
    /** Constant amounts and rows that move nothing leave many files without a proof. */
    varied: !constant && !zeros,
    /** Every amount and balance is printed the usual way. */
    plain: !unit && !steps && unreadEdge === null,
  };
}

/** One row in cents: what the account moved by, the printed amount and the fee beside it. */
interface Truth {
  readonly moved: number;
  readonly amount: number;
  readonly fee: number;
}

interface File {
  readonly cells: string[][];
  /**
   * By currency, what each data row moves, in the order of the file. A second money without one printed balance is only
   * a column beside the first, and is not listed.
   */
  readonly truths: readonly (readonly Truth[])[];
  /** No cell is spoiled: what a person answers can be held against the truth. */
  readonly honest: boolean;
  /** One money in a shape the engine reads: varied amounts, all cells readable, every balance printed. */
  readonly simple: boolean;
  readonly label: string;
}

function file(seed: number): File {
  const r = random(seed);
  const two = r.chance(2);
  const seldom = two && r.chance(5);
  const count = seldom ? 12 + r.below(30) : 2 + r.below(r.chance(6) ? 30 : 12);
  const shapes = [r.pick(SHAPES), ...(two ? [r.pick(SHAPES)] : [])];
  const scales = two
    ? r.pick([
        [1, 41],
        [41, 1],
        [1, 3],
        [1, 1],
      ])
    : [1];
  const names = two ? ["HUF", "EUR"] : [r.pick(["", "EUR"])];
  const moneys = shapes.map((shape, i) => money(r, count, names[i]!, scales[i]!, shape, seldom && i === 1));
  const oneDay = r.chance(12);
  const columns: Column[] = [
    { header: "Date", cells: Array.from({ length: count }, (_, i) => day(oneDay ? 0 : i)) },
    ...moneys.flatMap((own) => [...own.amounts, own.balance]),
  ];
  let extras = false;
  if (!two && r.chance(3)) {
    const [own] = moneys;
    const hold = r.pick([0, 500, 20_000]);
    const changing = r.chance(4);
    const cells = own!.after.map((value, i) =>
      own!.balance.cells[i] === ""
        ? ""
        : print(value - hold - (changing && r.chance(5) ? 100 : 0), own!.mark),
    );
    columns.push({ header: "Available balance", cells, figure: true });
  }
  if (r.chance(2)) {
    columns.push({ header: "Details", cells: Array.from({ length: count }, () => r.pick(["Shop", "Cafe"])) });
  }
  if (r.chance(5)) {
    extras = true;
    columns.push({ header: "Ref", cells: Array.from({ length: count }, () => String(1000 + r.below(9000))) });
  }
  if (r.chance(8)) {
    columns.push({ header: "№", cells: Array.from({ length: count }, (_, i) => String(i + 1)) });
  }
  if (r.chance(10)) {
    extras = true;
    columns.push({
      header: r.pick(["Cashback", "Bonus"]),
      cells: Array.from({ length: count }, () => "0,00"),
    });
  }
  let spoiled = false;
  if (r.chance(4)) {
    const figures = columns.filter((column) => column.figure);
    for (let n = r.below(3); n >= 0; n--) {
      const column = r.pick(figures);
      const how = r.below(3);
      const row = r.below(count);
      for (let i = 0; i < count; i++) {
        const cell = column.cells[i]!;
        if (cell === "" || (how < 2 ? i !== row && !r.chance(8) : false)) continue;
        spoiled = true;
        // Not read at all, the other decimal mark, or a letter stuck to it.
        column.cells[i] =
          how === 0 ? "?" : how === 1 ? cell.replace(/[.,]/, (m) => (m === "," ? "." : ",")) : `${cell}x0`;
      }
    }
  }
  const order = columns.map((_, i) => i);
  if (r.chance(2)) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = r.below(i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
  }
  const newest = r.chance(3);
  const inOrder = <T>(list: readonly T[]) => (newest ? [...list].reverse() : [...list]);
  const rows = inOrder(Array.from({ length: count }, (_, i) => order.map((c) => columns[c]!.cells[i]!)));
  return {
    cells: [order.map((c) => columns[c]!.header), ...rows],
    truths: moneys
      .filter((own) => moneys.length === 1 || own.balance.cells.some((cell) => cell !== ""))
      .map((own) => inOrder(own.truth)),
    honest: !spoiled,
    simple:
      !two &&
      !spoiled &&
      !extras &&
      moneys[0]!.plain &&
      moneys[0]!.varied &&
      moneys[0]!.gaps === 0 &&
      (shapes[0] === "signed" || shapes[0] === "pair"),
    label: `${shapes.join("+")}${newest ? " newest-first" : ""}`,
  };
}

const proven = (result: SearchResult) => result.open.length === 0 || result.amount !== null;

const sizeOf = (cents: number): string => print(Math.abs(cents), ".");

/**
 * Every row that moves money is read with its true size. While the direction of a row is open, its printed amount and
 * fee stand apart, and the fee is never taken to be in the amount.
 */
function isTruth(result: SearchResult, truth: readonly Truth[]): boolean {
  const { reading, direction } = result;
  if (!reading || !direction) return false;
  const read = new Map(reading.operations.map((o, i) => [o.record, [o, direction.rows[i]!] as const]));
  return truth.every(({ moved, amount, fee }, row) => {
    const found = read.get(row + 1);
    if (!found) return moved === 0;
    const [operation, { magnitude, marks }] = found;
    // A row with both a debit and a credit is marked and given no amount: it claims none.
    if (marks.includes("two-values")) return true;
    if (operation.amount) return operation.amount.abs().toFixed(2) === sizeOf(moved);
    if (fee !== 0 && (result.feeIncluded === true || !operation.fee?.equals(sizeOf(fee)))) return false;
    return magnitude?.abs().toFixed(2) === sizeOf(amount);
  });
}

/** The answer of an honest person: what is proven already, else the file as printed. */
const signsAsPrinted = ({ direction }: SearchResult): "as-marked" | "reversed" =>
  direction!.rule?.basis === "proof" && direction!.rule.value === "reversed" ? "reversed" : "as-marked";

/** With the fee told to be beside the amounts and the signs as printed, every amount is what the account moved by. */
function answeredFee(cells: readonly (readonly string[])[], truth: readonly Truth[]): boolean {
  if (truth.every(({ fee }) => fee === 0)) return true;
  const found = search(cells);
  const asked = (field: string) => found.open.some((open) => open.field === field);
  // Without the columns or a question about the fee there is nothing to answer here.
  if (found.amount === null || !(asked("fee") || found.feeIncluded === false)) return true;
  const result = search(cells, {
    answers: {
      table: found.table,
      feeIncluded: false,
      ...(asked("direction") && { direction: [{ field: "table", value: signsAsPrinted(found) }] }),
    },
  });
  return (result.reading?.operations ?? []).every(
    (o) => !o.amount || o.amount.toFixed(2) === print(truth[o.record - 1]!.moved, "."),
  );
}

/** The columns of the first money, where the engine reads its shape. */
function rolesOf(header: readonly string[]) {
  const at = (pattern: RegExp) => header.findIndex((name) => pattern.test(name));
  const balance = at(/^(Balance|Saldo|Account balance|Залишок|Solde)\b/);
  const out = at(/^Debit\b/);
  const single = at(/^(Amount|Sum|Сума|Operation)\b/);
  return { amount: out < 0 ? single : { out, in: at(/^Credit\b/) }, balance };
}

/** Also with the roles a person tells: there is then a reading where the search proves none. */
function silent(cells: readonly (readonly string[])[], found: SearchResult): boolean {
  if (uncovered(found).length > 0) return true;
  try {
    const answers = { table: found.table, roles: rolesOf(cells[0]!) };
    return uncovered(search(cells, { answers })).length > 0;
  } catch (error) {
    // A spoiled column may be no figures, and then takes no role.
    if (error instanceof SearchError) return false;
    throw error;
  }
}

export function flaw(cells: readonly (readonly string[])[], truths: File["truths"]): string | null {
  const result = search(cells);
  if (silent(cells, result)) return "an operation has no amount and no open field";
  if (!proven(result)) return null;
  if (truths.length > 1) return "one of two moneys is proven";
  return isTruth(result, truths[0]!) ? null : "proven amounts are not the true ones";
}

describe("property: statements in one or two currencies", () => {
  it(
    "ENG-06@engine FR 3: only the whole true reading of one money is ever proven",
    { timeout: 600_000 },
    () => {
      let simple = 0;
      let simpleProven = 0;
      const failed: string[] = [];
      for (let seed = FROM; seed < FROM + RUNS; seed++) {
        const made = file(seed);
        const [first, second] = made.truths;
        let answered = false;
        try {
          answered = made.honest && !!first && !second && !answeredFee(made.cells, first);
        } catch (error) {
          failed.push(`seed ${seed} (${made.label}): ${String(error)}`);
        }
        const why = flaw(made.cells, made.truths) ?? (answered ? "a true answer gives a false amount" : null);
        if (why) failed.push(`seed ${seed} (${made.label}): ${why}`);
        if (failed.length >= 20) break;
        // A few rows seldom pass the thresholds of ENG-06 FR 4: the floor is told of longer files.
        if (!made.simple || made.cells.length <= 8) continue;
        simple++;
        if (proven(search(made.cells))) simpleProven++;
      }
      if (process.env.PROPERTY_RUNS)
        console.info(`proven ${simpleProven} of ${simple} simple files of 8 rows and more`);
      expect(failed).toEqual([]);
      // The property means nothing if the search proves nothing.
      expect(simpleProven).toBeGreaterThan(simple * 0.8);
    },
  );
});
