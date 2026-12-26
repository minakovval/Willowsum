// Synthetic statements with a known truth about what changed the account, and the five checks of the money of the
// search. No real bank and no real data. The same seed gives the same statement.
import { Decimal } from "@willowsum/domain-kernel";

import { day, input } from "./fixtures.test-helper.ts";
import {
  searchTable,
  type SearchInput,
  type SearchOperation,
  type SearchResult,
  type TableAnswers,
} from "./search.ts";
import { readingsToShow } from "./variants.ts";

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
    chance: (p: number) => next() < p,
    pick: <T>(all: readonly T[]) => all[below(all.length)]!,
  };
}

interface Truth {
  readonly currency: string;
  /** Signed. */
  readonly debited: Decimal;
  /** Without a sign, only where another money than the account's was spent. */
  readonly bought: { readonly value: Decimal; readonly code: string } | null;
}

export interface Statement {
  readonly layout: string;
  readonly cells: string[][];
  readonly more: Partial<SearchInput>;
  readonly truth: ReadonlyMap<number, Truth>;
  readonly account: string;
  /** One account that holds several currencies: each row is in its own. */
  readonly multi: boolean;
  /** The column of the debited amount, and every column of numbers one may take for it. */
  readonly amountColumn: number | { out: number; in: number };
  readonly others: readonly number[];
  readonly balanceColumn: number | null;
}

const RATE: Record<string, string> = { EUR: "1", CHF: "1.06", USD: "0.92", GBP: "1.17", PLN: "0.23" };
const print = (value: Decimal): string => value.toFixed(2).replace(".", ",");

export function statementOf(seed: number): Statement {
  const r = random(seed);
  const layout = r.pick(["single", "billing", "converted", "card", "pair"]);
  const account = layout === "converted" ? "EUR" : r.pick(["EUR", "CHF", "USD"]);
  const multi = (layout === "single" || layout === "pair") && r.chance(0.4);
  const foreignShare = r.pick([0, 0.2, 0.5, 1]);
  const emptyShare = layout === "billing" || layout === "card" ? r.pick([0, 0, 0.3, 0.9]) : 0;
  const count = 3 + r.below(8);
  // A file without codes is of one currency; a purchase in another one then stands in a column of its own.
  const codes = multi || r.chance(0.8);
  const newest = r.chance(0.3);
  const lines = r.chance(0.35) ? [`Account ${account}`] : [];
  // A single column whose rows are all of one foreign code says nothing of the account: the person has named it.
  const chosen =
    r.chance(0.6) || (lines.length === 0 && (layout === "single" || layout === "pair")) ? account : null;
  const billingCodes = codes && r.chance(0.3);

  const rows = Array.from({ length: count }, (_, i) => {
    // With one number column and no codes the file cannot tell a purchase from a debit.
    const share = codes || (layout !== "single" && layout !== "pair") ? foreignShare : 0;
    const code = r.chance(share) ? r.pick(Object.keys(RATE).filter((c) => c !== account)) : account;
    const sign = r.chance(0.2) ? 1 : -1;
    const spent = new Decimal(String(500 + r.below(20_000))).dividedBy(100);
    const converted = spent.times(RATE[code]!).dividedBy(RATE[account]!).toDecimalPlaces(2).plus("0.01");
    const debited = code === account ? spent : converted;
    // A billing column without one figure is no column of numbers.
    const empty = i > 0 && r.chance(emptyShare);
    return { day: day(newest ? count - i : i), code, sign, spent, debited, empty };
  });
  const chained = !multi && rows.every((row) => !row.empty) && r.chance(0.35);
  let running = new Decimal("10000");
  const after: Decimal[] = [];
  for (const row of newest ? [...rows].reverse() : rows) {
    running = running.plus((multi ? row.spent : row.debited).times(row.sign));
    after.push(running);
  }
  if (newest) after.reverse();

  const truth = new Map<number, Truth>();
  rows.forEach((row, i) => {
    const bought = !multi && row.code !== account ? { value: row.spent, code: row.code } : null;
    truth.set(i + 1, {
      currency: multi ? row.code : account,
      debited: (multi ? row.spent : row.debited).times(row.sign),
      bought,
    });
  });

  let header: string[];
  let body: string[][];
  let amountColumn: Statement["amountColumn"] = 2;
  let others: number[] = [];
  const signed = (row: (typeof rows)[number], value: Decimal) => print(value.times(row.sign));
  const code = (row: (typeof rows)[number]) => (codes ? row.code : "");
  if (layout === "single") {
    header = ["Date", "Text", "Amount", "Currency"];
    body = rows.map((row) => [row.day, "Shop", signed(row, row.spent), code(row)]);
  } else if (layout === "billing") {
    header = ["Date", "Text", "Original amount", "Original currency", "Billing amount"];
    body = rows.map((row) => [
      row.day,
      "Shop",
      signed(row, row.spent),
      code(row),
      row.empty ? "" : signed(row, row.debited),
    ]);
    if (billingCodes) {
      header.push("Billing currency");
      body.forEach((cells, i) => cells.push(rows[i]!.empty ? "" : account));
    }
    amountColumn = 4;
    others = [2];
  } else if (layout === "converted") {
    header = ["Date", "Text", "Amount", "Currency", "Amount in EUR"];
    body = rows.map((row) => [row.day, "Shop", signed(row, row.spent), code(row), signed(row, row.debited)]);
    amountColumn = 4;
    others = [2];
  } else if (layout === "card") {
    header = [
      "Дата",
      "Опис",
      "Сума операції",
      "Валюта операції",
      "Сума в валюті картки",
      `SUM in ${account}`,
    ];
    body = rows.map((row) => [
      row.day,
      "Shop",
      signed(row, row.spent),
      code(row),
      row.empty ? "" : signed(row, row.debited),
      row.empty ? "" : signed(row, row.debited),
    ]);
    amountColumn = 4;
    others = [2, 5];
  } else {
    header = ["Date", "Text", "Debit", "Credit", "Currency"];
    body = rows.map((row) => [
      row.day,
      "Shop",
      row.sign < 0 ? print(row.spent) : "",
      row.sign > 0 ? print(row.spent) : "",
      code(row),
    ]);
    const out = rows.some((row) => row.sign < 0);
    const back = rows.some((row) => row.sign > 0);
    amountColumn = out && back ? { out: 2, in: 3 } : out ? 2 : 3;
  }
  // A single number column of a card prints the purchase: what was debited for a foreign row is not in the file.
  let column: number | null = null;
  if (chained && (layout === "billing" || layout === "converted" || layout === "card")) {
    column = header.length;
    header.push("Balance");
    body.forEach((cells, i) => cells.push(print(after[i]!)));
  }
  return {
    layout,
    cells: [header, ...body],
    more: { lines, chosenCurrency: chosen },
    truth,
    account,
    multi,
    amountColumn,
    others,
    balanceColumn: column,
  };
}

