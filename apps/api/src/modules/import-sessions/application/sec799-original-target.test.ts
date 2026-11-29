import { describe, expect, it } from "vitest";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import { originalTarget } from "./original.ts";

const BATCH = "00000000-0000-4000-8000-000000000001";
const FILE = "00000000-0000-4000-8000-000000000002";
const sealed = new TextEncoder().encode(JSON.stringify({ reading: null }));
const open = async () => sealed;

// A fake of the two transactions with only what originalTarget reads.
const tx = (parses: readonly object[]) =>
  ({
    findBatch: async () => ({ id: BATCH, state: "review" }),
    files: async () => [{ id: FILE, fileId: "stored-file" }],
    parses: async () => parses,
  }) as unknown as Parameters<typeof originalTarget>[0];

describe("IMP-08@PoC FR 4 (security): the original is read only for a parsed file of the batch", () => {
  it("IMP-08@PoC FR 4: a file of the batch with no parse is «not found»", async () => {
    await expect(originalTarget(tx([]), open, BATCH, FILE)).rejects.toBeInstanceOf(BatchNotFoundError);
  });

  it("IMP-08@PoC FR 4: a parse not in the state «parsed» is a state conflict even with sealed rows", async () => {
    const parse = {
      batchFileId: FILE,
      parseId: "p",
      state: "failed",
      rowsSealed: sealed,
      usedRecipeId: null,
    };
    await expect(originalTarget(tx([parse]), open, BATCH, FILE)).rejects.toBeInstanceOf(BatchStateErrorFor);
  });
});
