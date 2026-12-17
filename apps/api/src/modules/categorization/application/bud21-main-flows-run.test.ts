import { describe, expect, it } from "vitest";
import { MAIN_FLOWS_UNCERTAIN_FROM_PERCENT, type DerivedSuggestion } from "../domain/index.ts";
import {
  executeDerivation,
  startDerivation,
  type DerivationDeps,
  type DerivationRun,
  type DerivationsRun,
  type DerivationsTx,
  type HistorySourceRow,
} from "./derivations.ts";
import type { AuditHandOff } from "./rules.ts";

/**
 * BUD-21@poc FR 30 (AC38, AC45, AC46, EC17): a derivation never stays without a visible state. An internal error ends
 * the run failed at once with no suggestions; a run whose «оброблено X з N рядків» has not changed for 5 minutes is
 * failed when looked at; duration alone never is. The clock is a fake one moved by the test, never real waiting. The
 * space's derivations live in memory here; every row and merchant is synthetic.
 */
const SPACE = "00000000-0000-4000-8000-00000000a001";
const BATCH = "00000000-0000-4000-8000-00000000b001";
const ACTOR = "00000000-0000-4000-8000-00000000c001";
const GROCERIES = "00000000-0000-4000-8000-000000000001";

const HOME = "00000000-0000-4000-8000-000000000002";
const GIFTS = "00000000-0000-4000-8000-000000000003";

/** `n` rows of one merchant: the latest `top` in GROCERIES, the others alternating HOME and GIFTS. */
function rowsOf(top: number, n: number): HistorySourceRow[] {
  return Array.from({ length: n }, (_, i) => ({
    row: i + 1,
    date: new Date(Date.UTC(2025, 0, 1) + i * 5 * 86_400_000).toISOString().slice(0, 10),
    amount: "-120.00",
    currency: "UAH",
    counterparty: "SILPO",
    description: "SILPO",
    shown: "SILPO",
    accountId: null,
    categoryId: i >= n - top ? GROCERIES : i % 2 === 0 ? HOME : GIFTS,
    transfer: false,
    tags: [],
  }));
}

/** The space's derivations in memory, as the module's transaction keeps them. */
function memory() {
  const runs = new Map<string, DerivationRun>();
  const suggestions = new Map<string, DerivedSuggestion[]>();
  const audits: AuditHandOff[] = [];
  let failWrites = false;
  const tx: DerivationsTx = {
    lockBatch: async () => undefined,
    lockSpace: async () => undefined,
    runningCount: async () => [...runs.values()].filter((r) => r.status === "running").length,
    pruneFinished: async () => 0,
    running: async (_h, batchId) =>
      [...runs.values()].find((r) => r.batchId === batchId && r.status === "running") ?? null,
    latest: async () => null,
    run: async (_h, id) => {
      if (failWrites) throw new Error("database gone");
      return runs.get(id) ?? null;
    },
    insertRun: async (_h, r) => void runs.set(r.id, r),
    enqueueRun: async () => undefined,
    enqueueAudit: async (_h, a) => void audits.push(a),
    setProgress: async (_h, id, processed, at) => {
      const r = runs.get(id);
      if (r?.status === "running" && processed > r.processed)
        runs.set(id, { ...r, processed, progressAt: at });
    },
    finish: async (_h, id, status, s, at) => {
      const r = runs.get(id)!;
      runs.set(id, { ...r, status, endedAt: at, processed: status === "completed" ? r.count : r.processed });
      suggestions.set(id, [...s]);
    },
    suggestions: async (_h, id) => (suggestions.get(id) ?? []).map((s, i) => ({ ...s, ordinal: i + 1 })),
    batches: async () => [],
    forget: async () => 0,
    latestPerBatch: async () => [],
    rejections: async () => new Set(),
    reject: async () => true,
  };
  const inSpace: DerivationsRun = (_h, work) => work(tx);
  return {
    runs,
    suggestions,
    audits,
    inSpace,
    breakWrites: () => {
      failWrites = true;
    },
  };
}

function deps(over: Partial<DerivationDeps> & { clock: { at: number } }): DerivationDeps {
  let id = 0;
  return {
    source: { rows: async () => rowsOf(10, 10), existing: async (_h, ids) => new Set(ids) },
    merchants: { knownNames: async (_h, texts) => new Map(texts.map((t) => [t, "Сільпо"])) },
    transferCategory: async () => null,
    now: () => over.clock.at,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    ...over,
  };
}

const start = (d: DerivationDeps, m: ReturnType<typeof memory>) =>
  startDerivation(d, m.inSpace, { householdId: SPACE, actorAccountId: ACTOR, batchId: BATCH });

/** The kinds a run of `top` of `n` rows gives, with the production setting of the threshold (FR 4: 40 %). */
async function kinds(top: number, n: number): Promise<string[]> {
  const m = memory();
  const d = deps({
    clock: { at: Date.parse("2026-12-13T10:00:00Z") },
    source: { rows: async () => rowsOf(top, n), existing: async (_h, ids) => new Set(ids) },
    mixedFromPercent: MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
  });
  const first = await start(d, m);
  await executeDerivation(d, m.inSpace, SPACE, first.run.id, first.rows);
  return (m.suggestions.get(first.run.id) ?? []).map((s) => s.kind);
}

describe("BUD-21@main-flows FR 4: a derivation run gives «невпевнене» from 40 %", () => {
  it("BUD-21@main-flows FR 4: a top share between 40 % and 60 % gives a suggestion at run level", async () => {
    expect(await kinds(5, 10)).toEqual(["conflicting"]);
    expect(await kinds(4, 10)).toEqual(["conflicting"]);
  });

  it("BUD-21@main-flows FR 4: a top share below 40 % gives none", async () => {
    expect(await kinds(39, 100)).toEqual([]);
  });

  it("BUD-21@main-flows FR 4: the run without the setting keeps the PoC 60 %", async () => {
    const m = memory();
    const d = deps({
      clock: { at: 0 },
      source: { rows: async () => rowsOf(5, 10), existing: async (_h, ids) => new Set(ids) },
    });
    const first = await start(d, m);
    await executeDerivation(d, m.inSpace, SPACE, first.run.id, first.rows);
    expect(m.suggestions.get(first.run.id) ?? []).toEqual([]);
  });
});
