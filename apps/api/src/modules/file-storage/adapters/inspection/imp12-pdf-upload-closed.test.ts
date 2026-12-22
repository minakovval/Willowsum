import { describe, expect, it } from "vitest";
import { draw, encryptedPdf, textPdf } from "../../../../../test/fixtures/file-parsers/pdf.ts";
import { inspectFile } from "./inspect.ts";

/**
 * IMP-12@import, wave 19 row 22: the text layer can be read, but nothing turns it into operations yet (row 23). Until
 * then a PDF is refused at upload as before, so nobody sees one as imported.
 */
describe("IMP-12@import: a PDF is not accepted while its table cannot be restored", () => {
  const drawing = draw("2026-10-05 Оплата 100,00", 50, 700);
  it.each([
    ["a healthy PDF", textPdf({ contents: [drawing] })],
    ["a PDF with a password", encryptedPdf(drawing, "synthetic")],
  ])("IMP-12@import FR 1: %s is «Формат не підтримується» at upload", async (_, bytes) => {
    await expect(inspectFile(bytes)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });
});
