import { describe, expect, it } from "vitest";
import {
  isolatedStatementParser,
  type StatementAnalysis,
  type StatementEvent,
} from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { fileRows, lentCurrency } from "./apply.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * Security review of #2525: a choice of a currency that merely prints the column's sign too («$» — COP, «£» — EGP) never
 * relabels a row that prints another currency. Every name, sum and date is invented.
 */
const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;

const decided = (slot: string, decision: unknown): Decided =>
  ({ slot, fileId: "f", decision, decidedBy: "u", decidedAt: new Date(0) }) as Decided;

async function written(
  header: string,
  rows: readonly string[],
  currency: string,
  fields?: Record<string, string>,
) {
  const lines = [`Date,Description,${header}`, ...rows.map((r, i) => `2026-10-${10 + i},shop ${i},${r}`)];
  const parsed = await isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { today: "2026-12-22" },
  );
  const decisions = [
    decided("account-currency:f:own", {
      kind: "account-currency",
      fileId: "f",
      account: "own",
      currency,
      multiCurrency: false,
    }),
    ...(fields ? [decided("row-fields:f:2", { kind: "row-fields", fileId: "f", row: 2, fields })] : []),
  ];
  const events = eventsInAccountCurrency(parsed.events.events, review, decisions, parsed.analysis);
  const out = fileRows(
    events,
    { fileId: "f", balance: null, excluded: [], flipped: [], forced: [], readings: [], dateOrder: null },
    { accountCurrency: currency, checks: {} as FileReview["checks"], accountId: null },
  );
  return events.map((e) => {
    const row = out.rows.find((r) => r.row === e.row);
    return row
      ? `${row.amount.amount.toFixed(2)} ${row.amount.currency}`
      : out.issues.find((i) => i.row === e.row)?.issue;
  });
}

describe("IMP-08@main-flows AC47: a chosen currency never relabels a row of another one (#2462)", () => {
  it.each([
    ["Amount ($),Transaction currency", "USD", "COP"],
    ["Amount ($),Валюта операції", "USD", "COP"],
    ["Amount (£),Transaction currency", "GBP", "EGP"],
    ["Amount (Rs),Transaction currency", "INR", "SCR"],
  ])("IMP-08@main-flows AC47: «%s», the %s row under the choice of %s", async (header, other, own) => {
    expect(await written(header, [`-48.00,${other}`, `-7000.00,${own}`], own)).toEqual([
      "currency",
      `-7000.00 ${own}`,
    ]);
  });

  it.each([
    ["Amount ($),Transaction currency", "USD", "COP"],
    ["Amount ($),Валюта операції", "USD", "JMD"],
    ["Amount (£),Transaction currency", "GBP", "EGP"],
    ["Amount (Rs),Transaction currency", "INR", "SCR"],
  ])("IMP-08@main-flows AC47: «%s» with an empty cell, the %s row is not %s", async (header, other, own) => {
    const rows = [`-48.00,${other}`, `-7000.00,${own}`, "-8.00,"];
    expect((await written(header, rows, own))[0]).toBe("currency");
    expect((await written(header, rows, other))[0]).toBe(`-48.00 ${other}`);
  });

  it("IMP-08@main-flows AC47: a purchase amount beside the account's «$» leaves the choice of COP", async () => {
    const header = "Amount ($),Original amount,Original currency";
    const rows = ["-7000.00,-2.00,USD", "-9000.00,-3.00,EUR", "-8000.00,,"];
    expect((await written(header, rows, "COP")).slice(0, 2)).toEqual(["-7000.00 COP", "-9000.00 COP"]);
  });

  it.each([
    ["BGN", "USD"],
    ["BGN", "COP"],
    ["XYZ", "COP"],
    ["kr", "USD"],
    ["kr", "COP"],
  ])("IMP-08@main-flows AC47: a cell «%s» under «Amount ($)» is not %s", async (cell, own) => {
    expect(await written("Amount ($),Currency", [`-6.00,${own}`, `-7.00,${cell}`], own)).toEqual([
      `-6.00 ${own}`,
      "currency",
    ]);
  });

  it.each(["USD", "CAD", "COP"])("IMP-08@main-flows AC47: a cell «$» is %s by the choice", async (own) => {
    expect(await written("Amount ($),Currency", [`-6.00,${own}`, "-7.00,$"], own)).toEqual([
      `-6.00 ${own}`,
      `-7.00 ${own}`,
    ]);
  });
});

