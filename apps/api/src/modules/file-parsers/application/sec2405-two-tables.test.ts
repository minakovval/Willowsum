import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2405 (IMP-01@PoC FR 5, FR 13; #2293): two tables in one file. Invented rows. */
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
/** IBAN-shaped invented values. */
const iban = (last: number) => `DE${String(last).padStart(20, "0")}`;
const amounts = (out: ReturnType<typeof parseStatement>) =>
  out.events.events.filter((e) => e.date !== null).map((e) => e.legs[0]?.amount);

describe("IMP-01@PoC FR 5: the lines between two tables still tell about the file (#2293)", () => {
  it.each(["Currency: JPY", "Currency;KRW"])(
    "the currency line «%s» keeps «1,500» a whole number",
    (line) => {
      const file = bytes([...FIRST, line, ...SECOND]);
      expect(amounts(parseStatement(file))).toEqual(["-300", "-400", "-1500", "-5250"]);
      const history = parseHistory(file).rows.filter((r) => r.amount !== null);
      expect(history.map((r) => r.amount)).toEqual(["-300", "-400", "-1500", "-5250"]);
    },
  );

  it("another account's IBAN above the second table blocks the file for this account", () => {
    const file = bytes([...FIRST, `IBAN: ${iban(2)}`, ...SECOND]);
    const out = parseStatement(file, {}, {}, { by: "iban", value: iban(1) });
    expect(out.account?.status).toBe("mismatch");
    expect(out.checks.flags).toContainEqual(
      expect.objectContaining({ code: "foreign-account", severity: "block" }),
    );
    expect(parseStatement(file, {}, {}, { by: "iban", value: iban(2) }).account?.status).toBe("match");
  });

  it("two tables of two accounts name no single account of the file", () => {
    const out = parseStatement(bytes([`IBAN: ${iban(1)}`, ...FIRST, `IBAN: ${iban(2)}`, ...SECOND]));
    expect(out.checks.detected?.mask).toBeUndefined();
  });

  it("an IBAN in an operation of the first table is no account of the file", () => {
    const [header, ...rows] = FIRST;
    const file = bytes([header!, `09.11.2026;${iban(3)};-200;x`, ...rows, ...SECOND]);
    const out = parseStatement(file, {}, {}, { by: "iban", value: iban(1) });
    expect(out.account?.status).toBe("not-found");
    expect(out.checks.detected?.mask).toBeUndefined();
  });
});

describe("IMP-01@PoC FR 13: a second header costs no more than its length", () => {
  it("a title of 32 000 inner spaces over many repeated headers is read in seconds", () => {
    const lines = [`Date;Description;Amount;Done${" ".repeat(32_000)}by`, "10.11.2026;SAMPLE A;-3.00;x"];
    for (let i = 0; i < 40; i++)
      lines.push("Value date;Description;Amount;Done by", "11.11.2026;SAMPLE B;-4.00;x");
    const started = performance.now();
    expect(amounts(parseStatement(bytes(lines)))).toHaveLength(41);
    // Quadratic in the spaces it takes a minute.
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 300_000);
});
