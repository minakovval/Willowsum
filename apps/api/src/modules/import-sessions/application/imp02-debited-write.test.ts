import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/** Security review of #2407: no other sum of the row is ever written as the charge. Every name and amount is invented. */
const plan: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const run = async (accountCurrency: string, lines: readonly string[]) => {
  const p = await isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { account: { currencies: [accountCurrency], multiCurrency: false } },
  );
  const review = { accountCurrency, checks: p.checks } as unknown as FileReview;
  const out = fileRows(p.events.events, plan, review);
  return {
    parsed: p,
    written: out.rows.map((r) => [r.row, r.amount.amount.toFixed(2), r.amount.currency]),
    issues: out.issues.map((i) => [i.row, i.issue]),
  };
};

describe("IMP-02@PoC FR 3 (#2341): a purchase-named amount beside a tax or a commission stays the amount", () => {
  it.each(["Importe comisión", "Importe impuestos", "Tax Amount", "Cargo comisión"])(
    "IMP-02@PoC FR 3: «Importe origen» beside «%s»",
    async (other) => {
      const out = await run("EUR", [
        `Fecha,Concepto,Importe origen,Divisa origen,${other}`,
        "05/10/2026,Hotel Tilleul,-155.50,EUR,-1.20",
        "14/10/2026,Fonda Girasoles,-392.00,EUR,-3.10",
        "17/10/2026,Fonda Girasoles,-39.00,EUR,-3.00",
      ]);
      expect(out.written).toEqual([
        [2, "-155.50", "EUR"],
        [3, "-392.00", "EUR"],
        [4, "-39.00", "EUR"],
      ]);
    },
  );

  it.each([
    ["Total", "844.50", "452.50", "413.50"],
    ["Account total", "844.50", "452.50", "413.50"],
    ["Paid", "-155.50", "-392.00", "-39.00"],
    ["Payment", "-155.50", "-392.00", "-39.00"],
    ["Cargo", "155.50", "392.00", "39.00"],
    ["Debit", "155.50", "392.00", "39.00"],
  ])(
    "IMP-02@PoC FR 3: a lone «%s» is no account's side: the purchase-named amount is written once",
    async (other, a, b, c) => {
      const out = await run("EUR", [
        `Date,Description,Orig amount,Orig currency,${other}`,
        `2026-10-05,Hotel Tilleul,-155.50,EUR,${a}`,
        `2026-10-14,Fonda Girasoles,-392.00,EUR,${b}`,
        `2026-10-17,Fonda Girasoles,-39.00,EUR,${c}`,
      ]);
      expect(out.written).toEqual([
        [2, "-155.50", "EUR"],
        [3, "-392.00", "EUR"],
        [4, "-39.00", "EUR"],
      ]);
      expect(out.issues).toEqual([]);
    },
  );

  it("IMP-02@PoC FR 3: a «Fee Amount» stays the fee, never the amount", async () => {
    const { parsed } = await run("EUR", [
      "Date,Description,Orig amount,Orig currency,Fee Amount",
      "2026-10-05,Hotel Tilleul,-155.50,EUR,-1.20",
      "2026-10-14,Fonda Girasoles,-392.00,EUR,-3.10",
    ]);
    expect(parsed.events.events.map((e) => [e.legs[0]?.amount, e.fee?.amount])).toEqual([
      ["-155.50", "1.20"],
      ["-392.00", "3.10"],
    ]);
  });
});

