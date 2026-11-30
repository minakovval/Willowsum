import { describe, expect, it } from "vitest";
import { DERIVATION_STALL_MS, derivationStalled, type DerivedSuggestion } from "../domain/index.ts";
import {
  executeDerivation,
  failIfStalled,
  startDerivation,
  type DerivationDeps,
  type DerivationRun,
  type DerivationsRun,
  type DerivationsTx,
  type HistorySourceRow,
} from "./derivations.ts";
import type { AuditHandOff } from "./rules.ts";

/**
 * BUD-21@PoC FR 30 (AC38, AC45, AC46, EC17): a derivation never stays without a visible state. An internal error ends
 * the run failed at once with no suggestions; a run whose «оброблено X з N рядків» has not changed for 5 minutes is
 * failed when looked at; duration alone never is. The clock is a fake one moved by the test, never real waiting. The
 * space's derivations live in memory here; every row and merchant is synthetic.
 */
const SPACE = "00000000-0000-4000-8000-00000000a001";
const BATCH = "00000000-0000-4000-8000-00000000b001";
const ACTOR = "00000000-0000-4000-8000-00000000c001";
const GROCERIES = "00000000-0000-4000-8000-000000000001";
const MINUTE = 60_000;

function rowsOf(n: number): HistorySourceRow[] {
  return Array.from({ length: n }, (_, i) => ({
    row: i + 1,
    date: new Date(Date.UTC(2025, 0, 1) + (i % 300) * 86_400_000).toISOString().slice(0, 10),
    amount: "-120.00",
    currency: "UAH",
    counterparty: "SILPO",
    description: "SILPO",
    shown: "SILPO",
    accountId: null,
    categoryId: GROCERIES,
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
    source: { rows: async () => rowsOf(10), existing: async (_h, ids) => new Set(ids) },
    merchants: { knownNames: async (_h, texts) => new Map(texts.map((t) => [t, "Сільпо"])) },
    transferCategory: async () => null,
    now: () => over.clock.at,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    ...over,
  };
}

const start = (d: DerivationDeps, m: ReturnType<typeof memory>) =>
  startDerivation(d, m.inSpace, { householdId: SPACE, actorAccountId: ACTOR, batchId: BATCH });

describe("BUD-21@PoC FR 30: the 5-minute rule on a fake clock", () => {
  it("BUD-21@PoC FR 30: progress unchanged for 5 minutes in a row is a stall; 4 min 59 s is not", () => {
    expect(DERIVATION_STALL_MS).toBe(5 * MINUTE);
    expect(derivationStalled(0, 5 * MINUTE - 1000)).toBe(false);
    expect(derivationStalled(0, 5 * MINUTE)).toBe(true);
  });
});

describe("BUD-21@PoC AC38: an internal error ends the derivation failed at once", () => {
  it("BUD-21@PoC AC38: a merchants' error stops the run — failed at once, no suggestions, an audit entry; a retry starts a new run that completes", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    let broken = true;
    const reported: unknown[] = [];
    const d = deps({
      clock,
      merchants: {
        knownNames: async (_h, texts) => {
          if (broken) throw new Error("merchants unavailable");
          return new Map(texts.map((t) => [t, "Сільпо"]));
        },
      },
      failed: (e) => reported.push(e),
    });
    const first = await start(d, m);
    await executeDerivation(d, m.inSpace, SPACE, first.run.id, first.rows);
    // At once: the same clock, no waiting.
    expect(m.runs.get(first.run.id)).toMatchObject({ status: "failed", endedAt: clock.at });
    expect(m.suggestions.get(first.run.id) ?? []).toEqual([]);
    expect(m.audits.at(-1)).toMatchObject({
      entity: "categorization.history-derivation",
      entityId: first.run.id,
      action: "update",
      changes: [{ field: "status", before: "running", after: "failed", sensitive: false }],
    });
    expect(reported).toHaveLength(1);

    broken = false;
    const again = await start(d, m);
    expect(again.started).toBe(true);
    expect(again.run.id).not.toBe(first.run.id);
    await executeDerivation(d, m.inSpace, SPACE, again.run.id, again.rows);
    expect(m.runs.get(again.run.id)?.status).toBe("completed");
    expect(m.suggestions.get(again.run.id)?.length).toBeGreaterThan(0);
    // The failed run keeps no suggestions after the retry either.
    expect(m.suggestions.get(first.run.id) ?? []).toEqual([]);
  });

  it("BUD-21@PoC AC38: when even the failure cannot be written the error goes on (the job is retried), the run is not shown completed", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    const d = deps({
      clock,
      merchants: {
        knownNames: async () => {
          m.breakWrites();
          throw new Error("merchants unavailable");
        },
      },
    });
    const first = await start(d, m);
    await expect(executeDerivation(d, m.inSpace, SPACE, first.run.id, first.rows)).rejects.toThrow(
      "merchants unavailable",
    );
    expect(m.runs.get(first.run.id)?.status).toBe("running");
  });
});

