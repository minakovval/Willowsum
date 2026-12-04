import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * #1125 (acceptance pass #1122, S2): a Revolut EUR statement read without its library template imported its two
 * REVERTED rows as expenses — 142 operations against 140, the balance 58,00 € below the statement's. IMP-01@PoC FR 16:
 * a row the bank marked «невдалий» gets the mark «Невдала», creates no transaction and is counted apart in the
 * import's result (import-sessions `apply`: `failed`); the statement's balances and totals leave it out (IMP-05 FR 1).
 * A reverted (cancelled) payment moved no money: it is such a row. Every row and number below is synthetic.
 */
const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const row = (day: number, description: string, amount: string, state: string, balance: string) =>
  `CARD_PAYMENT,Current,2026-03-${String(day).padStart(2, "0")} 10:00:00,${state === "COMPLETED" ? `2026-03-${String(day).padStart(2, "0")} 10:00:05` : ""},${description},${amount},0.00,EUR,${state},${balance}`;
const csv = (lines: readonly string[]) => new TextEncoder().encode([HEADER, ...lines].join("\n") + "\n");
const EUR = { account: { currencies: ["EUR"], multiCurrency: false } } as const;

/**
 * Every value of Revolut's «State» column (the template's note and the public descriptions of the export) and the mark
 * the engine gives it: COMPLETED — none (an operation); PENDING — «В обробці» (applied with the mark); REVERTED,
 * DECLINED, FAILED — «Невдала» (no transaction). Spellings as the bank prints them and as a person may retype them.
 */
const STATES: readonly (readonly [state: string, mark: "processing" | "failed" | null])[] = [
  ["COMPLETED", null],
  ["PENDING", "processing"],
  ["REVERTED", "failed"],
  ["DECLINED", "failed"],
  ["FAILED", "failed"],
  ["Reverted", "failed"],
  ["reverted", "failed"],
  ["CANCELLED", "failed"],
  ["Canceled", "failed"],
  ["Скасовано", "failed"],
  ["скасована", "failed"],
];

describe("IMP-01@PoC FR 16: Revolut's row states without a template (#1125)", () => {
  it.each(STATES)("IMP-01@PoC FR 16: the state %s gives the mark %s", (state, mark) => {
    const p = parseStatement(
      csv([
        row(1, "Fake Coffee Co", "-4.50", "COMPLETED", "245.50"),
        row(2, "Example Shop", "-9.00", state, state === "COMPLETED" ? "236.50" : ""),
        row(3, "Example Top-up", "50.00", "COMPLETED", state === "COMPLETED" ? "286.50" : "295.50"),
      ]),
      {},
      EUR,
    );
    expect(p.events.events.map((e) => e.bankStatus ?? null)).toEqual([null, mark, null]);
    // The status is no reason to flag the row (IMP-01 AC8); the amount stays as printed (decimal text).
    expect(p.events.events[1]!.flags).toEqual([]);
    expect(p.events.events[1]!.legs[0]!.amount).toBe("-9.00");
  });

  it("IMP-01@PoC FR 16: two REVERTED rows of 58,00 € in all — the balance equation and the chain verify without them, the other three are the operations", () => {
    const p = parseStatement(
      csv([
        row(1, "Fake Coffee Co", "-4.50", "COMPLETED", "245.50"),
        row(2, "Example Shop", "-40.00", "REVERTED", ""),
        row(3, "Example Top-up", "50.00", "COMPLETED", "295.50"),
        row(4, "Example Market", "-18.00", "REVERTED", ""),
        row(5, "Fake Bakery", "-5.50", "COMPLETED", "290.00"),
      ]),
      {},
      EUR,
    );
    const events = p.events.events;
    expect(events.filter((e) => e.bankStatus === "failed").map((e) => e.legs[0]!.amount)).toEqual([
      "-40.00",
      "-18.00",
    ]);
    const control = (kind: string) => p.checks.controls.find((c) => c.kind === kind)!;
    // The apply creates transactions for the other three only and counts these two apart (import-sessions `apply`).
    expect(events.filter((e) => e.bankStatus !== "failed").map((e) => e.legs[0]!.amount)).toEqual([
      "-4.50",
      "50.00",
      "-5.50",
    ]);
    expect(control("balance-equation")).toMatchObject({ status: "verified", computed: "290.00" });
    expect(control("balance-chain").status).toBe("verified");
    expect(p.checks.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });
});
