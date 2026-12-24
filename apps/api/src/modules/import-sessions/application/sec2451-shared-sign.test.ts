import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import type { Decided, FileReview } from "./review.ts";

/** Confirmation of #2451: a sign two currencies print never relabels a row. Every name, sum and date is invented. */
const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;
const chosen = (currency: string): Decided => ({
  slot: "account-currency:f:own",
  fileId: "f",
  decision: { kind: "account-currency", fileId: "f", account: "own", currency, multiCurrency: false },
  decidedBy: "u",
  decidedAt: new Date(0),
});
const parse = (lines: readonly string[]) =>
  isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { today: "2026-12-22" },
  );

describe("IMP-08@main-flows AC47: the account's currency and a sign in the amount's name (#2410, #2451)", () => {
  it.each([
    ["Amount ($)", "USD", "COP"],
    ["Amount ($)", "USD", "BRL"],
    ["Amount (£)", "GBP", "EGP"],
  ])(
    "IMP-08@main-flows AC47: «%s», a row in %s is asked about in an account in %s",
    async (h, other, own) => {
      const p = await parse([
        `Date,Description,${h},Currency`,
        `2026-10-05,shop a,-6.16,${other}`,
        `2026-10-06,shop b,-7200.00,${own}`,
        `2026-10-07,shop c,-12.00,${other}`,
      ]);
      const read = eventsInAccountCurrency(p.events.events, review, [chosen(own)], p.analysis);
      expect(read.map((e) => [e.legs[0]?.amount, e.currency])).toEqual([
        ["-6.16", null],
        ["-7200.00", own],
        ["-12.00", null],
      ]);
    },
  );
});
