import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** Confirmation of #2405 (IMP-01@PoC FR 5; #2293): what the lines above a second header tell. Invented rows. */
const FIRST = [
  "Date;Description;Amount;Done by:",
  "10.11.2026;SAMPLE A;-300;x",
  "11.11.2026;SAMPLE B;-400;x",
  "",
];
const SECOND = [
  "Date;Description;Amount;Done by",
  "17.11.2026;SAMPLE C;-1,500;y",
  "18.11.2026;SAMPLE D;-5,250;y",
];
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
const iban = (last: number) => `DE${String(last).padStart(20, "0")}`;
const bound = { by: "iban", value: iban(1) } as const;
const statement = (file: Uint8Array) =>
  parseStatement(file).events.events.flatMap((e) => (e.date === null ? [] : [e.legs[0]?.amount]));
const history = (file: Uint8Array) =>
  parseHistory(file).rows.flatMap((r) => (r.amount === null ? [] : [r.amount]));

describe("IMP-01@PoC FR 5: a figure line between two tables still names the currency (#2293)", () => {
  it.each([
    "Opening balance: 100,000 JPY",
    "Card limit;100,000 JPY",
    "Total JPY;-6,750",
    "01.11.2026;Opening balance;100,000;JPY",
  ])("«%s» keeps «1,500» a whole number", (line) => {
    const file = bytes([...FIRST, line, ...SECOND]);
    expect(statement(file)).toEqual(["-300", "-400", "-1500", "-5250"]);
    expect(history(file)).toEqual(["-300", "-400", "-1500", "-5250"]);
  });

  it("the first table's own currency column keeps «1,500» of the second a whole number", () => {
    const file = bytes([
      "Date;Description;Amount;Currency;Done by:",
      "10.11.2026;SAMPLE A;-300;JPY;x",
      "Date;Description;Amount;Currency;Done by",
      "17.11.2026;SAMPLE C;-1,500;JPY;y",
      "18.11.2026;SAMPLE D;-5,250;JPY;y",
    ]);
    expect(statement(file)).toEqual(["-300", "-1500", "-5250"]);
    expect(history(file)).toEqual(["-300", "-1500", "-5250"]);
  });

  it("another account's IBAN in a dated balance line blocks the file for this account", () => {
    const file = bytes([...FIRST, `Balance ${iban(2)};01.11.2026;100.00`, ...SECOND]);
    expect(parseStatement(file, {}, {}, bound).account?.status).toBe("mismatch");
  });

  it("a given header over one table: a payee's IBAN above a note is no account of the file", () => {
    const file = bytes([
      "Date:;Description;Amount;Payee",
      "10.11.2026;SAMPLE A;-1.50;x",
      `pending;SAMPLE B;-2.50;${iban(3)}`,
      "Note;card blocked;see branch;none",
      "11.11.2026;SAMPLE C;-3.50;x",
    ]);
    const out = parseStatement(file, { headerRow: 0 }, {}, bound);
    expect(out.account?.status).toBe("not-found");
    expect(out.checks.detected?.mask).toBeUndefined();
  });
});
