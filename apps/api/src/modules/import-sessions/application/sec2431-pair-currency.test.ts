import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import type { Decided, FileReview } from "./review.ts";

/** IMP-02@PoC FR 9 with IMP-08@main-flows FR 7, confirmation of #2431: a pair's sums keep their own currency. SYNTHETIC. */
const parse = (headers: string, blank: string) =>
  isolatedStatementParser().parse(
    new TextEncoder().encode(
      [
        `Date,Description,${headers}`,
        `2026-04-01,row 1,210.00,${blank},EUR`,
        `2026-04-02,row 2,${blank},50.00,USD`,
        `2026-04-03,row 3,7.00,${blank},EUR`,
      ].join("\n") + "\n",
    ),
    {},
    { account: { currencies: ["UAH"], multiCurrency: false }, today: "2026-12-22" },
  );

const inUah: Decided = {
  slot: "account-currency:f:own",
  fileId: "f",
  decision: { kind: "account-currency", fileId: "f", account: "own", currency: "UAH", multiCurrency: false },
  decidedBy: "u",
  decidedAt: new Date(0),
};
const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;

describe("IMP-02@PoC FR 9: the currency column beside a pair titled by its sides (#2283)", () => {
  it.each([
    ["Debit Amount,Credit Amount,Transaction Currency", "0.00"],
    ["Debit Amount,Credit Amount,Transaction Currency", ""],
    ["Debit Amount,Credit Amount,Original Currency", "0.00"],
    ["Transaction Debit Amount,Transaction Credit Amount,Transaction Currency", "0.00"],
    ["Debit,Credit,Transaction Currency", "0.00"],
    ["Transaction Debit,Transaction Credit,Transaction Currency", ""],
  ])(
    "IMP-02@PoC FR 9: «%s» (other side «%s») — never silently in the account's currency",
    async (h, blank) => {
      const { events } = (await parse(h, blank)).events;
      expect(events.map((e) => [e.legs[0]?.amount, e.currency])).toEqual([
        ["-210.00", "EUR"],
        ["50.00", "USD"],
        ["-7.00", "EUR"],
      ]);
      for (const e of events) expect(e.flags).toContain("currency-not-in-account");
    },
  );

  it("IMP-08@main-flows AC47: sums titled as the operation's are asked under a chosen currency, never relabelled", async () => {
    const p = await parse("Transaction Debit Amount,Transaction Credit Amount,Transaction Currency", "0.00");
    const read = eventsInAccountCurrency(p.events.events, review, [inUah], p.analysis);
    expect(read.map((e) => e.currency)).toEqual([null, null, null]);
    for (const e of read) expect(e.flags).toContain("currency-missing");
  });

  it("IMP-08@main-flows AC47: «Transaction Debit»/«Transaction Credit» are asked under a chosen currency", async () => {
    const p = await parse("Transaction Debit,Transaction Credit,Transaction Currency", "0.00");
    const read = eventsInAccountCurrency(p.events.events, review, [inUah], p.analysis);
    expect(read.map((e) => e.currency)).toEqual([null, null, null]);
  });

  it("IMP-02@PoC FR 9: «Debit»/«Credit» answer a chosen currency as «Debit Amount»/«Credit Amount» do", async () => {
    const chosen = async (h: string) => {
      const p = await parse(h, "0.00");
      return eventsInAccountCurrency(p.events.events, review, [inUah], p.analysis).map((e) => e.currency);
    };
    expect(await chosen("Debit,Credit,Transaction Currency")).toEqual(
      await chosen("Debit Amount,Credit Amount,Transaction Currency"),
    );
  });

  it.each(["Credit Amount,Debit Amount", "Debit Amount,Credit Amount", "Debit,Credit"])(
    "IMP-02@PoC FR 9: «%s» — the mark printed with the side that moved is not lost beside a zero",
    async (h) => {
      const rows = ["$210.00,0.00", "0.00,$50.00", "$7.00,0.00"];
      const p = await isolatedStatementParser().parse(
        new TextEncoder().encode(
          [`Date,Description,${h}`, ...rows.map((r, i) => `2026-04-0${i + 1},row ${i},${r}`)].join("\n") +
            "\n",
        ),
        {},
        { account: { currencies: ["UAH"], multiCurrency: false }, today: "2026-12-22" },
      );
      expect(p.events.events.map((e) => e.legs[0]?.amount.replace("-", ""))).toEqual([
        "210.00",
        "50.00",
        "7.00",
      ]);
      for (const e of p.events.events) {
        expect(e.currency).not.toBe("UAH");
        expect(e.currencyPrinted).toContain("USD");
      }
    },
  );
});
