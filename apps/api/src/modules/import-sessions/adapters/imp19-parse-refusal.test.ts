import { describe, expect, it } from "vitest";
import { PARSE_LIMITS, StatementParseError } from "../../file-parsers/index.ts";
import { parseRefusal } from "../application/parse.ts";
import { refusalCode, storageRejection } from "./parse-ports.ts";

/**
 * IMP-19@main-flows FR 2, FR 3: a background parse stopped by its own ceiling (file-parsers' `PARSE_LIMITS`: 10 min,
 * 2 GiB) names that ceiling, not the upload inspection's 60 s / 512 MiB.
 */
describe("IMP-19@main-flows FR 3: the background parse's ceilings are named in its refusal", () => {
  it("IMP-19@main-flows FR 3: a parse over 10 min is refused naming 10 min and advising to split the file", () => {
    const r = parseRefusal(refusalCode(new StatementParseError("PARSE_TIMEOUT")), storageRejection);
    expect(r.ceiling).toEqual({ name: "parseSeconds", limit: PARSE_LIMITS.timeoutMs / 1000 });
    expect(r.message.uk).toBe(
      "Розбір триває занадто довго (понад 10 хв). Розділіть файл, наприклад за періодом, і завантажте частини.",
    );
    expect(r.message.en).toMatch(/over 10 min\)\. Split the file/);
  });

  it("IMP-19@main-flows FR 3: a parse over 2 GiB of memory is refused naming 2 GB and advising to split the file", () => {
    const r = parseRefusal(refusalCode(new StatementParseError("PARSE_MEMORY")), storageRejection);
    expect(r.ceiling).toEqual({ name: "parseMemoryMb", limit: PARSE_LIMITS.memoryMb });
    expect(r.message.uk).toBe(
      "Розбір файлу потребує понад 2 ГБ пам'яті. Розділіть файл, наприклад за періодом, і завантажте частини.",
    );
    expect(r.message.en).toMatch(/over 2 GB of memory\. Split the file/);
  });
});
