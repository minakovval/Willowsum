/** ENG-12@engine FR 9: a file the new engine fails on is not read, and the measure goes on. SYNTHETIC rows. */
import { expect, it, vi } from "vitest";

import { UPLOADED } from "./defect.test-helper.ts";
import { nextEngine } from "./engine-next.ts";

vi.mock("../../../src/modules/file-parsers/application/index.ts", async (original) => ({
  ...(await original<object>()),
  readEngineFile: () => {
    throw new Error("a failure of the engine");
  },
}));

it("ENG-12@engine FR 9: a file the engine fails on is counted as not read", async () => {
  const bytes = new TextEncoder().encode("Date,Description,Amount\n2026-04-03,SAMPLE A,-5.00\n");
  const reading = await nextEngine().read(bytes, {
    accountKind: null,
    previousStatement: null,
    memory: null,
    uploadDate: UPLOADED,
  });
  expect(reading.read).toBe(false);
  expect(reading.offered).toEqual([]);
});
