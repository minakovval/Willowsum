import { describe, expect, it } from "vitest";
import { RESULT_CHARS, statementResultBound } from "./result-bounds.ts";

describe("IMP-19@main-flows FR 2: the bound of the parse worker's answer", () => {
  it("IMP-19@main-flows FR 2: the answer of a 100 MiB file may be up to 256 MiB, no more", () => {
    expect(RESULT_CHARS).toBe(256 * 1024 * 1024);
    expect(statementResultBound()).toBe(RESULT_CHARS);
  });
  it("IMP-19@main-flows FR 2: a caller can only lower the bound, never raise it", () => {
    expect(statementResultBound(16 * 1024 * 1024)).toBe(16 * 1024 * 1024);
    expect(statementResultBound(RESULT_CHARS * 2)).toBe(RESULT_CHARS);
  });
});
