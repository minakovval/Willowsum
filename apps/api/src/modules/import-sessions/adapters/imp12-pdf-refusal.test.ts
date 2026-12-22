import { describe, expect, it } from "vitest";
import { PDF_LIMITS, PdfReadError, type PdfRefusal, type PdfWarning } from "../../file-parsers/index.ts";
import { parseRefusal } from "../application/parse.ts";
import { PDF_WARNING_TEXTS } from "../domain/parse.ts";
import { pdfRefusalCode, storageRejection } from "./parse-ports.ts";

const refusal = (code: PdfRefusal) => parseRefusal(pdfRefusalCode(new PdfReadError(code)), storageRejection);

describe("IMP-12@import: a PDF's refusal says why and names the ceiling", () => {
  it.each([
    ["FILE_TOO_LARGE", "pdfFileBytes", PDF_LIMITS.fileBytes, /^Файл більший за 25 МБ\./, /larger than 25 MB/],
    ["TOO_MANY_PAGES", "pdfPages", PDF_LIMITS.pages, /^Забагато сторінок \(до 60\)\./, /up to 60/],
    ["TIMEOUT", "pdfSeconds", PDF_LIMITS.timeoutMs / 1000, /^Обробка триває занадто довго/, /over 180 s/],
    ["MEMORY", "pdfMemoryMb", PDF_LIMITS.totalMemoryMb, /768 МБ/, /768 MB/],
  ] as const)(
    "IMP-12@import FR 13, IMP-01@import FR 16: %s names its own ceiling",
    (code, name, limit, uk, en) => {
      const { ceiling, message } = refusal(code);
      expect(ceiling).toEqual({ name, limit });
      expect(message.uk).toMatch(uk);
      expect(message.uk).toMatch(/Розділіть PDF/);
      expect(message.en).toMatch(en);
      expect(message.en).toMatch(/Split the PDF/);
    },
  );

  it("IMP-12@import FR 13: too much text or too many objects is its own refusal", () => {
    expect(refusal("TOO_COMPLEX").message.uk).toMatch(/^PDF занадто складний/);
    expect(refusal("TOO_COMPLEX").message.en).toMatch(/too complex/);
  });

  it("IMP-12@import AC7: a damaged PDF is «Файл пошкоджено»; one with a password is not", () => {
    expect(refusal("CORRUPTED").message.uk).toBe("Файл пошкоджено");
    expect(refusal("ENCRYPTED").message.uk).toMatch(/^Файл зашифровано/);
  });

  it("IMP-12@import FR 2, FR 8, EC3: every warning of the reader has its text in uk and en", () => {
    const all: Record<PdfWarning, { uk: string; en: string }> = PDF_WARNING_TEXTS;
    expect(all["active-content-ignored"].uk).toMatch(/^Активний вміст проігноровано/);
    expect(all["mixed-pages"].uk).toMatch(/^Змішані сторінки/);
    expect(all["visual-order-script"].uk).toMatch(/На дати й суми це не впливає/);
    for (const { en } of Object.values(all)) expect(en).not.toMatch(/[а-яіїєґ]/i);
  });
});
