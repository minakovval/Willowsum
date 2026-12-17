import { describe, expect, it } from "vitest";
import { uploadBudget } from "./application/upload-budget.ts";
import {
  FILE_LIMITS,
  FileRejectedError,
  INSPECTION_LIMITS,
  PARSE_CEILINGS,
  REJECTION_CODES,
  rejection,
} from "./domain/index.ts";

const MiB = 1024 * 1024;

/** A request stream of `mib` MiB that never keeps a chunk and counts what it has served. */
function stream(mib: number) {
  const state = { pulled: 0, destroyed: false };
  const chunk = Buffer.alloc(MiB, 0x41);
  return {
    state,
    body: {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < mib; i++) {
          state.pulled++;
          yield chunk;
        }
      },
      destroy() {
        state.destroyed = true;
      },
    },
  };
}

describe("IMP-19@poc technical ceilings", () => {
  it("IMP-19@poc FR 2: a file is up to 100 MB and 100 000 rows, a batch up to 600 MB and 50 files, a parse up to 10 min — one set for every plan", () => {
    expect(FILE_LIMITS.fileBytes).toBe(100 * MiB);
    expect(PARSE_CEILINGS.rows).toBe(100_000);
    expect(PARSE_CEILINGS.cells).toBe(10_000_000);
    expect(FILE_LIMITS.requestBytes).toBe(600 * MiB);
    // The parse's 10 min and 2 GiB are file-parsers' `PARSE_LIMITS`; the upload inspection keeps its own 60 s / 512 MiB.
    expect(INSPECTION_LIMITS.timeoutMs).toBe(60_000);
    expect(INSPECTION_LIMITS.memoryMb).toBe(512);
    expect(rejection("PARSE_TIMEOUT").ceiling).toEqual({ name: "parseSeconds", limit: 60 });
  });

  it("IMP-19@poc FR 3: every ceiling's message names it and advises splitting by period; no plan, no 402", () => {
    for (const code of REJECTION_CODES) {
      const r = rejection(code, 110 * MiB);
      expect(r.status).not.toBe(402);
      expect(`${r.message.uk} ${r.message.en}`).not.toMatch(/план|тариф|plan|upgrade/i);
      if (r.ceiling && code !== "SPACE_STORAGE_LIMIT") {
        expect(r.message.uk).toContain("за періодом");
        expect(r.message.en).toContain("by period");
      }
    }
  });

  it("IMP-19@poc FR 3: a file over 100 MB is refused with its size (110 MB), counted on the stream and never kept", async () => {
    const { body, state } = stream(110);
    const err = (await uploadBudget()
      .read(body)
      .catch((e: unknown) => e)) as FileRejectedError;
    expect(err).toBeInstanceOf(FileRejectedError);
    expect(err.rejection).toMatchObject({
      code: "FILE_TOO_LARGE",
      status: 413,
      ceiling: { name: "fileBytes", limit: 100 * MiB },
      sizeBytes: 110 * MiB,
    });
    expect(err.rejection.message.en).toContain("larger than 100 MB");
    expect(err.rejection.message.en).toContain("The file is 110.0 MB.");
    expect(err.rejection.message.en).toContain("Split the file, for example by period");
    expect(state.pulled).toBe(110);
    expect(state.destroyed).toBe(true);
  });

  it("IMP-19@poc FR 3: counting the size past 100 MB stops at the request's 600 MB (that ceiling wins)", async () => {
    const { body, state } = stream(700);
    const err = (await uploadBudget()
      .read(body)
      .catch((e: unknown) => e)) as FileRejectedError;
    expect(err.code).toBe("REQUEST_TOO_LARGE");
    expect(state.pulled).toBe(601);
  });
});
