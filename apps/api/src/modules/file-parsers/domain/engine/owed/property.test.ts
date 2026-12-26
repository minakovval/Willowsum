// Random accounts with a known truth (ENG-05 FR 7): money or debt is never proven other than the true one, and no row
// gets a proven direction other than the true one, except where the file cannot tell (`Hidden` below says when). Even there, most rows the file shows as spending or as
// purchases are never applied as income without a question.
// PROPERTY_RUNS × 20 tables, from seed PROPERTY_FROM.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { BalanceMeaning, DirectionCell, DirectionRow } from "../direction/decide.ts";
import { answerOwed, decideOwed, type Owed, type OwedInput } from "./decide.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 500);
const FROM = Number(process.env.PROPERTY_FROM ?? 1);

/** A small seeded generator (mulberry32), so a failure repeats. */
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

/** `natural`: an expense has a minus; `inverted`: it is printed above zero; `unsigned`: no sign at all; `types`: a column of types says it. */
const FORMS = ["natural", "inverted", "unsigned", "columns", "marks", "types"] as const;

function table(seed: number) {
  const r = random(seed);
  const account = r.pick(["money", "debt"] as const);
  const form = r.pick(FORMS);
  const count = r.chance(4) ? 1 + r.below(6) : 7 + r.below(12);
  const pool = r.pick([
    ["1", "2"],
    ["5", "7", "11", "13", "0.01"],
    ["10", "20", "30", "40", "50"],
    ["54.20", "12", "33.10", "7.45", "81", "19.99", "200"],
  ]);
  const skew = r.pick([2, 4, 6]);
  const withNeutral = r.chance(8);
  const operations = Array.from({ length: count }, () => {
    const out = !r.chance(skew);
    const size = new Decimal(r.pick(pool));
    // A neutral row prints an amount and moves nothing; a reversal is a negative value in its own column.
    const still = withNeutral && r.chance(6);
    const reversal = form === "columns" && r.chance(20);
    const money = still ? new Decimal(0) : out !== reversal ? size.negated() : size;
    return { out, size, still, reversal, money };
  });
  // A debt may be printed as what is owed or as money below zero.
  const below = account === "debt" && r.chance(3);
  const truthMeans: BalanceMeaning = account === "money" || below ? "money" : "debt";
  const turn = truthMeans === "money" ? 1 : -1;
  const before = r.chance(6);
  const opening = new Decimal(account === "money" ? r.pick(["1000", "0", "-50"]) : "300").times(
    account === "debt" && below ? -1 : 1,
  );
  let balance = opening;
  const balances: (Decimal | null)[] = operations.map(({ money }) => {
    const earlier = balance;
    balance = balance.plus(money.times(turn));
    return before ? earlier : balance;
  });
  const noise = r.below(10);
  const spoiled = r.below(count);
  const none = noise === 0;
  const sparse = noise === 1;
  // A misprint that no row's amount explains.
  const misprint = noise === 2;
  if (none) balances.fill(null);
  if (sparse) balances.forEach((_, i) => r.chance(3) && (balances[i] = null));
  if (misprint && balances[spoiled]) balances[spoiled] = balances[spoiled].plus("0.003");

  const columnNames = r.pick([
    ["Debit", "Credit"],
    ["A", "B"],
  ]);
  const value = (v: Decimal, word: string | null = null): DirectionCell => ({
    value: v,
    sign: v.isNegative() ? "minus" : null,
    word,
  });
  const typeNames = r.pick([
    ["Purchase", "Repayment"],
    ["Debit", "Returned"],
    ["Kind 1", "Kind 2"],
  ]);
  const purchaseShare = r.pick([0, 0, 1, 2]);
  let rows: (DirectionRow & { description: string; linked: boolean; marked: boolean; spending: boolean })[] =
    operations.map(({ out, size, still, reversal }, i) => {
      const signed = out ? size.negated() : size;
      const cells =
        form === "columns"
          ? out
            ? [value(reversal ? size.negated() : size), null]
            : [null, value(reversal ? size.negated() : size)]
          : form === "marks"
            ? [value(size, out ? "DR" : "CR")]
            : [value(form === "natural" ? signed : form === "inverted" ? signed.negated() : size)];
      const bought = out && !reversal && purchaseShare > 0 && (purchaseShare === 2 || r.chance(2));
      return {
        cells,
        type: still ? "Neutral" : form === "types" ? (out ? typeNames[0]! : typeNames[1]!) : null,
        // No link looks at the oldest row.
        linked: i > 0,
        balance: balances[i]!,
        description: bought ? "POS SHOP" : r.chance(15) ? "Purchase refund" : "Transfer 4471",
        // Printed with a minus, a DR or in the debit column: what the file shows as spending.
        marked:
          cells.some((c) => c?.value.isNegative()) ||
          (form === "marks" && out) ||
          (form === "types" && out && !still && typeNames[0] === "Debit") ||
          (form === "columns" && columnNames[0] === "Debit" && !!cells[0]),
        // Raises what is owed.
        spending: out && !reversal && !still,
      };
    });
  let truth = operations.map(({ money }) => money);
  let day = 1;
  let dates = rows.map(() => `2026-01-${String((day += r.below(2))).padStart(2, "0")}`);
  if (r.chance(2)) {
    rows = rows.reverse();
    truth = truth.reverse();
    dates = dates.reverse();
  }
  const undated = r.chance(8);
  const ends = r.chance(4);
  const chosen = r.pick([account, account, account === "money" ? "debt" : "money", null] as const);
  const line = account === "debt" && r.chance(4) ? r.pick(["Credit limit 5000", "Мінімальний платіж"]) : null;
  const input: OwedInput = {
    rows,
    headers: form === "columns" ? columnNames : ["Amount"],
    opening: ends ? opening : null,
    closing: ends ? balance : null,
    headerContradicts: r.chance(15),
    dateColumns: undated ? [] : [[dates]],
    others: [],
    chosen,
    named: r.chance(4) ? r.pick(["money", "debt"] as const) : null,
    lines: [line ?? r.pick(["Statement", "Overdraft limit 100", "Balance"])],
    descriptions: rows.map((row) => row.description),
  };
  const most = (of: (row: (typeof rows)[number]) => boolean) => {
    const these = rows.filter((row) => row.linked && of(row));
    return these.filter((row) => row.spending).length * 2 > these.length;
  };
  const sureDates = !undated && new Set(dates).size > 1;
  const links = balances.filter((b) => b !== null).length - 1;
  // A debt printed above zero, loaded into a money account, shows itself in a line, or in balances that can be read
  // (every one printed and right, the dates giving the order, links enough) under which most spending rows, or most
  // purchases, come in. Anything else is `Hidden`: no reader of this file can tell it from money, or these rules
  // cannot.
  const shows =
    line !== null ||
    (sureDates &&
      noise > 2 &&
      !withNeutral &&
      !before &&
      links >= 6 &&
      new Set(truth.map((t) => t.abs().toFixed())).size >= 3 &&
      (most((row) => row.marked) || most((row) => row.description !== "Transfer 4471")));
  const says = rows.map((row) => ({
    marked: row.marked,
    bought: row.description !== "Transfer 4471" || row.type === "Purchase",
  }));
  return { input, truth, truthMeans, shows, says };
}

