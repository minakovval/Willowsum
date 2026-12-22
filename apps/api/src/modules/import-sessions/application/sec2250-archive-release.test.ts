import { describe, expect, it } from "vitest";
import { addFiles, type BatchesTx, type Originals, type SpaceTx } from "./batches.ts";

/** Security review of #2250: a failure half-way through an archive must not keep its place (429 for everyone after). */
describe("an archive's place after a failure (IMP-01@import FR 8, FR 16)", () => {
  it("IMP-01@import FR 16: a storage failure on one file of an archive still calls `done`", async () => {
    let released = 0;
    const batch = { id: "b", state: "uploaded" };
    const run: SpaceTx = (work) =>
      work({ findBatch: async () => batch, files: async () => [] } as unknown as BatchesTx);
    const originals = {
      budget: () => ({}),
      receive: async () => ({
        files: [{ fileName: "a.csv", store: () => Promise.reject(new Error("synthetic storage failure")) }],
        done: () => void released++,
      }),
    } as unknown as Originals;
    const stream = Object.assign((async function* () {})(), { destroy: () => undefined });
    await expect(
      addFiles(
        { newId: () => "id", now: () => new Date(0) },
        run,
        originals,
        { actorId: "a", householdId: "h" },
        "b",
        {
          declaredBytes: undefined,
          files: (async function* () {
            yield { fileName: "a.zip", stream };
          })(),
        },
      ),
    ).rejects.toThrow("synthetic storage failure");
    expect(released).toBe(1);
  });
});
