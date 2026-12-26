// Random invented statements with a bank's fee whose truth is wider than the engine can read (ENG-03 FR 8): a third
// column that agrees with no row, a fee in another or unprinted currency, joined fee names, code and rate columns, rows
// of a fee alone. Whatever honest answers are given, no movement is wrong without a mark, an open field or `review`.
// All data invented. PROPERTY_RUNS and PROPERTY_FROM set a heavy run.
import { DomainError } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { day, input, money, search } from "./fixtures.test-helper.ts";
import { type SearchResult, type TableAnswers } from "./search.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);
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

/** `triple`: gross, fee, net; `broken`: a tax is taken too, so no row agrees; `pair`: the amount and the fee. */
const SHAPES = ["triple", "broken", "pair"] as const;
/** Where the currency of the fee stands, if anywhere; `same-name`: two columns «Currency». */
const CURRENCY = ["none", "none", "header", "cells", "same-name"] as const;
const FEE_NAMES = [
  ...["Fee", "Commission", "Gebühr"],
  ...["Bankgebühr", "Kontoführungsgebühr", "Transaktionsgebühren", "transactiekosten"],
  ...["bankavgift", "pankkikulut", "Bankgebyr", "Comisión aplicada"],
];

function file(seed: number) {
  const r = random(seed);
  const shape = r.pick(SHAPES);
  const currency = r.pick(CURRENCY);
  const account = r.pick(["EUR", "USD"] as const);
  const chosen = r.chance(3) ? null : account;
  // The fee is charged in dollars: a euro account pays another sum than the printed one.
  const foreign = currency !== "none" && account !== "USD";
  const count = 3 + r.below(8);
  const rows = Array.from({ length: count }, (_, i) => {
    const gross = -(100 + r.below(20_000));
    const fee = i === 0 || r.chance(3) ? 1 + r.below(400) : 0;
    const tax = shape === "broken" ? 1 + r.below(300) : 0;
    const alone = i > 0 && fee > 0 && r.chance(8);
    return { gross, fee, net: gross - fee - tax, alone };
  });
  const amounts = (of: (row: (typeof rows)[number]) => number) =>
    rows.map((row) => (row.alone ? "" : money(of(row))));
  const columns: [string, string[]][] = [["Date", rows.map((_, i) => day(i))]];
  const name = r.pick(FEE_NAMES);
  columns.push(["Amount", amounts((row) => row.gross)]);
  columns.push([
    currency === "header" ? `${name} (USD)` : name,
    rows.map(({ fee }) => (fee ? money(fee) : "")),
  ]);
  if (shape !== "pair") columns.push(["Net", amounts((row) => row.net)]);
  if (currency === "cells") columns.push([`${name} currency`, rows.map(() => "USD")]);
  if (currency === "same-name") {
    columns.push(["Currency", rows.map(() => account)], ["Currency", rows.map(() => "USD")]);
  }
  if (r.chance(3)) columns.push(["MCC", rows.map(() => String(5000 + r.below(900)))]);
  if (r.chance(4)) columns.push(["Rate", rows.map(() => `1,0${100 + r.below(800)}`)]);
  const balances = !foreign && r.chance(3);
  if (balances) {
    let balance = 10_000_000;
    columns.push(["Balance", rows.map((row) => (row.alone ? "" : money((balance += row.net))))]);
  }
  const header = columns.map(([title]) => title);
  const cells = [header, ...rows.map((_, i) => columns.map(([, own]) => own[i]!))];
  return {
    cells,
    shape,
    foreign,
    chosen,
    rows,
    net: shape === "pair" ? null : header.indexOf("Net"),
    balance: balances ? header.indexOf("Balance") : null,
    label: `${shape} ${currency} ${account}${chosen ? "" : " not chosen"} «${name}»`,
  };
}
type File = ReturnType<typeof file>;

/** A movement is true only where the account's own sum is known: a fee in other money makes it unknown. */
function wrong(result: SearchResult, made: File, told: { sure: number }): string | null {
  if (result.open.length > 0 || result.money?.review) return null;
  for (const operation of result.reading?.operations ?? []) {
    const row = made.rows[operation.record - 1];
    if (!row || !operation.amount || operation.marks.includes("fee-unchecked")) continue;
    const truth = made.foreign && row.fee > 0 ? null : (row.net / 100).toFixed(2);
    if (operation.amount.toFixed(2) !== truth) {
      return `record ${operation.record}: ${operation.amount.toFixed(2)} for ${truth ?? "unknown"}`;
    }
    told.sure++;
  }
  // A fee on a row of its own is money: it never vanishes without a word.
  const lost = result.reading && result.report.find((row) => made.rows[row.record - 1]?.alone);
  return lost && !lost.marks.includes("fee-unchecked") ? `the fee of record ${lost.record} is lost` : null;
}

function flaw(made: File, told: { sure: number }): string | null {
  const table = input(made.cells).table.firstRecord;
  const ask = (answers: TableAnswers) => search(made.cells, { chosenCurrency: made.chosen, answers });
  const found = search(made.cells, { chosenCurrency: made.chosen });
  const first = wrong(found, made, told);
  if (first) return first;
  // The person names the amount before the fee, or the net column, and says truly whether it holds the fee.
  const named = [
    { amount: 1, included: false },
    ...(made.net === null ? [] : [{ amount: made.net, included: true }]),
  ];
  for (const { amount, included } of named) {
    try {
      const answers: { -readonly [K in keyof TableAnswers]: TableAnswers[K] } = {
        table,
        roles: { amount, balance: made.balance },
      };
      let result = ask(answers);
      if (result.open.some((field) => field.field === "direction")) {
        answers.direction = [{ field: "table", value: "as-marked" }];
        result = ask(answers);
      }
      if (result.open.some((field) => field.field === "fee")) {
        answers.feeIncluded = included;
        result = ask(answers);
      }
      // What the card still asks is answered with the account's own currency.
      if (result.open.some((field) => field.field === "currency") && made.chosen) {
        answers.currency = { kind: "one", code: made.chosen };
        result = ask(answers);
      }
      const after = wrong(result, made, told);
      if (after) return `column ${amount}: ${after}`;
    } catch (error) {
      // An answer the file does not allow is refused, which is loud.
      if (!(error instanceof DomainError)) throw error;
    }
  }
  return null;
}

describe("property: the fee against a wider truth", () => {
  it("ENG-03@engine, FR 8: no movement is silently wrong", { timeout: 600_000 }, () => {
    const failed: string[] = [];
    let silent = 0;
    const told = { sure: 0 };
    for (let seed = FROM; seed < FROM + RUNS; seed++) {
      const made = file(seed);
      const why = flaw(made, told);
      if (!why) continue;
      silent++;
      if (failed.length < 12) failed.push(`seed ${seed} (${made.label}): ${why}`);
    }
    if (process.env.PROPERTY_RUNS)
      console.info(`silent in ${silent} of ${RUNS} files, ${told.sure} movements told as sure`);
    expect(failed).toEqual([]);
    // The property means nothing if no true movement is ever told as sure.
    expect(told.sure).toBeGreaterThan(RUNS / 4);
  });
});