describe("IMP-02@PoC FR 3, FR 10 (#2336): only a column named as the paid sum replaces the converted one", () => {
  it.each(["Tax Amount", "Tip Amount", "Discount Amount", "Refund Amount", "Total Tax"])(
    "IMP-02@PoC FR 10: «%s» is asked about, never written",
    async (other) => {
      const out = await run("CAD", [
        `Date,Description,${other},Currency,Amount (USD)`,
        "2026-10-05,Shop A,-1.10,CAD,-6.16",
        "2026-10-06,Shop B,-0.80,MXN,-4.41",
      ]);
      expect(out.written).toEqual([]);
      expect(out.issues).toEqual([
        [2, "currency"],
        [3, "currency"],
      ]);
    },
  );

  it.each([
    ["another column names its own currency", "Amount (EUR)", "-5.10", "-3.90", "-9.00", "-9.00"],
    ["one row is equal and another is not", "Amount Paid", "-8.34", "-5.00", "-5.00", "-9.50"],
  ])("IMP-02@PoC FR 10: %s — asked", async (_name, header, a, b, c, converted) => {
    const out = await run("CAD", [
      `Date,Description,${header},Currency,Amount (USD)`,
      `2026-10-05,Shop A,${a},CAD,-6.16`,
      `2026-10-06,Shop B,${b},USD,-5.00`,
      `2026-10-07,Shop C,${c},USD,${converted}`,
    ]);
    expect(out.issues).toContainEqual([2, "currency"]);
    expect(out.written.map((w) => w[0])).not.toContain(2);
  });

  it("IMP-02@PoC FR 10: a paid column printed without signs beside a signed converted one is not taken", async () => {
    const out = await run("CAD", [
      "Date,Description,Amount Paid,Currency,Amount (USD)",
      "2026-10-05,Shop A,8.34,CAD,-6.16",
      "2026-10-06,Shop B,15.60,USD,-15.60",
    ]);
    expect(out.parsed.analysis.columns[2]!.role.chosen.value).not.toBe("amount");
    expect(out.written).toEqual([[3, "-15.60", "USD"]]);
    expect(out.issues).toEqual([[2, "currency"]]);
  });

  it("IMP-02@PoC FR 10: one code on every row, the account's own, against the header's — asked", async () => {
    const out = await run("CAD", [
      "Date,Description,Currency,Amount (USD)",
      "2026-10-05,Shop A,CAD,-6.16",
      "2026-10-06,Shop B,CAD,-4.41",
    ]);
    expect(out.written).toEqual([]);
    expect(out.issues).toHaveLength(2);
  });

  it("IMP-02@PoC FR 10: a row of two zeros proves no column", async () => {
    const out = await run("CAD", [
      "Date,Description,Tax,Currency,Amount (USD)",
      "2026-10-05,Shop A,-1.10,CAD,-6.16",
      "2026-10-06,Shop B,-0.80,MXN,-4.41",
      "2026-10-07,Card check,0.00,USD,0.00",
    ]);
    expect(out.written).toEqual([]);
    expect(out.issues).toEqual([
      [2, "currency"],
      [3, "currency"],
    ]);
  });

  it("IMP-02@PoC FR 10: a multi-currency account asks about one contradicted code on every row", async () => {
    const p = await isolatedStatementParser().parse(
      new TextEncoder().encode(
        "Date,Description,Currency,Amount (USD)\n2026-10-05,Shop A,CAD,-6.16\n2026-10-06,Shop B,CAD,-4.41\n",
      ),
      {},
      { account: { currencies: ["USD", "EUR"], multiCurrency: true } },
    );
    expect(p.events.events.map((e) => [e.currency, e.currencyAbsent])).toEqual([
      [null, true],
      [null, true],
    ]);
  });
});

describe("IMP-02@PoC FR 3: a capitalised word that starts a name is a currency only before a sum's word", () => {
  it.each([
    ["TOP up amount", "EUR"],
    ["ALL amounts", "CAD"],
  ])("IMP-02@PoC FR 3: «%s» with rows in %s is written, not asked", async (header, currency) => {
    const out = await run(currency, [
      `Date,Description,${header},Currency`,
      `2026-10-05,Shop A,-6.16,${currency}`,
      `2026-10-06,Shop B,-4.41,${currency}`,
    ]);
    expect(out.written).toEqual([
      [2, "-6.16", currency],
      [3, "-4.41", currency],
    ]);
  });
});
