import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 5 (#2487), security review of #2509: a balance that starts from zero confirms no sign also where the
 * chain cannot say so — a blank total, a «Total» row, a declared opening of zero, a rounded total. Synthetic only.
 */
const HEADER = "Date,Description,Amount,Balance";
const parse = (lines: readonly string[], kind = "current") =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n")),
    {},
    { account: { currencies: ["GBP"], multiCurrency: false, kind } },
  ).checks.signs;
const file = (...rows: readonly (readonly [string, string])[]) => [
  HEADER,
  ...rows.map(([amount, balance], i) => `2026-10-0${i + 1},SAMPLE ${i},${amount},${balance}`),
];
const newestFirst = ([header, ...rows]: readonly string[]) => [header!, ...rows.reverse()];
const all = (lines: readonly string[]) => {
  const signs = parse(lines);
  expect(signs.rows.length).toBeGreaterThan(2);
  expect(signs.unconfirmed).toEqual(signs.rows.map((r) => r.row));
};

const BLANK = file(["100.00", "100.00"], ["20.00", ""], ["7.00", "127.00"], ["-5.00", "122.00"]);
const BLANK_FIRST = file(["100.00", ""], ["20.00", "120.00"], ["7.00", "127.00"], ["-5.00", "122.00"]);
const FULL = file(["100.00", "100.00"], ["20.00", "120.00"], ["7.00", "127.00"], ["-5.00", "122.00"]);

describe("IMP-05@poc FR 5: a balance that starts from zero confirms no sign without a whole chain (#2509)", () => {
  it("IMP-05@poc FR 5: a blank total in the middle or in the first row, both date orders", () => {
    for (const lines of [BLANK, BLANK_FIRST]) {
      all(lines);
      all(newestFirst(lines));
    }
  });

  it("IMP-05@poc FR 5: a «Total» row under the table, both date orders", () => {
    all([...FULL, "Total,,122.00,"]);
    all([...newestFirst(FULL), "Total,,122.00,"]);
  });

  it("IMP-05@poc FR 5: a declared opening of zero — «opening + rows = closing» confirms none", () => {
    all([
      "Opening balance,0.00",
      "Closing balance,115.00",
      "",
      "Date,Description,Amount",
      "2026-10-01,SAMPLE A,100.00",
      "2026-10-02,SAMPLE B,20.00",
      "2026-10-03,SAMPLE C,-5.00",
    ]);
  });

  it("IMP-05@poc FR 5: a total rounded to the currency's own decimals", () => {
    all(file(["45.678", "45.68"], ["20.00", "65.68"], ["-5.00", "60.68"]));
  });

  it("IMP-05@poc FR 5: rows of one day that sum to zero, both orders", () => {
    const rows = ["10.00,10.00", "5.00,15.00", "-15.00,0.00"].map((r, i) => `2026-10-01,SAMPLE ${i},${r}`);
    all([HEADER, ...rows]);
    all(newestFirst([HEADER, ...rows]));
  });

  it("IMP-05@poc FR 5: a balance that starts from money, or mostly outflows, keeps its signs", () => {
    const money = file(["100.00", "600.00"], ["20.00", ""], ["7.00", "627.00"], ["-5.00", "622.00"]);
    const spent = file(["100.00", "100.00"], ["-20.00", ""], ["-7.00", "73.00"]);
    for (const lines of [money, newestFirst(money), spent, newestFirst(spent)])
      expect(parse(lines).unconfirmed).toEqual([]);
    // The newest balance equals its amount; the dates say it is not the oldest.
    const emptied = file(["30.00", "530.00"], ["-530.00", ""], ["40.00", "40.00"]);
    for (const lines of [emptied, newestFirst(emptied)]) expect(parse(lines).unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 5: a loan's debt the chain confirms by inverting keeps the chain", () => {
    const signs = parse(file(["10.00", "90.00"], ["20.00", "70.00"], ["-5.00", "75.00"]), "loan");
    expect(signs.rows.slice(1).map((r) => r.basis)).toEqual(["balance-chain", "balance-chain"]);
  });
});
