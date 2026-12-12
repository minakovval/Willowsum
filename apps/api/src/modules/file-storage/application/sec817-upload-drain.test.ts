import { describe, expect, it } from "vitest";
import { FileRejectedError, FILE_LIMITS } from "../domain/index.ts";
import { uploadBudget } from "./upload-budget.ts";

const MiB = 1024 * 1024;

/** A request stream of `mib` chunks of 1 MiB; records the largest growth of ArrayBuffer memory while it is read. */
function stream(mib: number) {
  const state = { pulled: 0, destroyed: false, peakGrowth: 0 };
  const chunk = Buffer.alloc(MiB, 0x41);
  const base = process.memoryUsage().arrayBuffers;
  return {
    state,
    body: {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < mib; i++) {
          state.pulled++;
          state.peakGrowth = Math.max(state.peakGrowth, process.memoryUsage().arrayBuffers - base);
          yield chunk;
        }
      },
      destroy() {
        state.destroyed = true;
      },
    },
  };
}

async function failure(work: Promise<unknown>): Promise<FileRejectedError> {
  const error = await work.then(
    () => new Error("accepted"),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(FileRejectedError);
  return error as FileRejectedError;
}

describe("IMP-19@PoC FR 3: counting an oversized file stays within the request (sec, PR 817)", () => {
  it("IMP-19@PoC FR 3: the counted rest of a file is never kept in memory", async () => {
    const { body, state } = stream(512);
    const err = await failure(
      uploadBudget(undefined, { ...FILE_LIMITS, fileBytes: MiB, requestBytes: 1024 * MiB }).read(body),
    );
    expect(err.rejection).toMatchObject({ code: "FILE_TOO_LARGE", sizeBytes: 512 * MiB });
    expect(state.pulled).toBe(512);
    expect(state.peakGrowth).toBeLessThan(64 * MiB);
    expect(state.destroyed).toBe(true);
  });

  it("IMP-19@PoC FR 3: counting stops at the request's budget shared by the files before it, not at the file's own bytes", async () => {
    const budget = uploadBudget(undefined, { ...FILE_LIMITS, fileBytes: 25 * MiB, requestBytes: 150 * MiB });
    for (let i = 0; i < 5; i++) await budget.read(stream(24).body); // 120 MiB already read
    const big = stream(40);
    const err = await failure(budget.read(big.body));
    expect(err.code).toBe("REQUEST_TOO_LARGE");
    expect(big.state.pulled).toBe(31);
    expect(big.state.destroyed).toBe(true);
    expect(err.rejection.sizeBytes).toBeUndefined();
  });

  it("IMP-19@PoC FR 3: a batch's smaller room ends the counting too (its budget, not 600 MiB)", async () => {
    const big = stream(80);
    const err = await failure(
      uploadBudget(undefined, { ...FILE_LIMITS, requestBytes: 40 * MiB }).read(big.body),
    );
    expect(err.code).toBe("REQUEST_TOO_LARGE");
    expect(big.state.pulled).toBe(41);
    expect(err.rejection.sizeBytes).toBeUndefined();
  });

  it("IMP-19@PoC FR 3: the answer adds only the file's own size; the message holds no content or name", async () => {
    const err = await failure(uploadBudget().read(stream(110).body));
    expect(Object.keys(err.rejection).sort()).toEqual(["ceiling", "code", "message", "sizeBytes", "status"]);
    expect(err.rejection.message.en).not.toMatch(/A{4}/);
    expect(err.message).toBe("File rejected: FILE_TOO_LARGE");
  });
});
