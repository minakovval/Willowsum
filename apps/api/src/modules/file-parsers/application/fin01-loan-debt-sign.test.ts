import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * FIN-01@PoC FR 19, FR 16 (defect #1126, S3): a loan and a credit card are both shown as a debt with a minus. A loan
 * statement that prints the outstanding debt as a positive balance («Capital pendiente») is read in the debt basis, as
 * a card's is (IMP-05@PoC FR 6): its balances, opening and closing are negated when the balance chain confirms it, the
 * rows' amounts never. Otherwise the statement's closing balance (positive) is compared with the loan's balance
 * (negative) and a false adjustment of twice the debt turns the loan positive. Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], statement: StatementOptions) =>
  parseStatement(enc(lines.join("\n")), { delimiter: ";" }, statement);
const account = (kind: string): StatementOptions => ({
  account: { currencies: ["EUR"], multiCurrency: false, kind },
});

/** Debt printed positive; interest printed negative (the debt grows), a payment positive (the debt falls). */
const DEBT_PRINTED_POSITIVE = [
  "Вхідний залишок:;18000,00",
  "Дата;Сума;Залишок;Опис",
  "01.01.2024;-88,50;18088,50;Відсотки",
  "01.01.2024;350,00;17738,50;Платіж",
  "01.02.2024;-87,40;17825,90;Відсотки",
  "01.02.2024;350,00;17475,90;Платіж",
  "Кінцевий залишок:;17475,90",
];

describe("FIN-01@PoC FR 19: a loan's and a credit card's printed debt has the same sign", () => {
  for (const kind of ["loan", "credit-card"]) {
    it(`FIN-01@PoC FR 19: a ${kind} that prints the debt positive — the balances, the opening and the closing are negative, the amounts as printed`, () => {
      const p = parse(DEBT_PRINTED_POSITIVE, account(kind));
      expect(p.events.events.map((e) => e.legs[0]!.amount)).toEqual(["-88.50", "350.00", "-87.40", "350.00"]);
      expect(p.events.events.map((e) => e.balance)).toEqual([
        "-18088.50",
        "-17738.50",
        "-17825.90",
        "-17475.90",
      ]);
      expect(p.checks.figures).toMatchObject({ opening: "-18000.00", closing: "-17475.90" });
      expect(p.checks.bounds).toMatchObject({ opening: "-18000.00", closing: "-17475.90" });
      expect(p.checks.cardDebt).toEqual({ status: "inverted" });
    });
  }

  it("FIN-01@PoC FR 19: a loan whose chain does not confirm the debt basis is left as printed and gets no «знак картки»", () => {
    const p = parse(
      ["Дата;Сума;Залишок;Опис", "01.03.2026;50,00;150,00;Платіж", "02.03.2026;20,00;999,00;Платіж"],
      account("loan"),
    );
    expect(p.events.events.map((e) => e.balance)).toEqual(["150.00", "999.00"]);
    expect(p.checks.flags.map((f) => f.code)).not.toContain("card-sign");
  });
});
