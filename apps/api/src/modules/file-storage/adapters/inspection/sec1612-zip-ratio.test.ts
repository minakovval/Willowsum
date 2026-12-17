import { randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { FileRejectedError } from "../../domain/index.ts";
import { xlsx } from "../../synthetic-files.ts";
import { inspectFile } from "./inspect.ts";

/**
 * Security review of #1612 (IMP-19@main-flows FR 2, ARC-06@poc FR 4): with 512 MiB unpacked allowed in all, the ratio of
 * one element is the bound that stops a small package from unpacking to that size. An element just over 100:1 (about
 * 150–260:1, far under a bomb of spaces) is refused.
 */
describe("Security review of #1612: the ZIP ratio bound holds near its value", () => {
  it("ARC-06@poc FR 4, IMP-19@main-flows FR 2: an element compressed about 200:1 is refused as ARCHIVE_LIMIT", async () => {
    const data = Buffer.alloc(4 * 1024 * 1024, 0x20);
    for (let i = 0; i < data.length; i += 768) data[i] = randomBytes(1)[0]!;
    const ratio = data.length / deflateRawSync(data, { level: 9 }).length;
    expect(ratio).toBeGreaterThan(100); // the requirement's 100:1, not the constant
    expect(ratio).toBeLessThan(500);
    const refusal = await inspectFile(xlsx({ extraParts: [{ name: "xl/styles.xml", data }] })).catch(
      (e: unknown) => e,
    );
    expect(refusal).toBeInstanceOf(FileRejectedError);
    expect((refusal as FileRejectedError).code).toBe("ARCHIVE_LIMIT");
  });
});
