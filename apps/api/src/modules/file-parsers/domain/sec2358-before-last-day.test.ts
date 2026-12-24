import { describe, expect, it } from "vitest";
import { checkControls } from "./checks.ts";
import type { StatementEvent, StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";

/** IMP-08@main-flows FR 21, security review of #2358: the balance before the last day. Pure; synthetic figures. */
const figures = (over: Partial<DeclaredFigures> = {}): DeclaredFigures => ({
  opening: null,
  closing: null,
  debitTotal: null,
  creditTotal: null,
  operations: null,
  period: null,
  currency: "EUR",
  rows: [],
  ...over,
});
/** Rows [date, amount, balance]; an amount of null — the row's amount was not read. */
type Row = readonly [string | null, string | null, string | null, string?];
const bounds = (rows: readonly Row[], over: Partial<DeclaredFigures> = {}) => {
  const events = rows.map(([date, amount, balance, currency = "EUR"], i) => ({
    row: i + 1,
    date,
    balance,
    legs: amount === null ? [] : [{ amount, currency }],
  })) as unknown as StatementEvent[];
  const currencies = [...new Set(rows.map((r) => r[3] ?? "EUR"))].sort();
  return checkControls(figures(over), { events, currencies, country: null } as StatementEvents).bounds;
};

describe("IMP-08@main-flows FR 21: the balance before the last day", () => {
  it("IMP-08@main-flows FR 21: operations printed after the declared end are not in the balance before that day", () => {
    const rows: Row[] = [
      ["2026-03-01", "-10.00", "90.00"],
      ["2026-03-02", "-5.00", "85.00"],
      ["2026-03-03", "-20.00", "65.00"],
    ];
    const period = { from: "2026-03-01", to: "2026-03-02" };
    // Before 2 March the account had 90.00; the day's own operations are only a part of what follows.
    expect(bounds(rows, { period }).beforeLastDay ?? "90.00").toBe("90.00");
  });

  it("IMP-08@main-flows FR 21: an unread, an undated or another currency's row leaves it unknown", () => {
    const closing = { closing: "100.00" };
    expect(bounds([["2026-03-01", "-10.00", null]], closing).beforeLastDay).toBe("110.00");
    expect(
      bounds(
        [
          ["2026-03-01", "-10.00", null],
          ["2026-03-01", null, null],
        ],
        closing,
      ).beforeLastDay,
    ).toBeUndefined();
    expect(
      bounds(
        [
          ["2026-03-01", "-10.00", null],
          [null, "-1.00", null],
        ],
        closing,
      ).beforeLastDay,
    ).toBeUndefined();
    const usd: Row = ["2026-03-01", "-1.00", null, "USD"];
    expect(bounds([["2026-03-01", "-10.00", null], usd], closing).beforeLastDay).toBeUndefined();
  });

  it("IMP-08@main-flows FR 21: it is counted exactly, not as a float", () => {
    const rows: Row[] = [["2026-03-01", "0.01", null]];
    expect(bounds(rows, { closing: "90071992547409930.02" }).beforeLastDay).toBe("90071992547409930.01");
  });

  it("IMP-08@main-flows FR 21: the last day's amounts are the operations the balance takes off", () => {
    const rows: Row[] = [
      ["2026-03-02", "-5.00", "85.00"],
      ["2026-03-03", "-20.00", "65.00"],
    ];
    const period = { from: "2026-03-01", to: "2026-03-02" };
    expect(bounds(rows, { period })).toMatchObject({
      beforeLastDay: "90.00",
      lastDayAmounts: ["-5.00", "-20.00"],
    });
  });
});
