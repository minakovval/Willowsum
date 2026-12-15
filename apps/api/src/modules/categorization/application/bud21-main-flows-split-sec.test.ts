import { describe, expect, it } from "vitest";
import { historySplitCheck, type DerivationRow } from "../domain/index.ts";
import {
  executeDerivation,
  type DerivationDeps,
  type DerivationsTx,
  type HistorySourceRow,
} from "./derivations.ts";

/** Security review of #1725: the 80/20 check counts with the same rules the engine would create. Synthetic data. */
const GROCERIES = "00000000-0000-4000-8000-000000000001";
const CAFES = "00000000-0000-4000-8000-000000000007";
const TRANSFER = "00000000-0000-4000-8000-000000000008";
const START = Date.UTC(2023, 0, 1);
const dayOf = (i: number) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);

function rowOf(n: number, merchant: string | null, description: string, categoryId: string): DerivationRow {
  return {
    row: n,
    date: dayOf(n),
    amount: "-100.00",
    currency: "UAH",
    merchant,
    description,
    accountId: null,
    categoryId,
    tags: [],
  };
}

describe("BUD-21@main-flows FR 6: the 80/20 check uses the engine's rules", () => {
  it("BUD-21@main-flows FR 6: a validation row matching two rules takes the category of the first in the engine's order", () => {
    const learning = [
      ...Array.from({ length: 150 }, (_, i) => rowOf(i + 1, "Сільпо", "СІЛЬПО", GROCERIES)),
      ...Array.from({ length: 50 }, (_, i) => rowOf(151 + i, null, "КАВА ЗЕРНО", CAFES)),
    ];
    const validation = Array.from({ length: 50 }, (_, i) =>
      rowOf(201 + i, "Сільпо", "КАВА ЗЕРНО", GROCERIES),
    );
    expect(historySplitCheck([...learning, ...validation])).toMatchObject({
      status: "ready",
      rows: 50,
      covered: 50,
      agreeing: 50,
    });
  });

  it("BUD-21@main-flows FR 6: the run passes the transfer category, so a «Переказ» word rule does not cover", async () => {
    const run = {
      id: "00000000-0000-4000-8000-000000000a01",
      batchId: "00000000-0000-4000-8000-00000000b001",
      actorAccountId: "00000000-0000-4000-8000-00000000c001",
      status: "running" as const,
      count: 300,
      processed: 0,
      createdAt: 0,
      endedAt: null,
    };
    let stored: unknown = null;
    const tx = {
      run: async () => run,
      finish: async (_h: string, _id: string, _status: string, _s: unknown, _at: number, check: unknown) => {
        stored = check;
      },
    } as unknown as DerivationsTx;
    const source: HistorySourceRow[] = Array.from({ length: 300 }, (_, i) => ({
      row: i + 1,
      date: dayOf(i),
      amount: "-100.00",
      currency: "UAH",
      counterparty: null,
      description: "ПЕРЕКАЗ ВЛАСНИЙ",
      shown: "ПЕРЕКАЗ ВЛАСНИЙ",
      accountId: null,
      categoryId: null,
      transfer: true,
      tags: [],
    }));
    const deps: DerivationDeps = {
      source: { rows: async () => source, existing: async () => new Set() },
      merchants: { knownNames: async () => new Map() },
      transferCategory: async () => TRANSFER,
      now: () => 0,
      newId: () => run.id,
    };
    await executeDerivation(
      deps,
      (_h, work) => work(tx),
      "00000000-0000-4000-8000-00000000a001",
      run.id,
      source,
    );
    expect(stored).toMatchObject({ split: { status: "ready", rows: 60, covered: 0, agreeing: 0 } });
  });
});
