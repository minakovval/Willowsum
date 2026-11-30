import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * Security review of PR #828 (IMP-02@PoC FR 7, FR 11), round 1: tests for the guards of the per-currency balance chain
 * and the half-unit tolerance that the PR's own tests did not hold (mutation survivors). Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], currencies: readonly string[]) =>
  parseStatement(
    enc(lines.join("\n")),
    { delimiter: ";" },
    { account: { currencies: [...currencies], multiCurrency: currencies.length > 1 } },
  );
const chain = (p: ReturnType<typeof parseStatement>) =>
  p.checks.controls.filter((c) => c.kind === "balance-chain");
const basis = (p: ReturnType<typeof parseStatement>) =>
  Object.fromEntries(p.checks.signs.rows.map((r) => [r.row, r.basis]));

describe("IMP-02@PoC FR 11 (security, #828): the half-unit tolerance is for fiat currencies only", () => {
  it("IMP-02@PoC FR 11: BTC (8 decimals) with an amount of 9 decimals — a balance 0.000000004 off breaks the chain", () => {
    const p = parse(
      [
        "Date;Amount;Currency;Balance;Description",
        "2026-03-01;1.00000000;BTC;1.00000000;A",
        "2026-03-02;0.000000004;BTC;1.00000000;B",
      ],
      ["BTC"],
    );
    expect(chain(p)).toHaveLength(1);
    expect(chain(p)[0]!.status).toBe("mismatch");
  });
});

describe("IMP-02@PoC FR 7 (security, #828): each currency's series confirms only its own rows", () => {
  const lines = [
    "Opening balance:;0.00 UAH",
    "Date;Amount;Currency;Balance;Description",
    "2026-03-01;100.00;EUR;100.00;A",
    "2026-03-01;1000.00;UAH;1000.00;B",
    "2026-03-02;-20.00;EUR;80.00;C",
    "2026-03-02;-100.00;UAH;900.00;D",
  ];

  it("IMP-02@PoC FR 7: the statement's opening balance (UAH) confirms the first UAH row, never the first EUR row", () => {
    const p = parse(lines, ["EUR", "UAH"]);
    expect(chain(p).map((c) => [c.currency, c.status])).toEqual([
      ["EUR", "verified"],
      ["UAH", "verified"],
    ]);
    expect(basis(p)[4]).toBe("balance-chain");
    expect(basis(p)[3]).not.toBe("balance-chain");
  });

  it("IMP-02@PoC FR 7: the rows a verified series links are confirmed by the chain (sign basis «balance-chain»)", () => {
    const p = parse(lines, ["EUR", "UAH"]);
    expect([basis(p)[5], basis(p)[6]]).toEqual(["balance-chain", "balance-chain"]);
  });
});
