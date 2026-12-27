// The readings a state column adds are counted, not timed: they grow with the unproven values, never with the rows.
import { describe, expect, it, vi } from "vitest";

import * as direction from "../direction/decide.ts";
import { AMOUNTS, money, search } from "./fixtures.test-helper.ts";
import * as state from "./state.ts";

vi.mock("../direction/decide.ts", async (original) => {
  const actual = await original<typeof direction>();
  return { ...actual, chainOf: vi.fn(actual.chainOf) };
});

vi.mock("./state.ts", async (original) => {
  const actual = await original<typeof state>();
  return { ...actual, knownMeaning: vi.fn(actual.knownMeaning) };
});

/** Values judged in a file of this many operations, each with a row of a state under it. */
function judged(operations: number): number {
  const body = Array.from({ length: operations }, (_, i) => {
    const date = `2026-03-${String((i % 28) + 1).padStart(2, "0")}`;
    return [
      [date, "Shop", money(AMOUNTS[i % AMOUNTS.length]!), ""],
      ["", "", "", "Pending"],
    ];
  }).flat();
  vi.mocked(state.knownMeaning).mockClear();
  search([["Date", "Payee", "Amount", "Status"], ...body]);
  return vi.mocked(state.knownMeaning).mock.calls.length;
}

/** Chain walks of a file of this many rows with these values on its last rows. */
function walks(rows: number, values: readonly string[]): number {
  let balance = 100_000;
  const body = Array.from({ length: rows }, (_, i) => {
    const state = values[i - (rows - values.length)] ?? "Booked";
    const cents = AMOUNTS[i % AMOUNTS.length]!;
    if (state === "Booked") balance += cents;
    return [`2026-03-${String((i % 28) + 1).padStart(2, "0")}`, "Shop", money(cents), state, money(balance)];
  });
  vi.mocked(direction.chainOf).mockClear();
  search([["Date", "Payee", "Amount", "Status", "Balance"], ...body]);
  return vi.mocked(direction.chainOf).mock.calls.length;
}

describe("growth of states", () => {
  it("ENG-07@engine, FR 10: the readings do not grow with the rows, and stop doubling past four values", () => {
    expect(walks(400, ["Pending", "Hold"])).toBe(walks(40, ["Pending", "Hold"]));
    const values = ["Pending", "Hold", "Declined", "Cancelled", "Zorg", "Qa"];
    expect(walks(60, values)).toBeLessThanOrEqual(walks(60, values.slice(0, 4)));
  });

  it("ENG-07@engine, FR 10: the values judged grow with the rows of a state, not with their square", () => {
    expect(judged(40)).toBeGreaterThan(0);
    expect(judged(400)).toBeLessThanOrEqual(judged(40) * 10);
  });
});
