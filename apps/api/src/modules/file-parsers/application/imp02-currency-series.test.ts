import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 7, AC3, FR 11, EC2: the balance chain runs per currency (a gap of one currency is flagged only for its
 * series), and it tolerates half a minor unit only on a link whose amount has more decimals than its currency.
 * Synthetic rows only.
 */
const csv = (rows: readonly (readonly string[])[]) =>
  new TextEncoder().encode(rows.map((r) => r.map((c) => `"${c}"`).join(",")).join("\n") + "\n");
const MULTI: StatementOptions = { account: { currencies: ["EUR", "UAH"], multiCurrency: true } };
const SINGLE: StatementOptions = { account: { currencies: ["EUR"], multiCurrency: false } };
const HEADER = ["Дата", "Опис", "Сума", "Валюта", "Залишок"];
const chains = (p: ReturnType<typeof parseStatement>) =>
  p.checks.controls.filter((c) => c.kind === "balance-chain");

describe("IMP-02@PoC FR 7: the balance chain is checked for each currency apart", () => {
  const eurOk = [
    ["01.03.2026", "Кава Тест", "100.00", "EUR", "100.00"],
    ["02.03.2026", "Хліб Тест", "-20.00", "EUR", "80.00"],
    ["03.03.2026", "Книга Тест", "-5.00", "EUR", "75.00"],
  ];

  it("IMP-02@PoC AC3: two currencies, the EUR chain is correct and the UAH chain has a gap — the gap is flagged only for UAH", () => {
    const uahGap = [
      ["01.03.2026", "Каса Тест", "1000.00", "UAH", "1000.00"],
      ["02.03.2026", "Ринок Тест", "-100.00", "UAH", "900.00"],
      // 900 − 50 = 850, the file prints 800: a gap of 50.
      ["03.03.2026", "Аптека Тест", "-50.00", "UAH", "800.00"],
    ];
    const p = parseStatement(csv([HEADER, ...eurOk, ...uahGap]), {}, MULTI);
    const byCurrency = Object.fromEntries(chains(p).map((c) => [c.currency, c]));
    expect(Object.keys(byCurrency).sort()).toEqual(["EUR", "UAH"]);
    expect(byCurrency.EUR!.status).toBe("verified");
    expect(byCurrency.UAH!.status).toBe("mismatch");
    expect(byCurrency.UAH!.difference).toBe("-50.00");
    expect(byCurrency.UAH!.breaks).toBe(1);
    // The rows of UAH are numbered as in the file: the gap is at its last row (the 6th data row, the 7th line).
    expect(byCurrency.UAH!.row).toBe(7);
    expect(p.checks.flags.map((f) => f.code)).toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 7: rows of two currencies interleaved, each series correct — every chain is verified", () => {
    const rows = [
      eurOk[0]!,
      ["01.03.2026", "Каса Тест", "1000.00", "UAH", "1000.00"],
      eurOk[1]!,
      ["02.03.2026", "Ринок Тест", "-100.00", "UAH", "900.00"],
    ];
    const p = parseStatement(csv([HEADER, ...rows]), {}, MULTI);
    expect(chains(p).map((c) => [c.currency, c.status])).toEqual([
      ["EUR", "verified"],
      ["UAH", "verified"],
    ]);
  });

  it("IMP-02@PoC FR 7: a single-currency file keeps one chain check, as before", () => {
    const p = parseStatement(csv([HEADER, ...eurOk]), {}, SINGLE);
    expect(chains(p)).toHaveLength(1);
    expect(chains(p)[0]!.status).toBe("verified");
  });
});

describe("IMP-02@PoC EC2: bank rounding ±0,01 — the chain tolerates half a minor unit only for amounts with excess precision", () => {
  const rows = (middle: readonly string[]) => [
    ["01.03.2026", "Надходження Тест", "100.00", "EUR", "100.00"],
    middle,
  ];

  it("IMP-02@PoC EC2: an amount printed with 3 decimals in EUR — a balance 0,004 off is within half a cent: the chain is verified and the amount is flagged", () => {
    const p = parseStatement(
      csv([HEADER, ...rows(["02.03.2026", "Кава Тест", "10.004", "EUR", "110.00"])]),
      {},
      SINGLE,
    );
    expect(chains(p)[0]!.status).toBe("verified");
    expect(p.events.events[1]!.flags).toContain("precision-exceeds-currency");
  });

  it("IMP-02@PoC EC2: the same amount with a balance 0,006 off is beyond half a cent: the chain breaks", () => {
    const p = parseStatement(
      csv([HEADER, ...rows(["02.03.2026", "Кава Тест", "10.004", "EUR", "110.01"])]),
      {},
      SINGLE,
    );
    expect(chains(p)[0]!.status).toBe("mismatch");
  });

  it("IMP-02@PoC EC2: an amount with the currency's own decimals gets no tolerance — a balance 0,01 off breaks the chain", () => {
    const p = parseStatement(
      csv([HEADER, ...rows(["02.03.2026", "Кава Тест", "10.00", "EUR", "110.01"])]),
      {},
      SINGLE,
    );
    expect(chains(p)[0]!.status).toBe("mismatch");
    expect(p.events.events[1]!.flags).not.toContain("precision-exceeds-currency");
  });

  it("IMP-02@PoC EC2: JPY (no decimals) with an amount of 1500,5 — half a yen is tolerated, a whole yen is not", () => {
    const jpy: StatementOptions = { account: { currencies: ["JPY"], multiCurrency: false } };
    const make = (balance: string) =>
      parseStatement(
        csv([
          HEADER,
          ["01.03.2026", "Надходження Тест", "1000", "JPY", "1000"],
          ["02.03.2026", "Кава Тест", "1500.5", "JPY", balance],
        ]),
        {},
        jpy,
      );
    expect(chains(make("2500"))[0]!.status).toBe("verified");
    expect(chains(make("2499"))[0]!.status).toBe("mismatch");
  });
});
