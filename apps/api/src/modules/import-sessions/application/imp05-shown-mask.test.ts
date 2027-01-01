import { describe, expect, it } from "vitest";
import type { StatementAnalysis } from "../../file-parsers/index.ts";
import { originalTarget } from "./original.ts";
import { maskedAnalysis } from "./review-rows.ts";

/** IMP-05 «Бізнес-правила», IMP-08@poc FR 4 (security): what the reading shows of a file. Synthetic. */
const decision = (value: string, cell: string) => ({
  chosen: { value, examples: [{ cell, reads: cell }] },
  alternatives: [],
  evidence: [],
});
const column = (n: number, header: string, role: string, cell: string) => ({
  column: n,
  header,
  role: decision(role, cell),
});

describe("IMP-08@poc FR 4 (security): the analysis' examples of an account column", () => {
  it("IMP-08@poc FR 4: a short number in an account column shows its last 4, another column keeps it", () => {
    const analysis = {
      table: { headerRow: 1, dataRows: 1, evidence: [] },
      columns: [column(1, "Рахунок", "account", "123456"), column(2, "Опис", "description", "123456")],
      dates: null,
      numbers: null,
      sign: null,
      currency: { mode: "unknown", code: null, evidence: [] },
    } as unknown as StatementAnalysis;
    const shown = maskedAnalysis(analysis).columns.map((c) => c.role.chosen.examples[0]);
    expect(shown).toEqual([
      { cell: "…3456", reads: "…3456" },
      { cell: "123456", reads: "123456" },
    ]);
  });
});

const BATCH = "00000000-0000-4000-8000-000000000001";
const FILE = "00000000-0000-4000-8000-000000000002";

const targetOf = (sealed: object) =>
  originalTarget(
    {
      findBatch: async () => ({ id: BATCH, state: "review" }),
      files: async () => [{ id: FILE, fileId: "stored-file" }],
      parses: async () => [
        {
          batchFileId: FILE,
          parseId: "p",
          state: "parsed",
          rowsSealed: new Uint8Array(1),
          usedRecipeId: null,
        },
      ],
    } as unknown as Parameters<typeof originalTarget>[0],
    async () => new TextEncoder().encode(JSON.stringify(sealed)),
    BATCH,
    FILE,
  );

describe("IMP-08@poc FR 4 (security): the parse's columns mask the original only when they are the upload's", () => {
  it.each([
    ["an exact parse of the file as uploaded", { readOptions: {} }, true],
    ["a parse of a corrected error file", { readOptions: {}, corrected: true }, false],
    ["an older parse that kept no options", { reading: null }, false],
  ])("IMP-08@poc FR 4: %s", async (_, sealed, expected) => {
    expect((await targetOf(sealed)).columnsOfUpload).toBe(expected);
  });
});