describe("IMP-02@PoC FR 5: the currency a fee's column names (#2464)", () => {
  it("IMP-02@PoC FR 5: a word in brackets names no currency, a code out of use does", async () => {
    expect(await written("Amount,Fee (VAT)", ["-5.00,1.00"], "UAH")).toEqual(["-6.00 UAH"]);
    expect(await written("Amount,Fee (RUR)", ["-5.00,1.00"], "UAH")).toEqual(["currency"]);
    expect(await written("Amount,Fee (BGN)", ["-5.00,1.00"], "EUR")).toEqual(["currency"]);
  });

  it("IMP-05@main-flows FR 8: a typed currency answers the currency, the fee's question stays the fee's", async () => {
    const row = ["-5.00,1.00"];
    expect(await written("Amount,Fee (EUR)", row, "UAH", { currency: "UAH" })).toEqual(["fee"]);
    expect(await written("Amount,Fee (EUR)", row, "UAH", { currency: "UAH", fee: "0" })).toEqual([
      "-5.00 UAH",
    ]);
  });
});

describe("BUD-21@PoC AC41: a history file keeps its reading (#2462)", () => {
  it.each([
    [true, "UAH"],
    [false, null],
  ])("BUD-21@PoC AC41: «Amount ($)» in UAH, history %s", async (history, currency) => {
    const parsed = await isolatedStatementParser().parse(
      new TextEncoder().encode("Date,Description,Amount ($)\n2026-10-10,shop,-6.00\n2026-10-11,shop,-7.00\n"),
      {},
      { today: "2026-12-22", history, account: { currencies: ["UAH"], multiCurrency: false } },
    );
    expect(parsed.events.events.map((e) => e.currency)).toEqual([currency, currency]);
  });
});

describe("IMP-02@PoC FR 9: a currency lent to rows that print none (#2462)", () => {
  const base = { date: "2026-10-10", fee: null, original: null, currency: null, currencyMark: null };
  const row = {
    ...base,
    row: 2,
    account: "a0",
    legs: [{ amount: "-6.00", currency: null }],
    flags: ["currency-missing"],
  } as unknown as StatementEvent;
  const under = (header: string, currency: string) =>
    eventsInAccountCurrency(
      [row],
      { ...review, checks: { accounts: [] } } as unknown as FileReview,
      [
        decided("file-account:f:a0", {
          kind: "file-account",
          fileId: "f",
          account: "a0",
          action: "create",
          currency,
        }),
      ],
      {
        columns: [{ column: 3, header, role: { chosen: { value: "amount" } } }],
      } as unknown as StatementAnalysis,
    )[0]!;

  it("IMP-02@PoC FR 9: an account of a file with several, made in another currency than the name's", () => {
    expect(under("Amount ($)", "UAH").currency).toBeNull();
    expect(lentCurrency(under("Amount ($)", "UAH"), "UAH")).toBeNull();
    expect(under("Amount ($)", "USD").currency).toBe("USD");
  });

  it("IMP-02@PoC FR 9: a name with signs of different currencies names none and blocks no account", () => {
    const e = eventsInAccountCurrency([row], review, [], {
      columns: [{ column: 3, header: "Amount ($/€)", role: { chosen: { value: "amount" } } }],
    } as unknown as StatementAnalysis)[0]!;
    expect(lentCurrency(e, "USD")).toBe("USD");
  });
});
