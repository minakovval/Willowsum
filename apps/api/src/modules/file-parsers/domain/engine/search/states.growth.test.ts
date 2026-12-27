// The readings a state column adds are counted, not timed: they grow with the unproven values, never with the rows.
import { describe, expect, it, vi } from "vitest";

import * as direction from "../direction/decide.ts";
import { AMOUNTS, input, money, search } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";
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

/** Reads of cells of a file of this many rows, a second header line printed again after each. */
function reads(rows: number, second: string): number {
  let count = 0;
  const watched = (cells: string[]) =>
    new Proxy(cells, {
      get(own, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) count++;
        return Reflect.get(own, key) as unknown;
      },
    });
  const again = ["", "Note", "", second];
  const body = Array.from({ length: rows }, (_, i) => [
    [
      `2026-03-${String((i % 28) + 1).padStart(2, "0")}`,
      "Shop",
      money(AMOUNTS[i % AMOUNTS.length]!),
      "Booked",
    ],
    again,
  ]).flat();
  const cells = [["Date", "Payee", "Amount", "Status"], again, ...body].map(watched);
  const { table } = input(cells);
  count = 0;
  readTable(cells, table, new Set(), undefined);
  return count;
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

  it("ENG-07@engine, FR 10: a header line printed again and again does not cost the square of the rows", () => {
    for (const second of ["Qx", "Pending"]) {
      expect(reads(40, second)).toBeGreaterThan(0);
      expect(reads(400, second)).toBeLessThanOrEqual(reads(40, second) * 11);
    }
  });
});