/** What the person, knowing the account, says of the figure the card shows. */
function answerFor(owed: Owed, truth: BalanceMeaning): BalanceMeaning {
  const { figure, row } = owed.question!.example;
  const shown = figure === "balance" ? owed.input.rows[row!]!.balance! : owed.input[figure]!;
  return shown.isNegative() ? (truth === "money" ? "debt" : "money") : truth;
}

describe("property: money or debt is never proven wrong where the file tells", () => {
  it(`ENG-05@engine FR 7: ${RUNS * 20} random accounts`, { timeout: Math.max(120_000, RUNS * 100) }, () => {
    const seen = { proven: 0, asked: 0, none: 0, hidden: 0, rows: 0, signs: 0 };
    const wrong: string[] = [];
    const check = (owed: Owed, truth: readonly Decimal[], at: string) =>
      owed.direction.rows.forEach((row, i) => {
        if (row.amount === null || row.rule.basis !== "proof") return;
        seen.rows++;
        if (!row.amount.equals(truth[i]!)) wrong.push(`${at} row ${i}: proven ${row.amount.toFixed()}`);
      });
    for (let seed = FROM; seed < FROM + RUNS * 20 && wrong.length === 0; seed++) {
      const { input, truth, truthMeans, shows, says } = table(seed);
      const owed = decideOwed(input);
      const at = `seed ${seed}`;
      if (owed.signs.length > 0) seen.signs++;
      if (owed.question) {
        seen.asked++;
        if (owed.direction.rows.some((row) => row.amount !== null))
          wrong.push(`${at}: a direction while open`);
        check(answerOwed(owed, answerFor(owed, truthMeans)), truth, `${at} answered`);
      } else if (owed.balanceMeans) {
        seen.proven++;
        if (owed.balanceMeans.value === truthMeans) check(owed, truth, at);
        else if (shows) wrong.push(`${at}: proven ${owed.balanceMeans.value}`);
        else {
          seen.hidden++;
          // Hidden from the file, not from these rules: no majority of spending or purchases may be applied as income.
          for (const sign of ["marked", "bought"] as const) {
            const applied = owed.direction.rows.filter(
              (row, i) => says[i]![sign] && row.amount?.isZero() === false,
            );
            if (applied.filter((row) => row.amount!.isPositive()).length * 2 > applied.length)
              wrong.push(`${at}: most ${sign} rows come in unasked`);
          }
        }
      } else {
        seen.none++;
        check(owed, truth, at);
      }
    }
    if (process.env.PROPERTY_RUNS) console.log(seen);
    expect(wrong).toEqual([]);
    // Every road is walked, or the property says nothing.
    for (const [road, times] of Object.entries(seen)) expect(times, road).toBeGreaterThan(RUNS / 10);
  });
});
