// PR #2289, security review: a damaged page is refused, never read without a part of its text (IMP-12@import FR 12).
import { describe, expect, it } from "vitest";
import {
  draw,
  extraAt,
  flate,
  pdfFile,
  stream,
  textPdf,
  textPdfObjects,
  type PdfObject,
} from "../../../../../test/fixtures/file-parsers/pdf.ts";
import { isolatedPdfReader } from "../../index.ts";

const FIRST = draw("2026-10-05 100,00", 50, 700);
const SECOND = draw("2026-10-06 200,00", 50, 650);
const PART = extraAt(1);

const outcome = (bytes: Uint8Array): Promise<string> =>
  isolatedPdfReader()
    .readPdf(bytes)
    .then(
      ({ pages }) => pages.flatMap(({ words }) => words.map(({ text }) => text)).join(" "),
      (error: { code: string }) => error.code,
    );

/** A page whose drawing is in two parts; the second part is `part`, or an object the file does not have. */
function twoParts(part?: PdfObject): Buffer {
  const objects = textPdfObjects({ contents: [FIRST], extra: part === undefined ? [] : [part] });
  objects[6] = String(objects[6]).replace("/Contents 8 0 R", `/Contents [8 0 R ${PART} 0 R]`);
  return pdfFile(objects);
}

describe("IMP-12@import FR 12: a damaged page never loses rows silently", () => {
  it("IMP-12@import FR 12: a page drawn in two whole parts is read whole", async () => {
    expect(await outcome(twoParts(flate(SECOND)))).toBe("2026-10-05 100,00 2026-10-06 200,00");
  });

  it.each([
    ["is missing from the file", undefined],
    ["is not a stream", "<< /Length 5 >>"],
    ["is marked as an image", stream(SECOND, "/Filter /DCTDecode")],
  ])("IMP-12@import FR 12: a part of the page that %s is CORRUPTED", async (_, part) => {
    expect(await outcome(twoParts(part))).toBe("CORRUPTED");
  });

  it.each([
    ["a text command without its text", `${FIRST}BT /F1 12 Tf 50 650 Td Tj ET\n`],
    ["a broken text command", FIRST + SECOND.replace(" Tj", " Tq")],
    ["a string that never ends", `${FIRST}BT /F1 12 Tf (abc Tj ET\n${SECOND}`],
    ["a drawing cut inside its text", (FIRST + SECOND).slice(0, -14)],
    ["an inline image that never ends", `${FIRST}BI /W 1 /H 1 /BPC 8 /CS /G ID x\n${SECOND}`],
  ])("IMP-12@import FR 12: %s is CORRUPTED", async (_, drawing) => {
    expect(await outcome(textPdf({ contents: [drawing] }))).toBe("CORRUPTED");
  });
});
