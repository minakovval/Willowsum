import { describe, expect, it, vi } from "vitest";
import type * as Application from "./application/index.ts";

/**
 * sec1341 (ARC-03@PoC FR 7, #1099, #1100): «Звірити з випискою», «Коригування» and «Відкат» read today(space) once,
 * before `settlePending` and before the accounts transaction; inside the transaction the use case gets the same date
 * and never reads module household again. Space near midnight: a first read gives 2026-11-15, a second 2026-11-16.
 */
const seen: { phase: string; today: string }[] = [];
let inTx = false;
vi.mock("./application/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Application>();
  const use = (name: string) => async (deps: { today: (h: string) => Promise<string> }) => {
    seen.push({ phase: `${name}${inTx ? " in tx" : ""}`, today: await deps.today("hh-1") });
    return name === "statementAdjustment" ? { kind: "ok" } : { result: { kind: "ok" }, handOff: null };
  };
  return {
    ...original,
    settlePending: async (deps: { today: (h: string) => Promise<string> }) => {
      seen.push({ phase: `settlePending${inTx ? " in tx" : ""}`, today: await deps.today("hh-1") });
      return { kind: "settled", ids: [] };
    },
    reconcileStatement: use("reconcileStatement"),
    statementAdjustment: use("statementAdjustment"),
    rollbackStatement: use("rollbackStatement"),
  };
});

const { createAccountStatements } = await import("./index.ts");

function setup() {
  seen.length = 0;
  const reads: boolean[] = [];
  let n = 0;
  const services = {
    deps: {
      today: async () => {
        reads.push(inTx);
        return n++ === 0 ? "2026-11-15" : "2026-11-16";
      },
    },
  } as never;
  const db = {
    inHousehold: async (_h: string, work: (q: unknown) => Promise<unknown>) => {
      inTx = true;
      try {
        return await work({});
      } finally {
        inTx = false;
      }
    },
  } as never;
  return { statements: createAccountStatements(db, services), reads };
}

describe("sec1341 ARC-03@PoC FR 7 (#1099, #1100): account statements read today once, outside the transaction", () => {
  it.each([
    [
      "reconcile",
      (s: ReturnType<typeof setup>["statements"]) => s.reconcile("hh-1", { accountId: "a" } as never),
    ],
    ["adjustment", (s: ReturnType<typeof setup>["statements"]) => s.adjustment("hh-1", "a", "UAH")],
    [
      "rollback",
      (s: ReturnType<typeof setup>["statements"]) => s.rollback("hh-1", { accountId: "a" } as never),
    ],
  ])(
    "sec1341 ARC-03@PoC FR 7: %s — one read, before the transaction, the same date everywhere",
    async (_n, run) => {
      const { statements, reads } = setup();
      await run(statements);
      expect(reads).toEqual([false]);
      expect(new Set(seen.map((s) => s.today))).toEqual(new Set(["2026-11-15"]));
    },
  );
});
