// PR #2289, security review: guards of the PDF reader that no test held (IMP-12@import FR 12, FR 13).
import { describe, expect, it } from "vitest";
import { draw, flate, textPdf } from "../../../../../test/fixtures/file-parsers/pdf.ts";
import { isolatedPdfReader } from "../../index.ts";

const LINE = draw("2026-10-05 100,00", 50, 700);
const outcome = (bytes: Uint8Array): Promise<string> =>
  isolatedPdfReader()
    .readPdf(bytes)
    .then(
      ({ pages }) => `${pages.length} pages`,
      (error: { code: string }) => error.code,
    );

describe("IMP-12@import FR 12, FR 13: nothing is cut silently", () => {
  it("IMP-12@import FR 12: a file cut inside a later update is CORRUPTED, not read as its older version", async () => {
    const cut = Buffer.from(`99 0 obj\n(${"x".repeat(4096)}`);
    expect(await outcome(Buffer.concat([textPdf({ contents: [LINE] }), cut]))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: an undeclared page whose object has a generation is counted", async () => {
    // The second page is object 9: as `9 1 obj`, found through its own row of the table.
    const file = textPdf({ contents: [LINE, LINE], count: 1 }).toString("latin1");
    let row = -1;
    const changed = file
      .replace("9 0 R]", "9 1 R]")
      .replace("\n9 0 obj", "\n9 1 obj")
      .replace(/00000 n/g, (kept) => (++row === 8 ? "00001 n" : kept));
    expect(await outcome(Buffer.from(changed, "latin1"))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 13: more words than the ceiling is TOO_COMPLEX", { timeout: 60_000 }, async () => {
    // 700 000 words of one letter: 1.4 million characters, under the ceiling of characters.
    const words = flate(draw("a ".repeat(40), 50, 700).repeat(17_500));
    expect(await outcome(textPdf({ contents: [words] }))).toBe("TOO_COMPLEX");
  });
});
