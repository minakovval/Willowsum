import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import type { Decided, FileReview } from "./review.ts";

/** Security review of #2451: a sum never takes the currency of the other side. Every name, sum and date is invented. */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
const inUsd: Decided = {
  slot: "account-currency:f:own",
  fileId: "f",
  decision: { kind: "account-currency", fileId: "f", account: "own", currency: "USD", multiCurrency: false },
  decidedBy: "u",
  decidedAt: new Date(0),
};
const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;

describe("IMP-02@PoC FR 9: a row read from the operation's amount keeps the operation's currency (#2451)", () => {
  // The card's currency is printed on one row; every second row has no card amount.
  const lines = [
    "Date,Description,Card Amount ($),Card Currency,Transaction Amount,Transaction Currency",
    ...Array.from(
      { length: 8 },
      (_, i) =>
        `2026-10-0${i + 1},shop ${i},${i % 2 ? "" : "-5.00"},${i === 1 ? "CAD" : ""},-${20 + i}.00,${i % 3 ? "EUR" : "GBP"}`,
    ),
  ];
  const parse = () =>
    isolatedStatementParser().parse(
      bytes(lines),
      {},
      { account: { currencies: ["USD", "CAD"], multiCurrency: true }, today: "2026-12-22" },
    );

  it("IMP-02@PoC FR 9: the card column's name says nothing of the operation's sum", async () => {
    const own = (await parse()).events.events.filter((e) => e.currencyOfOperation);
    expect(own.map((e) => [e.legs[0]?.amount, e.currency])).toEqual([
      ["-23.00", "GBP"],
      ["-25.00", "EUR"],
      ["-27.00", "EUR"],
    ]);
  });

  it("IMP-08@main-flows AC47: a chosen USD never relabels an operation in EUR or GBP", async () => {
    const p = await parse();
    const read = eventsInAccountCurrency(p.events.events, review, [inUsd], p.analysis);
    expect([3, 5, 7].map((i) => read[i]!.currency)).toEqual([null, null, null]);
  });
});
