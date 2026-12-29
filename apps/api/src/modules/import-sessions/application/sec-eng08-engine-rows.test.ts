// ENG-08@engine FR 10, FR 11: the guards of a page of the reading's rows, on an invented sealed reading.
import { describe, expect, it } from "vitest";

import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import { decide } from "./decisions.ts";
import { engineRowsOf } from "./engine-reading.ts";

const BATCH = "00000000-0000-4000-8000-000000000001";
const FILE = "00000000-0000-4000-8000-000000000002";
const PARSE = "00000000-0000-4000-8000-000000000003";
const OTHER = "00000000-0000-4000-8000-000000000004";
/** An invented 16-digit number, put together here so that no file holds it whole. */
const LONG = ["4000", "1234", "5678", "9010"].join("");

const operation = (record: number, more: object = {}) => ({
  record,
  row: record + 1,
  marks: [],
  text: "A",
  date: "2026-04-13",
  amount: "-10.50",
  fee: null,
  balance: null,
  currency: "EUR",
  original: null,
  cells: ["digest"],
  ...more,
});

function context(operations: object[], { on = true } = {}) {
  const engine = { tables: [{ operations }], report: [], unplaced: [], rejected: [] };
  const tx = {
    findBatch: async (id: string) => (id === BATCH ? { id, state: "needs-review" } : null),
    files: async () => [{ id: FILE, fileId: OTHER }],
    reviews: async () => [],
    parses: async () => [
      { batchFileId: FILE, parseId: PARSE, state: "parsed", rowsSealed: new Uint8Array([1]) },
    ],
    engineAnswers: async () => null,
  };
  return {
    run: (work: (t: typeof tx) => unknown) => work(tx),
    open: async () => new TextEncoder().encode(JSON.stringify({ engine })),
    ports: { newEngine: async () => on },
    householdId: OTHER,
  } as unknown as Parameters<typeof engineRowsOf>[0];
}
const page = { view: "operations", limit: 100, after: null } as const;

describe("ENG-08@engine FR 11: the guards of a page of rows", () => {
  it("ENG-08@engine FR 11: a long number left in any text of a row keeps 4 characters, whatever the engine masked", async () => {
    const ctx = context([operation(1, { text: `To ${LONG}`, currency: LONG, amount: LONG })]);
    const got = await engineRowsOf(ctx, BATCH, FILE, page);
    expect(JSON.stringify(got)).not.toContain(LONG);
    expect(got.rows[0]!.text).toBe("To …9010");
  });

  it("ENG-08@engine FR 11: sums are exact plain decimal text, never an exponent", async () => {
    const ctx = context([
      operation(1, {
        amount: "-1e-8",
        balance: "12345678901.123456789",
        original: { amount: "1e-9", currency: "BTC" },
      }),
    ]);
    const [row] = (await engineRowsOf(ctx, BATCH, FILE, page)).rows;
    expect([row!.amount, row!.balance, row!.original]).toEqual([
      "-0.00000001",
      "12345678901.123456789",
      { amount: "0.000000001", currency: "BTC" },
    ]);
  });

  it("ENG-08@engine FR 11: a file that is not of the batch is not found, not an empty page", async () => {
    await expect(engineRowsOf(context([operation(1)]), BATCH, OTHER, page)).rejects.toThrow(
      BatchNotFoundError,
    );
    await expect(engineRowsOf(context([operation(1)]), OTHER, FILE, page)).rejects.toThrow(
      BatchNotFoundError,
    );
  });

  it("ENG-08@engine FR 10: a cursor is refused when its parse is not the reading's, or there is none", async () => {
    const after = { parseId: OTHER, record: 0 };
    for (const on of [true, false])
      await expect(
        engineRowsOf(context([operation(1)], { on }), BATCH, FILE, { ...page, after }),
      ).rejects.toThrow(BatchStateErrorFor);
  });
});

describe("ENG-08@engine FR 10: the parse looked at is compared under the batch's lock", () => {
  /** A new reading commits while the decision waits for the lock: what was read before the lock is stale. */
  const racing = () => {
    let parseId = PARSE;
    return {
      lockBatch: async () => {
        parseId = OTHER;
        return { id: BATCH, state: "needs-review" };
      },
      parses: async () => [{ batchFileId: FILE, parseId }],
    } as unknown as Parameters<typeof decide>[1];
  };
  const deps = { now: () => new Date(0), newId: () => OTHER } as unknown as Parameters<typeof decide>[0];

  it("ENG-08@engine FR 10: a reading replaced while waiting for the lock is refused", async () => {
    await expect(
      decide(deps, racing(), OTHER, BATCH, [{ kind: "rows-reviewed", fileId: FILE, parseId: PARSE }]),
    ).rejects.toThrow(BatchStateErrorFor);
  });

  it("ENG-08@engine FR 10: one stale parse among several decisions refuses them all", async () => {
    await expect(
      decide(deps, racing(), OTHER, BATCH, [
        { kind: "balance", fileId: FILE, choice: "keep", parseId: OTHER },
        { kind: "rows-reviewed", fileId: FILE, parseId: PARSE },
      ]),
    ).rejects.toThrow(BatchStateErrorFor);
  });
});
