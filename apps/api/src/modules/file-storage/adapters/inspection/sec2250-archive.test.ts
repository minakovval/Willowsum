import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { UNPACK_TIMEOUT_MS } from "../../../../../../../tools/test-guards/budgets.mjs";
import { FileRejectedError } from "../../domain/index.ts";
import { csv, zip } from "../../synthetic-files.ts";
import { expandArchive } from "./archive.ts";

/** Security review of #2250: the guards of FR 16 that the first tests left without a test of their own. */
const MiB = 1024 * 1024;

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof FileRejectedError) return error.code;
    throw error;
  }
  return "accepted";
}

const stored = (name: string, data: Buffer) => ({ name, data, method: 0 as const });

describe("archive ceilings over every level (IMP-01@import FR 16)", () => {
  it(
    "IMP-01@import FR 16: the 200 MB are counted over nested archives together, not for each one",
    async () => {
      // 80 + 80 + 30 + 30 MiB: the outer archive and each inner one stay under 200 MiB alone.
      const inner = zip([stored("a.csv", Buffer.alloc(40 * MiB, 0x61))]);
      const outer = zip([stored("1.zip", inner), stored("2.zip", inner), stored("3.zip", inner)]);
      expect(await codeOf(expandArchive(outer, "a.zip"))).toBe("ARCHIVE_TOO_LARGE");
    },
    UNPACK_TIMEOUT_MS,
  );

  it(
    "IMP-01@import FR 16: a GZ inside a ZIP spends the same 200 MB",
    async () => {
      const gz = gzipSync(Buffer.concat([Buffer.alloc(60 * MiB, 0x61), pseudoRandom(MiB)]));
      const outer = zip(["1", "2", "3", "4"].map((n) => stored(`${n}.csv.gz`, gz)));
      expect(await codeOf(expandArchive(outer, "a.zip"))).toBe("ARCHIVE_TOO_LARGE");
    },
    UNPACK_TIMEOUT_MS,
  );

  it("IMP-01@import FR 16: entries that share the same bytes (an overlapping bomb) are refused", async () => {
    const bytes = zip([
      { name: "a.csv", data: csv() },
      { name: "b.csv", data: csv() },
    ]);
    expect(await codeOf(expandArchive(bytes, "a.zip"))).toBe("accepted");
    // The second directory record points at the first entry's data.
    bytes.writeUInt32LE(0, bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 42);
    expect(await codeOf(expandArchive(bytes, "a.zip"))).toBe("CORRUPTED");
  });

  it("IMP-01@import FR 16: two entries of one name are refused, so none is lost in silence", async () => {
    const twice = [
      { name: "a.csv", data: csv() },
      { name: "a.csv", data: "x,y\n1,2\n" },
    ];
    expect(await codeOf(expandArchive(zip(twice), "a.zip"))).toBe("CORRUPTED");
  });
});

/** Bytes that do not compress, so the ratio ceiling stays quiet (a fixed generator, no real randomness needed). */
function pseudoRandom(size: number): Buffer {
  const out = Buffer.alloc(size);
  let x = 2250;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}
