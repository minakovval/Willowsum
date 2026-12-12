import { describe, expect, it } from "vitest";
import { StatementParseError } from "./run.ts";
import { isolatedStatementParser } from "./run.ts";

describe("IMP-08@PoC FR 4: the original's cells are read in the isolated parse worker", () => {
  it("IMP-08@PoC FR 4: a page comes back from the worker with the cells as text", async () => {
    const page = await isolatedStatementParser().readOriginal(
      async () => new TextEncoder().encode("Дата;Сума\n01.03.2026;10.00\n"),
      {},
      1,
    );
    expect(page.rows).toEqual([
      { row: 1, cells: ["Дата", "Сума"] },
      { row: 2, cells: ["01.03.2026", "10.00"] },
    ]);
  });

  it("IMP-08@PoC FR 4: a file over the size ceiling is refused with the parse's own code", async () => {
    const big = new Uint8Array(100 * 1024 * 1024 + 1);
    await expect(isolatedStatementParser().readOriginal(async () => big, {}, 1)).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
    expect(new StatementParseError("CORRUPTED").code).toBe("CORRUPTED");
  });
});
