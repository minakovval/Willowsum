import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-02@PoC FR 9 (#2472) and IMP-05@PoC FR 7 (#2471). SYNTHETIC rows. */
const parse = (lines: readonly string[], currency?: string) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      rules: {},
      today: "2026-12-22",
      ...(currency ? { account: { currencies: [currency], multiCurrency: false } } : {}),
    },
  );
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const asked = (p: Parsed) => p.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : []));

describe("IMP-02@PoC FR 9: a cheque's number is no sum beside one side (#2472)", () => {
  const file = (header: string, a: string, b: string) => [
    `Date,Description,${header}`,
    `2026-07-10,SAMPLE A,${a}`,
    `2026-07-11,SAMPLE B,${b}`,
  ];

  it.each(["Cheque", "Check", "Chq", "Cheque.", "Чек", "Voucher", "Instrument", "Chq/Ref"])(
    "IMP-02@PoC FR 9: «%s» beside a lone «Withdrawal» is never the sum",
    (name) => {
      const p = parse(file(`Withdrawal,${name}`, "450.00,100234", "1200.00,100235"), "INR");
      expect(amounts(p)).not.toContain("100234");
      expect(amounts(p)).not.toContain("100235");
      expect(p.events.events.map((e) => e.fee)).toEqual([null, null]);
      if (amounts(p)[0] === undefined)
        for (const e of p.events.events) expect(e.flags).toContain("amount-unreadable");
      else expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
    },
  );

  it("IMP-02@PoC FR 9: an empty «Deposit» beside «Cheque» is still a pair", () => {
    const p = parse(file("Withdrawal,Deposit,Cheque", "450.00,,100234", "1200.00,,100235"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
  });

  it.each([
    ["Withdrawal,Cheque,Fee", "450.00,100234,1.00", "1200.00,100235,1.00"],
    ["Withdrawal,Cheque", "1.00,100234", "1200.00,100235"],
    ["S.No,Withdrawal,Cheque", "1,450.00,100234", "2,1200.00,100235"],
  ])(
    "IMP-02@PoC FR 9: consecutive cheque numbers beside a one are no balance and no sum — %s",
    (header, a, b) => {
      const p = parse(file(header, a, b), "INR");
      expect(amounts(p)).toEqual([undefined, undefined]);
      for (const e of p.events.events) expect(e.flags).toContain("amount-unreadable");
    },
  );

  it("IMP-02@PoC FR 9: a pair of sides with a cheque reads as before", () => {
    const p = parse(file("Withdrawal,Deposit,Cheque", "450.00,,100234", ",1200.00,"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "1200.00"]);
  });

  it("IMP-02@PoC FR 9: a lone «Withdrawal» without a cheque stays unread, as before", () => {
    const p = parse(file("Withdrawal", "450.00", "1200.00"), "INR");
    expect(amounts(p)).toEqual([undefined, undefined]);
  });

  it("IMP-02@PoC FR 9: «Check» as a word of a description column stays a description", () => {
    const p = parse(file("Amount,Check", "-450.00,groceries", "-1200.00,rent"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
  });

  it.each(["IDR", "VND", "JPY"])(
    "IMP-02@PoC FR 9: six-digit sums in the one column of expenses stay sums (%s)",
    (currency) => {
      const p = parse(file("Amount", "-450000", "-120000"), currency);
      expect(amounts(p)).toEqual(["-450000", "-120000"]);
    },
  );

  it("IMP-02@PoC FR 9: whole sums under «Cheque Amount» stay a sum beside a side", () => {
    const p = parse(file("Cheque Amount,Deposit", "450000,", "120000,"), "IDR");
    expect(roles(p)[2]).not.toBe("ignore");
  });

  it("IMP-02@PoC FR 9: the parse engine version is at least 20", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(20);
  });
});

describe("IMP-05@PoC FR 7: the card's mark is not the operation column's where it prints otherwise (#2471)", () => {
  const file = (currency: string, ...rows: string[]) =>
    parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        ...rows.map((r, i) => `2026-03-1${i};S${i};${r}`),
      ],
      currency,
    );
  const readings = (p: Parsed, row: number) => {
    const c = p.checks.clarifications.find((c) => c.kind === "amount" && c.row === row);
    return c?.kind === "amount" ? c.readings.map((r) => r.value) : null;
  };

  it("IMP-05@PoC FR 7: «-8.400» with no proof beside a card comma is asked", () => {
    const p = file("EUR", "-950,50;;EUR", ";-8.400;EUR");
    expect(readings(p, 3)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: «-8,400» with no proof beside a card point is asked", () => {
    const p = file("EUR", "-950.50;;EUR", ";-8,400;EUR");
    expect(readings(p, 3)).toEqual(["-8.40", "-8400"]);
  });

  it("IMP-05@PoC FR 7: the operation column printing «-7.50» beside «-7,50» is asked", () => {
    const p = file("EUR", "-7,50;-7.50;EUR", ";-8.400;EUR");
    expect(readings(p, 3)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: a pair's point against a «-12,50» of the column is asked", () => {
    const p = file("EUR", "-950;-950.000;EUR", ";-12,50;EUR", ";-8.400;EUR");
    expect(readings(p, 4)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: a KWD operation with no proof beside a card comma is asked", () => {
    const p = file("KWD", "-950,500;;KWD", ";-8.400;KWD");
    expect(readings(p, 3)).toEqual(["-8400", "-8.400"]);
  });

  it.each([
    ["the column's own «-12,50»", "-950,50;;EUR", ";-12,50;EUR"],
    ["the same cell as the card's", "-12,50;-12,50;EUR", ";-7;EUR"],
  ])("IMP-05@PoC FR 7: %s proves the comma — nothing is asked", (_, a, b) => {
    const p = file("EUR", a, b, ";-8.400;EUR");
    expect(asked(p)).toEqual([]);
    expect(amounts(p)[2]).toBe("-8400");
  });

  const flagged = (p: Parsed, row: number) =>
    p.events.events[row - 2]!.flags.includes("precision-exceeds-currency");

  it.each([
    ["a pair against «-12,50»", ["-950;-950.000;EUR", ";-12,50;EUR", ";-8.123;EUR"]],
    ["the mirrored pair against «-12.50»", ["-950;-950,000;EUR", ";-12.50;EUR", ";-8,123;EUR"]],
    ["a card comma and no proof", ["-950,50;;EUR", ";-7;EUR", ";-8.123;EUR"]],
    ["a card point and no proof", ["-950.50;;EUR", ";-7;EUR", ";-8,123;EUR"]],
  ])("IMP-05@PoC FR 7: «-8.123» EUR with one reading is never written unmarked — %s (#2471)", (_, rows) => {
    const p = file("EUR", ...rows);
    expect(asked(p).includes(4) || flagged(p, 4)).toBe(true);
  });

  it("IMP-05@PoC FR 7: «-8.123» of a column that shows the comma is read unmarked", () => {
    const p = file("EUR", "-950,50;;EUR", ";-12,50;EUR", ";-8.123;EUR");
    expect(amounts(p)[2]).toBe("-8123");
    expect(flagged(p, 4)).toBe(false);
  });

  it("IMP-05@PoC FR 7: a yen «-8.400» with no conflicting proof is neither asked nor marked", () => {
    const p = file("JPY", "-950,50;;JPY", ";-8.400;JPY");
    expect(asked(p)).toEqual([]);
    expect(flagged(p, 3)).toBe(false);
  });

  it("IMP-05@PoC FR 7: a file of whole numbers is read as before", () => {
    const p = file("EUR", "-950;-950;EUR", ";-700;EUR");
    expect(amounts(p)).toEqual(["-950", "-700"]);
    expect(asked(p)).toEqual([]);
  });
});
