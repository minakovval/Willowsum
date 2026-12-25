import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { fileRows } from "./apply.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * #2462, #2464: a currency only a column's name writes never changes or loses a row's currency in silence. Every name,
 * sum and date is invented.
 */
const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;
const decided = (slot: string, decision: unknown): Decided =>
  ({ slot, fileId: "f", decision, decidedBy: "u", decidedAt: new Date(0) }) as Decided;
const chosen = (currency: string) =>
  decided("account-currency:f:own", {
    kind: "account-currency",
    fileId: "f",
    account: "own",
    currency,
    multiCurrency: false,
  });
const typed = (row: number, fields: Record<string, string>) =>
  decided(`row-fields:f:${row}`, { kind: "row-fields", fileId: "f", row, fields });

const parse = (lines: readonly string[], account?: string) =>
  isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      today: "2026-12-22",
      ...(account ? { account: { currencies: [account], multiCurrency: false } } : {}),
    },
  );

/** What the apply writes into an account in `account`: [amount, currency] of each written row, or the row refused. */
async function written(
  lines: readonly string[],
  account: string,
  decisions: readonly Decided[] = [],
  parsedFor?: string,
) {
  const p = await parse(lines, parsedFor);
  const events = eventsInAccountCurrency(p.events.events, review, decisions, p.analysis);
  const out = fileRows(
    events,
    { fileId: "f", balance: null, excluded: [], flipped: [], forced: [], readings: [], dateOrder: null },
    { accountCurrency: account, checks: {} as FileReview["checks"], accountId: null },
  );
  return events.map((e) => {
    const row = out.rows.find((r) => r.row === e.row);
    const issue = out.issues.find((i) => i.row === e.row)?.issue ?? "none";
    return row ? `${row.amount.amount.toFixed(2)} ${row.amount.currency}` : issue;
  });
}

const file = (header: string, rows: readonly string[], extra = "Currency") => [
  `Date,Description,${header}${extra ? `,${extra}` : ""}`,
  ...rows.map((r, i) => `2026-10-0${i + 5},shop ${i},${r}`),
];

describe("IMP-08@main-flows AC47: a code printed in the row outweighs a sign several currencies print (#2462)", () => {
  it.each([
    ["Amount ($)", "USD", "COP"],
    ["Amount ($)", "COP", "USD"],
    ["Amount ($)", "USD", "CAD"],
    ["Amount ($)", "CAD", "USD"],
    ["Amount(in Rs)", "INR", "PKR"],
    ["Amount ($)", "USD", "EUR"],
  ])("IMP-08@main-flows AC47: «%s», %s chosen, the %s row stays a question", async (h, own, other) => {
    const lines = file(h, [`-6.16,${own}`, `-7200.00,${other}`, `-12.00,${own}`]);
    expect(await written(lines, own, [chosen(own)])).toEqual([`-6.16 ${own}`, "currency", `-12.00 ${own}`]);
  });

  it.each(["COP", "USD", "CAD"])(
    "IMP-08@main-flows AC47: «Amount ($)» without a currency column — the choice of %s is accepted",
    async (own) => {
      const lines = file("Amount ($)", ["-6.00", "-7.00"], "");
      expect(await written(lines, own, [chosen(own)])).toEqual([`-6.00 ${own}`, `-7.00 ${own}`]);
    },
  );

  it.each(["USD", "COP"])(
    "IMP-08@main-flows AC47: an empty currency beside USD and COP rows is asked when %s is chosen",
    async (own) => {
      const lines = file("Amount ($)", ["-6.00,USD", "-7.00,COP", "-8.00,"]);
      expect((await written(lines, own, [chosen(own)]))[2]).toBe("currency");
      // A currency column with no currency at all says nothing against the choice.
      expect(await written(file("Amount ($)", ["-6.00,", "-7.00,"]), own, [chosen(own)])).toEqual([
        `-6.00 ${own}`,
        `-7.00 ${own}`,
      ]);
    },
  );

  it("IMP-08@main-flows AC47: the operation's currency column does not outweigh the amount's name", async () => {
    const lines = file("Amount ($)", ["-48.00,USD", "-7.00,COP"], "Transaction currency");
    expect(await written(lines, "CAD", [chosen("CAD")])).toEqual(["-48.00 CAD", "-7.00 CAD"]);
  });
});

