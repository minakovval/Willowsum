import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-17@import FR 4, FR 5: a mismatch is the opening balance plus the operations against the closing one, or a break of
 * the rows' chain, by more than 1 minor unit of the currency. Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], currency = "EUR", options: Record<string, unknown> = {}) =>
  parseStatement(
    enc(lines.join("\n")),
    { delimiter: ";" },
    { account: { currencies: [currency], multiCurrency: false }, ...options },
  );
const flag = (p: ReturnType<typeof parseStatement>) =>
  p.checks.flags.find((f) => f.code === "checksum-mismatch");
const HEADER = "Date;Amount;Balance;Description";

/** Each currency's amounts in its minor units: 10 000 000 units open (large figures, so no decimal mark reads as a thousands one). */
const CURRENCIES = [
  { currency: "JPY", digits: 0 },
  { currency: "EUR", digits: 2 },
  { currency: "KWD", digits: 3 },
] as const;
const of = (digits: number) => (units: number) => {
  const text = String(Math.abs(units)).padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits);
  return `${units < 0 ? "-" : ""}${whole}${digits ? `.${text.slice(-digits)}` : ""}`;
};

describe("IMP-17@import FR 4: more than 1 minor unit of the currency", () => {
  for (const { currency, digits } of CURRENCIES) {
    const u = of(digits);
    for (const off of [0, 1, 2]) {
      const mismatch = off === 2;
      it(`IMP-17@import FR 4, FR 5: ${currency}, the closing balance ${off} units off the sum — ${mismatch ? "a mismatch" : "none"}`, () => {
        const p = parse(
          [
            `Opening balance:;${u(10_000_000)} ${currency}`,
            "Date;Amount;Description",
            `2026-03-01;${u(3_000_000)};A`,
            `2026-03-02;${u(-1_000_000)};B`,
            `Closing balance:;${u(12_000_000 - off)} ${currency}`,
          ],
          currency,
        );
        expect(flag(p)).toEqual(
          mismatch
            ? {
                code: "checksum-mismatch",
                severity: "review",
                check: "balance-equation",
                difference: u(-off),
              }
            : undefined,
        );
      });

      it(`IMP-17@import FR 4, FR 5: ${currency}, a link of the chain ${off} units off — ${mismatch ? "named with its row" : "no break"}`, () => {
        const p = parse(
          [
            HEADER,
            `2026-03-01;${u(3_000_000)};${u(13_000_000)};A`,
            `2026-03-02;${u(-1_000_000)};${u(12_000_000 + off)};B`,
            `2026-03-03;${u(-2_000_000)};${u(10_000_000 + off)};C`,
          ],
          currency,
        );
        expect(flag(p)).toEqual(
          mismatch
            ? {
                code: "checksum-mismatch",
                severity: "review",
                check: "balance-equation",
                difference: u(off),
                row: 3,
              }
            : undefined,
        );
      });

      it(`IMP-17@import FR 4: ${currency}, newest first, a link ${off} units off — ${mismatch ? "a mismatch" : "none"}`, () => {
        const p = parse(
          [
            HEADER,
            `2026-03-03;${u(-2_000_000)};${u(10_000_000 + off)};C`,
            `2026-03-02;${u(-1_000_000)};${u(12_000_000 + off)};B`,
            `2026-03-01;${u(3_000_000)};${u(13_000_000)};A`,
          ],
          currency,
        );
        expect(flag(p)).toEqual(
          mismatch ? expect.objectContaining({ difference: u(off), row: 3 }) : undefined,
        );
      });

      it(`IMP-17@import FR 4, FR 5: ${currency}, rows without a balance between rows with one, ${off} units off`, () => {
        const oldestFirst = [
          `2026-03-01;${u(3_000_000)};${u(13_000_000)};A`,
          `2026-03-02;${u(-1_000_000)};;B`,
          `2026-03-03;${u(-2_000_000)};;C`,
          `2026-03-04;${u(5_000_000)};${u(15_000_000 + off)};D`,
        ];
        for (const rows of [oldestFirst, [...oldestFirst].reverse()]) {
          const p = parse([HEADER, ...rows], currency);
          const row = rows.indexOf(oldestFirst[3]!) + 2;
          expect(flag(p)).toEqual(
            mismatch
              ? {
                  code: "checksum-mismatch",
                  severity: "review",
                  check: "balance-equation",
                  difference: u(off),
                  row,
                }
              : undefined,
          );
        }
      });
    }
  }

  it("IMP-17@import FR 2, FR 4: a mismatch across rows without a balance has a closing balance to update to", () => {
    const p = parse([HEADER, "2026-03-01;3.00;103.00;A", "2026-03-02;-1.00;;B", "2026-03-03;-2.00;90.00;C"]);
    expect(flag(p)).toMatchObject({ difference: "-10.00", row: 4 });
    expect(p.checks.bounds).toMatchObject({ opening: "100.00", closing: "90.00" });
  });

  it("IMP-17@import FR 4: rows with no balance and only a closing balance declared — the sum of the rows after the last printed balance is checked", () => {
    const rows = [HEADER, "2026-03-01;3.00;103.00;A", "2026-03-02;-1.00;102.00;B", "2026-03-03;-2.00;;C"];
    expect(flag(parse([...rows, "Closing balance:;100.00 EUR"]))).toBeUndefined();
    expect(flag(parse([...rows, "Closing balance:;99.98 EUR"]))).toMatchObject({
      check: "balance-equation",
      difference: "-0.02",
    });
  });

  it("IMP-17@import FR 5: the first row where the chain breaks, not one within the minimal unit before it", () => {
    const p = parse([
      HEADER,
      "2026-03-01;3.00;103.00;A",
      "2026-03-02;-1.00;102.01;B",
      "2026-03-03;-2.00;100.01;C",
      "2026-03-04;5.00;106.01;D",
    ]);
    expect(flag(p)).toMatchObject({ row: 5, difference: "1.01" });
  });

  it("IMP-17@import FR 4, FR 5: two breaks that cancel in the sum are still a break of the chain", () => {
    const p = parse([
      "Opening balance:;100.00 EUR",
      HEADER,
      "2026-03-01;3.00;103.00;A",
      "2026-03-02;-1.00;107.00;B",
      "2026-03-03;-2.00;105.00;C",
      "2026-03-04;5.00;105.00;D",
      "Closing balance:;105.00 EUR",
    ]);
    expect(flag(p)).toEqual({
      code: "checksum-mismatch",
      severity: "review",
      check: "balance-chain",
      difference: "5.00",
      row: 4,
    });
  });

  it("IMP-17@import FR 5, AC 2: opening 1 000,00, operations −350,00, closing 640,00 — the difference −10,00 and the row", () => {
    const p = parse([
      "Opening balance:;1000.00 EUR",
      HEADER,
      "2026-03-01;-100.00;900.00;A",
      "2026-03-02;-250.00;640.00;B",
      "Closing balance:;640.00 EUR",
    ]);
    expect(flag(p)).toMatchObject({ check: "balance-equation", difference: "-10.00", row: 4 });
  });

  it("IMP-17@import FR 4: a user's own table with rows without a balance has no chain to check", () => {
    const p = parse(
      [
        "Date;Amount;Balance;Description;Category",
        "2026-03-01;3.00;103.00;A;Food",
        "2026-03-02;-1.00;;B;Food",
        "2026-03-03;-2.00;90.00;C;Fun",
      ],
      "EUR",
    );
    expect(p.checks.card?.kind).toBe("table");
    expect(flag(p)).toBeUndefined();
  });
});
