import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 9, FR 10 (#2410): a sign in the amount column's name contradicts only the currencies that never print
 * it. Every name, amount and date is invented.
 */
const read = (header: string, code: string) =>
  parseStatement(
    new TextEncoder().encode(
      [
        `Date,Description,${header},Currency`,
        `2026-10-05,shop a,-600,${code}`,
        `2026-10-06,shop b,-720,${code}`,
        `2026-10-07,shop c,1200,${code}`,
      ].join("\n") + "\n",
    ),
    {},
    { account: { currencies: [code], multiCurrency: false }, today: "2026-12-22" },
  ).events.events;

describe("IMP-02@PoC FR 9: a sign in the amount's name and the rows' currency (#2410)", () => {
  it.each([
    ["Amount ($)", "COP"],
    ["Amount ($)", "ARS"],
    ["Amount ($)", "CLP"],
    ["Amount (R$)", "BRL"],
    ["Amount R$", "BRL"],
    ["Amount (NT$)", "TWD"],
    ["Amount (US$)", "USD"],
    ["Amount (C$)", "CAD"],
    ["Amount (£)", "EGP"],
    ["Amount ($/€)", "EUR"],
    ["Сума (грн/$)", "USD"],
  ])("IMP-02@PoC FR 9: «%s» and rows in %s — no question", (header, code) => {
    const events = read(header, code);
    expect(events.map((e) => [e.legs[0]?.amount, e.currency])).toEqual([
      ["-600", code],
      ["-720", code],
      ["1200", code],
    ]);
    for (const e of events) expect(e.flags).not.toContain("currency-ambiguous");
  });

  it.each([
    ["Amount (US$)", "CAD"],
    ["Amount (R$)", "USD"],
    ["Amount (HK$)", "USD"],
    ["Amount ($)", "EUR"],
    ["Amount (£)", "EUR"],
    // Cyrillic letters make the file read as UTF-8, so the sign itself is checked.
    ["Сума (¥)", "EUR"],
  ])("IMP-02@PoC FR 10: «%s» beside rows in %s is asked about", (header, code) => {
    for (const e of read(header, code)) {
      expect(e.currency).toBeNull();
      expect(e.flags).toContain("currency-ambiguous");
    }
  });
});
