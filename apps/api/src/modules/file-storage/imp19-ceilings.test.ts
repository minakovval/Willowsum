import { describe, expect, it } from "vitest";
import { BATCH_LIMITS } from "../import-sessions/domain/batch.ts";
import { TABLE_LIMITS } from "../file-parsers/domain/table.ts";
import { uploadBudget } from "./application/upload-budget.ts";
import {
  FILE_LIMITS,
  FileRejectedError,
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

describe("IMP-19@PoC technical ceilings", () => {
  it("IMP-19@PoC FR 2: a file is up to 25 MB and 20 000 rows, a batch up to 150 MB and 50 files, a parse up to 60 s — one set for every plan", () => {
    expect(FILE_LIMITS.fileBytes).toBe(25 * MiB);
    expect(PARSE_CEILINGS.rows).toBe(20_000);
    expect(TABLE_LIMITS.maxRows).toBe(20_000);
    expect(BATCH_LIMITS).toEqual({ files: 50, bytes: 150 * MiB });
    expect(FILE_LIMITS.requestBytes).toBe(150 * MiB);
    expect(PARSE_CEILINGS.timeoutMs).toBe(60_000);
    expect(rejection("PARSE_TIMEOUT").ceiling).toEqual({ name: "parseSeconds", limit: 60 });
  });

  it("IMP-19@PoC FR 3: every ceiling's message names it and advises splitting by period; no plan, no 402", () => {
    for (const code of REJECTION_CODES) {
      const r = rejection(code, 30 * MiB);
      expect(r.status).not.toBe(402);
      expect(`${r.message.uk} ${r.message.en}`).not.toMatch(/план|тариф|plan|upgrade/i);
      if (r.ceiling && code !== "SPACE_STORAGE_LIMIT") {
        expect(r.message.uk).toContain("за періодом");
        expect(r.message.en).toContain("by period");
      }
    }
  });

  it("IMP-19@PoC FR 3: a file over 25 MB is refused with its size (30 MB), counted on the stream and never kept", async () => {
    const { body, state } = stream(30);
    const err = (await uploadBudget()
      .read(body)
      .catch((e: unknown) => e)) as FileRejectedError;
    expect(err).toBeInstanceOf(FileRejectedError);
    expect(err.rejection).toMatchObject({
      code: "FILE_TOO_LARGE",
      status: 413,
      ceiling: { name: "fileBytes", limit: 25 * MiB },
      sizeBytes: 30 * MiB,
    });
    expect(err.rejection.message.en).toContain("larger than 25 MB");
    expect(err.rejection.message.en).toContain("The file is 30.0 MB.");
    expect(err.rejection.message.en).toContain("Split the file, for example by period");
    expect(state.pulled).toBe(30);
    expect(state.destroyed).toBe(true);
  });

  it("IMP-19@PoC FR 3: counting the size past 25 MB stops at the request's 150 MB (that ceiling wins)", async () => {
    const { body, state } = stream(200);
    const err = (await uploadBudget()
      .read(body)
      .catch((e: unknown) => e)) as FileRejectedError;
    expect(err.code).toBe("REQUEST_TOO_LARGE");
    expect(state.pulled).toBe(151);
  });
});
