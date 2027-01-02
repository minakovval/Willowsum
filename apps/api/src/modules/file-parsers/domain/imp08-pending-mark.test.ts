import { describe, expect, it } from "vitest";
import { checkControls } from "./checks.ts";
import type { StatementEvent, StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";

/** IMP-08@main-flows FR 8: whether the closing balance holds the «в обробці» rows. Pure; synthetic figures. */
const figures = (opening: string | null, closing: string | null): DeclaredFigures => ({
  opening,
  closing,
  debitTotal: null,
  creditTotal: null,
  operations: null,
  period: null,
  currency: "EUR",
  rows: [],
});
const row = (i: number, amount: string | null, pending = false): StatementEvent =>
  ({
    row: i,
    date: "2026-03-01",
    balance: null,
    legs: amount === null ? [] : [{ amount, currency: "EUR" }],
    ...(pending && { bankStatus: "processing" }),
  }) as unknown as StatementEvent;
const mark = (declared: DeclaredFigures, events: StatementEvent[]) =>
  checkControls(declared, { events, currencies: ["EUR"], country: null } as StatementEvents).bounds
    .pendingRows;
const ROWS = [row(1, "-120.00"), row(2, "-50.00", true)];

describe("IMP-08@main-flows FR 8: the mark of «в обробці» rows", () => {
  it("IMP-08@main-flows FR 8: opening + every row = closing — the closing holds them", () => {
    expect(mark(figures("1000.00", "830.00"), ROWS)).toBe("in-closing");
  });

  it.each([
    ["the closing leaves them out", figures("1000.00", "880.00")],
    ["no opening balance", figures(null, "880.00")],
    ["no figures at all", figures(null, null)],
  ])("IMP-08@main-flows FR 8: %s — nothing proves they are in it", (_name, declared) => {
    expect(mark(declared, ROWS)).toBe("outside");
  });

  it("IMP-08@main-flows FR 8: no «в обробці» row with an amount — no mark", () => {
    expect(mark(figures("1000.00", "880.00"), [row(1, "-120.00")])).toBeUndefined();
    expect(mark(figures("1000.00", "880.00"), [row(1, "-120.00"), row(2, null, true)])).toBeUndefined();
  });
});
