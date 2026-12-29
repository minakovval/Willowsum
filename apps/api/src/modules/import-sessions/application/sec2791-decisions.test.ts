// ENG-07@engine FR 14, ENG-08@engine FR 4, FR 8: guards no other test held. Invented data only.
import { describe, expect, it } from "vitest";

import type { BatchHandOff } from "./batches.ts";
import { decide } from "./decisions.ts";
import { maskedEngine } from "./engine-checks.ts";
import { serverNotes } from "./reread-decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const FILE = "00000000-0000-4000-8000-000000000001";
const PARSE = "00000000-0000-4000-8000-000000000007";
const BATCH = "00000000-0000-4000-8000-000000000009";

function batch() {
  const review = {
    batchFileId: FILE,
    batchId: BATCH,
    accountId: null,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: null,
      controls: [],
      flags: [],
      clarifications: [],
      signs: { rows: [], unconfirmed: [], card: null },
      bounds: { start: null, end: null, opening: null, closing: null, currency: null },
      account: { status: "match", reasons: [] },
      engine: { open: [], systemAnswered: 0, review: { reason: "marks", rows: [2] } },
    },
  } as unknown as FileReview;
  const slots = new Map<string, Decided>();
  const audit: BatchHandOff[] = [];
  const tx = {
    lockBatch: async () => ({ id: BATCH, state: "parsed" }),
    files: async () => [{ id: FILE, fileId: "f", position: 1 }],
    failedParses: async () => [],
    parses: async () => [{ batchFileId: FILE, parseId: PARSE, state: "parsed" }],
    reviews: async () => [review],
    upsertReview: async () => undefined,
    previousStatement: async () => null,
    decisions: async (_: string, page?: { slots?: readonly string[] }) =>
      [...slots.values()].filter((d) => !page?.slots || page.slots.includes(d.slot)),
    upsertDecision: async (_: string, d: Decided) => void slots.set(d.slot, d),
    // As the database does: the batch's own decisions go with the file's.
    dropDecisions: async (_: string, fileId: string) => {
      for (const [k, d] of slots) if (d.fileId === fileId || d.fileId === null) slots.delete(k);
    },
    updateBatch: async () => undefined,
    enqueueHandOff: async (entry: BatchHandOff) => void audit.push(entry),
  };
  const send = (...inputs: DecisionInput[]) =>
    decide(
      { now: () => new Date(0), newId: () => PARSE } as never,
      tx as never,
      "member",
      BATCH,
      inputs,
      undefined,
      undefined,
      undefined,
      new Map([[FILE, new Set([2])]]) as never,
      async () => true,
    );
  return { send, audit, kinds: () => [...slots.values()].map((d) => d.decision.kind).sort() };
}

const looked: DecisionInput = { kind: "rows-reviewed", fileId: FILE, parseId: PARSE };
const typed: DecisionInput = { kind: "row-fields", fileId: FILE, row: 2, fields: { amount: "-55.55" } };
const leftOut: DecisionInput = { kind: "row", fileId: FILE, row: 2, action: "exclude" };

describe("ENG-07@engine FR 14: a change of a row after the look", () => {
  it("ENG-07@engine FR 14: typed fields take the look back", async () => {
    const b = batch();
    await b.send(looked);
    await b.send(typed);
    expect(b.kinds()).toEqual(["row-fields"]);
  });

  it("ENG-07@engine FR 14: the audit is told of the look taken back", async () => {
    const b = batch();
    await b.send(looked);
    await b.send(leftOut);
    expect(b.audit.at(-1)!.changes).toContainEqual({
      field: "files.decisions.lost",
      before: null,
      after: "rows-reviewed:1",
    });
  });

  it("ENG-07@engine FR 14: a look sent before the change in the same request does not stay", async () => {
    const b = batch();
    await b.send(looked);
    await b.send(looked, leftOut);
    expect(b.kinds()).not.toContain("rows-reviewed");
  });

  it("ENG-07@engine FR 14: the batch's own decisions stay when a look is taken back", async () => {
    const b = batch();
    await b.send({ kind: "group", fileId: null, group: "review", action: "exclude" }, looked);
    await b.send(leftOut);
    expect(b.kinds()).toEqual(["group", "row"]);
  });
});

describe("ENG-08@engine FR 4: the server's notes of a carried decision", () => {
  it("ENG-08@engine FR 4: «Створити рахунок» sent by «Розділити» stays no answer after a new reading", () => {
    const create = { kind: "file-account", fileId: FILE, account: "own", action: "create" } as const;
    const stored = { ...create, regrouped: true } as unknown as Decided["decision"];
    expect(slotOf(create)).toBe(slotOf(stored as DecisionInput));
    expect(serverNotes(stored)).toEqual({ regrouped: true });
  });
});

describe("ENG-08@engine FR 8: the worker's block at the boundary", () => {
  const block = { open: [], systemAnswered: 0, review: null };

  it.each([[{}], [[null]], [[{ group: 0, currency: "EUR", kind: "closing-balance", value: "1e5" }]]])(
    "ENG-08@engine FR 8: differences that cannot be taken hold the file: %j",
    (mismatches) => {
      expect(maskedEngine({ ...block, mismatches }).open).toEqual([{ field: "unreadable", table: null }]);
    },
  );

  it("ENG-08@engine FR 8: only the exact mark leaves a file out", () => {
    for (const skipped of ["true", 1, false, null])
      expect(maskedEngine({ ...block, skipped })).toEqual(block);
    expect(maskedEngine({ ...block, skipped: true })).toEqual({ ...block, skipped: true });
  });
});
