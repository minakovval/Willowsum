import { describe, expect, it, vi } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import * as errorFile from "./error-file.ts";
import type { ApplyBatchesTx } from "./apply.ts";
import type * as ReviewModule from "./review.ts";

/**
 * IMP-14@PoC FR 1: the import history counts each file's error rows. The batch's parses, reviews and decisions are read
 * once per batch, not once per file. In memory; synthetic rows.
 */
vi.mock("./review.ts", async (original) => ({
  ...(await original<typeof ReviewModule>()),
  readiness: (reviews: readonly { batchFileId: string }[]) => ({
    files: reviews.map((r) => ({
      fileId: r.batchFileId,
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
    })),
  }),
}));

const BATCH = "00000000-0000-4000-8000-000000000001";
const FILES = ["a", "b", "c", "d", "e"].map((c) => `00000000-0000-4000-8000-0000000000${c}0`);

const event = (row: number, unreadable: boolean): StatementEvent =>
  ({
    row,
    date: "2026-03-15",
    valueDate: null,
    currency: "EUR",
    legs: unreadable ? [] : [{ amount: "-1.50", currency: "EUR" }],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: `Синтетичний рядок ${row}`,
    counterparty: null,
    reference: null,
    currencyMark: null,
    flags: unreadable ? ["amount-unreadable"] : [],
  }) as StatementEvent;

function world() {
  const calls = { parses: 0, reviews: 0, decisions: 0, open: 0 };
  const sealedOf = (i: number) =>
    new TextEncoder().encode(
      JSON.stringify({
        events: { events: [event(1, false), ...Array.from({ length: i }, (_, k) => event(k + 2, true))] },
      }),
    );
  const tx = {
    findBatch: async () => ({ id: BATCH, state: "applied" }),
    application: async () => ({ inProgress: false }),
    reviews: async () => {
      calls.reviews += 1;
      return FILES.map((id) => ({ batchFileId: id, accountCurrency: "EUR", checks: {} }));
    },
    parses: async () => {
      calls.parses += 1;
      return FILES.map((id, i) => ({
        batchFileId: id,
        parseId: `p${i}`,
        state: "parsed",
        rowsSealed: sealedOf(i),
      }));
    },
    decisions: async () => {
      calls.decisions += 1;
      return [];
    },
  } as unknown as ApplyBatchesTx;
  const io = {
    open: async (_purpose: string, sealed: Uint8Array) => {
      calls.open += 1;
      return sealed;
    },
  };
  return { tx, io, calls };
}

describe("IMP-14@PoC FR 1: the import history reads each batch's parses once, not once per file", () => {
  it("IMP-14@PoC FR 1: the counts of a 5-file batch read its parses, reviews and decisions once, and open each file once", async () => {
    const { tx, io, calls } = world();
    const counts = await (
      errorFile as unknown as {
        errorRowCounts: (
          t: ApplyBatchesTx,
          o: typeof io,
          b: string,
          f: readonly string[],
        ) => Promise<Map<string, number>>;
      }
    ).errorRowCounts(tx, io, BATCH, FILES);
    expect(FILES.map((id) => counts.get(id))).toEqual([0, 1, 2, 3, 4]);
    expect(calls).toEqual({ parses: 1, reviews: 1, decisions: 1, open: FILES.length });
  });

  it("IMP-14@PoC FR 1: a file whose seal does not open counts 0 and the others still count; nothing of it leaves", async () => {
    const { tx, io } = world();
    const broken = {
      open: async (purpose: string, sealed: Uint8Array) => {
        if (purpose.includes(FILES[2]!.replaceAll("-", ""))) throw new Error("synthetic unseal failure");
        return io.open(purpose, sealed);
      },
    };
    const counts = await (
      errorFile as unknown as {
        errorRowCounts: (
          t: ApplyBatchesTx,
          o: typeof broken,
          b: string,
          f: readonly string[],
        ) => Promise<Map<string, number>>;
      }
    ).errorRowCounts(tx, broken, BATCH, FILES);
    expect(FILES.map((id) => counts.get(id))).toEqual([0, 1, 0, 3, 4]);
  });
});