describe("IMP-02@PoC FR 9: a name that contradicts the account's currency is a question (#2462)", () => {
  const lines = (h: string) => file(h, ["-6.16", "-7.20"], "");

  it.each([
    ["Amount ($)", "UAH"],
    ["Amount (R$)", "USD"],
    ["Сума (грн)", "USD"],
    ["Amount(in Rs)", "USD"],
  ])("IMP-02@PoC FR 9: «%s» in an account in %s", async (h, account) => {
    const asked = ["currency", "currency"];
    // Read for the account, and the account chosen only after the parse.
    expect(await written(lines(h), account, [], account)).toEqual(asked);
    expect(await written(lines(h), account)).toEqual(asked);
  });

  it.each([
    ["Amount ($)", "USD"],
    ["Amount ($)", "COP"],
    ["Amount (R$)", "BRL"],
    ["Сума (грн)", "UAH"],
    ["Amount(in Rs)", "PKR"],
    ["Amount", "UAH"],
    ["Amount ($)", "JMD"],
    ["Amount ($)", "XCD"],
    ["Amount (£)", "SYP"],
    ["Amount (Rs)", "SCR"],
    ["Amount (NET)", "EUR"],
  ])("IMP-02@PoC FR 9: «%s» in an account in %s is read as before", async (h, account) => {
    const read = [`-6.16 ${account}`, `-7.20 ${account}`];
    expect(await written(lines(h), account, [], account)).toEqual(read);
    expect(await written(lines(h), account)).toEqual(read);
  });
});

describe("IMP-02@PoC FR 5: a fee in another currency than the amount is never taken off it (#2464)", () => {
  const table = (fee: string, cells: readonly string[], currency = "") => [
    `Дата;Сума;${fee}${currency ? ";Валюта" : ""};Опис`,
    ...cells.map((c, i) => `2026-10-0${i + 5};-5,00;${c}${currency ? `;${currency}` : ""};shop ${i}`),
  ];
  const eur = (currency = "") => table("Комісія (EUR)", ["1,00", "0,00"], currency);

  it("IMP-02@PoC FR 5: a «Валюта» column, a new account and a chosen currency all ask", async () => {
    expect((await written(eur("UAH"), "UAH"))[0]).toBe("currency");
    expect((await written(eur(), "UAH"))[0]).toBe("currency");
    expect((await written(eur(), "UAH", [], "UAH"))[0]).toBe("currency");
    expect((await written(eur(), "UAH", [chosen("UAH")]))[0]).toBe("currency");
    // The row without a fee is read as before.
    expect((await written(eur("UAH"), "UAH"))[1]).toBe("-5.00 UAH");
  });

  it("IMP-05@main-flows FR 8: a typed currency keeps the question; a typed fee answers it", async () => {
    const uah = typed(2, { currency: "UAH" });
    // The typed currency settles the currency: what is still asked is the fee.
    expect((await written(eur(), "UAH", [chosen("UAH"), uah]))[0]).toBe("fee");
    expect((await written(eur("UAH"), "UAH", [uah]))[0]).toBe("fee");
    const both = typed(2, { currency: "UAH", fee: "1" });
    expect((await written(eur(), "UAH", [chosen("UAH"), both]))[0]).toBe("-6.00 UAH");
    expect((await written(eur("UAH"), "UAH", [typed(2, { fee: "1" })]))[0]).toBe("-6.00 UAH");
  });

  it.each([
    ["Комісія (EUR)", "EUR"],
    ["Комісія (UAH)", "UAH"],
    ["Комісія", "UAH"],
    ["Fee ($)", "COP"],
    ["Fee ($)", "JMD"],
    ["Комісія (RUR)", "RUB"],
    ["Fee (VAT)", "UAH"],
  ])("IMP-02@PoC FR 5: «%s» in %s is taken off as before", async (fee, currency) => {
    const lines = table(fee, ["1,00", ""], currency);
    expect(await written(lines, currency)).toEqual([`-6.00 ${currency}`, `-5.00 ${currency}`]);
  });
});