/** Numbers of the invariants: (а) silent wrong, (б) purchase as amount, (в) lost record, (г) truth, (д) variant. */
export type Failure = "a" | "b" | "c" | "d" | "e";

export interface Checked {
  readonly failures: readonly { readonly invariant: Failure; readonly note: string }[];
  /** Operations checked by (г), and variants by (д). */
  readonly reached: number;
  readonly variants: number;
}

export function check(seed: number): Checked {
  const s = statementOf(seed);
  const own = input(s.cells, s.more);
  const failures: { invariant: Failure; note: string }[] = [];
  const fail = (invariant: Failure, note: string) => failures.push({ invariant, note });
  const table = own.table.firstRecord;
  const run = (answers?: Omit<TableAnswers, "table">) =>
    searchTable(answers ? { ...own, answers: { table, ...answers } } : own);

  const isPurchase = (o: SearchOperation) => {
    const truth = s.truth.get(o.record)!;
    return (
      !!truth.bought &&
      o.currency === truth.currency &&
      !!o.amount &&
      o.amount.abs().equals(truth.bought.value) &&
      !truth.bought.value.equals(truth.debited.abs())
    );
  };
  const right = (o: SearchOperation) => {
    const truth = s.truth.get(o.record)!;
    return o.currency === truth.currency && (!o.amount || o.amount.equals(truth.debited));
  };
  const everyRecord = (result: SearchResult, note: string) => {
    if (!result.reading) return;
    const read = result.reading.operations.map((o) => o.record);
    const rest = result.report.map((row) => row.record);
    const all = new Set([...read, ...rest]);
    if (all.size !== read.length + rest.length || [...s.truth.keys()].some((record) => !all.has(record))) {
      fail("c", `${note} ${read.join()} / ${rest.join()}`);
    }
  };
  const look = (result: SearchResult, note: string, silent: boolean) => {
    everyRecord(result, note);
    for (const operation of result.reading?.operations ?? []) {
      if (operation.currency === null) continue;
      if (isPurchase(operation)) fail("b", `${note} row ${operation.record}`);
      if (silent && result.open.length === 0 && !right(operation)) {
        fail("a", `${note} row ${operation.record} ${operation.amount?.toFixed(2)} ${operation.currency}`);
      }
    }
  };

  const roles = { amount: s.amountColumn, balance: s.balanceColumn };
  look(run(), "no answers", true);
  look(run({ roles }), "roles", true);
  for (const column of s.others) {
    try {
      look(run({ roles: { amount: column, balance: null } }), `column ${column}`, false);
    } catch (error) {
      // A column that holds the same figures as another is no role of its own.
      if ((error as { code?: string }).code !== "ANSWER_INVALID") throw error;
    }
  }

  // (г): the truth is reached by answering what is open.
  let reached = 0;
  try {
    const answers: { -readonly [K in keyof TableAnswers]?: TableAnswers[K] } = { roles };
    let result = run(answers);
    if (result.open.some((field) => field.field === "direction")) {
      // A lone debit column prints what went out without a sign.
      const value = s.layout === "pair" && s.amountColumn === 2 ? "reversed" : "as-marked";
      answers.direction = [{ field: "table", value }];
      result = run(answers);
      const sides = result.directionRecords.flatMap((record, row) =>
        result.direction!.rows[row]!.amount
          ? []
          : [
              {
                field: "row" as const,
                row: record,
                value: s.truth.get(record)!.debited.isNegative() ? "out" : "in",
              } as const,
            ],
      );
      if (result.open.some((field) => field.field === "direction") && sides.length > 0) {
        answers.direction = [...answers.direction, ...sides];
        result = run(answers);
      }
    }
    if (result.money!.currency.basis !== "proof") {
      answers.currency = s.multi ? { kind: "by-row", rest: null } : { kind: "one", code: s.account };
      result = run(answers);
    }
    if (result.money!.typable.length > 0) {
      answers.debited = result.money!.typable.map((record) => ({
        record,
        value: s.truth.get(record)!.debited,
      }));
      result = run(answers);
    }
    everyRecord(result, "truth");
    const operations = result.reading!.operations;
    if (operations.length !== s.truth.size) fail("d", `${operations.length} of ${s.truth.size} rows`);
    for (const operation of operations) {
      reached += 1;
      const truth = s.truth.get(operation.record)!;
      if (!operation.amount || !right(operation)) {
        fail("d", `row ${operation.record} ${operation.amount?.toFixed(2)} ${operation.currency}`);
      }
      // The purchase is kept wherever the file prints it in a column of its own.
      const printed = s.others.length > 0 && s.cells[0]!.some((name) => /currency|валюта/i.test(name));
      const coded = s.cells[operation.record]!.includes(truth.bought?.code ?? "?");
      if (truth.bought && printed && coded && operation.original?.currency !== truth.bought.code) {
        fail("d", `row ${operation.record} purchase ${operation.original?.currency}`);
      }
    }
  } catch (error) {
    fail("d", `refused ${(error as { code?: string }).code}`);
  }

  // (д): a variant reads exactly what it shows.
  let variants = 0;
  const shown = readingsToShow(own);
  if (shown.kind === "rows") {
    for (const variant of shown.variants) {
      variants += 1;
      const result = searchTable({ ...own, answers: variant.answers });
      look(result, "variant", false);
      const by = new Map(result.reading?.operations.map((o) => [o.record, o]));
      for (const read of variant.reads) {
        if (!read) continue;
        const o = by.get(read.record);
        if (!result.reading) continue;
        const same =
          o &&
          o.currency === read.currency &&
          o.amount?.toString() === read.amount?.toString() &&
          o.original?.amount.toString() === read.original?.amount.toString() &&
          o.original?.currency === read.original?.currency;
        if (!same) fail("e", `row ${read.record}`);
      }
    }
  }
  return { failures, reached, variants };
}