describe("BUD-21@PoC AC45, AC46, EC17: progress, not duration", () => {
  it("BUD-21@PoC AC45: 20 000 rows whose progress changes every 4 minutes run 80 minutes and are never failed; the run completes", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    const seen: string[] = [];
    const d = deps({
      clock,
      source: { rows: async () => rowsOf(20_000), existing: async (_h, ids) => new Set(ids) },
      merchants: {
        knownNames: async (_h, texts) => {
          clock.at += 4 * MINUTE;
          // The user looks at the step while it runs.
          const run = [...m.runs.values()][0]!;
          seen.push((await failIfStalled(d, m.inSpace, SPACE, run)).status);
          return new Map(texts.map((t) => [t, "Сільпо"]));
        },
      },
    });
    const first = await start(d, m);
    await executeDerivation(d, m.inSpace, SPACE, first.run.id);
    expect(seen).toHaveLength(20);
    expect(new Set(seen)).toEqual(new Set(["running"]));
    expect(clock.at - first.run.createdAt).toBe(80 * MINUTE);
    expect(m.runs.get(first.run.id)).toMatchObject({ status: "completed", processed: 20_000 });
    expect(m.suggestions.get(first.run.id)?.length).toBeGreaterThan(0);
  });

  it("BUD-21@PoC AC46: a run whose progress has not changed for 5 minutes is failed when looked at — not at 4 min 59 s; with an audit entry", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    const d = deps({ clock, source: { rows: async () => rowsOf(5000), existing: async () => new Set() } });
    const first = await start(d, m);
    await m.inSpace(SPACE, (tx) => tx.setProgress(SPACE, first.run.id, 1000, clock.at + MINUTE));
    clock.at += MINUTE + 5 * MINUTE - 1000;
    expect((await failIfStalled(d, m.inSpace, SPACE, m.runs.get(first.run.id)!)).status).toBe("running");
    clock.at += 1000;
    const shown = await failIfStalled(d, m.inSpace, SPACE, m.runs.get(first.run.id)!);
    expect(shown).toMatchObject({ status: "failed", processed: 1000 });
    expect(m.runs.get(first.run.id)?.status).toBe("failed");
    expect(m.audits.at(-1)).toMatchObject({
      action: "update",
      changes: [{ field: "status", before: "running", after: "failed", sensitive: false }],
    });
  });

  it("BUD-21@PoC EC17: the run ends after it was shown failed for lack of progress — it stays «Невдала», its late result is not kept", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    const d = deps({ clock, source: { rows: async () => rowsOf(5000), existing: async () => new Set() } });
    const first = await start(d, m);
    clock.at += 5 * MINUTE;
    await failIfStalled(d, m.inSpace, SPACE, m.runs.get(first.run.id)!);
    await executeDerivation(d, m.inSpace, SPACE, first.run.id, rowsOf(5000));
    expect(m.runs.get(first.run.id)?.status).toBe("failed");
    expect(m.suggestions.get(first.run.id) ?? []).toEqual([]);
  });

  it("BUD-21@PoC FR 30: a stalled run does not hold a new start (EC10 holds only for a run that moves)", async () => {
    const clock = { at: Date.parse("2026-11-30T10:00:00Z") };
    const m = memory();
    const d = deps({ clock, source: { rows: async () => rowsOf(5000), existing: async () => new Set() } });
    const first = await start(d, m);
    clock.at += 4 * MINUTE;
    expect(await start(d, m)).toMatchObject({ started: false, run: { id: first.run.id } });
    clock.at += MINUTE;
    const next = await start(d, m);
    expect(next.started).toBe(true);
    expect(m.runs.get(first.run.id)?.status).toBe("failed");
  });
});
