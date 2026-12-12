import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FileRejectedError } from "../../domain/index.ts";
import { xlsx } from "../../synthetic-files.ts";
import { inspectFile } from "./inspect.ts";

/**
 * Security review of #1625 (IMP-19@main-flows FR 2, ARC-06@PoC FR 4): the 512 MiB of a package unpacked in all is held
 * at its value — 64 elements of 8 MiB (exactly 512 MiB) plus the book's own parts are refused, every element well
 * under 100:1. Synthetic bytes only.
 */
const MiB = 1024 * 1024;

describe("Security review of #1625: the unpacked total of a ZIP package", () => {
  it("ARC-06@PoC FR 4, IMP-19@main-flows FR 2: a book a few KiB over 512 MiB unpacked is refused as ARCHIVE_LIMIT", async () => {
    const runs = Buffer.alloc(8 * MiB);
    for (let at = 0; at < runs.length; at += 64) runs.fill(randomBytes(1)[0]!, at, at + 64);
    const book = xlsx({
      extraParts: Array.from({ length: 64 }, (_, i) => ({ name: `xl/media/p${String(i)}.xml`, data: runs })),
    });
    const refusal = await inspectFile(book).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(FileRejectedError);
    expect((refusal as FileRejectedError).code).toBe("ARCHIVE_LIMIT");
  }, 120_000);
});
