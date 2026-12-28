/** ENG-12@engine FR 13: an unknown code stops the measure, it is no failed file. SYNTHETIC rows. */
import { expect, it, vi } from "vitest";

import type * as Parsers from "../../../src/modules/file-parsers/application/index.ts";
import { UPLOADED } from "./defect.test-helper.ts";
import { nextEngine } from "./engine-next.ts";

vi.mock("../../../src/modules/file-parsers/application/index.ts", async (original) => {
  const real = await original<typeof Parsers>();
  return {
    ...real,
    readEngineFile: (...given: Parameters<typeof real.readEngineFile>) => {
      const reading = real.readEngineFile(...given);
      const tables = reading.tables.map((t) => ({
        ...t,
        operations: t.operations.map((o) => ({ ...o, marks: ["unheard-of"] })),
      }));
      return { ...reading, tables };
    },
  };
});

it("ENG-12@engine FR 13: an unknown code of the engine is not taken for a file it failed on", async () => {
  const bytes = new TextEncoder().encode("Date,Description,Amount\n2026-04-03,SAMPLE A,-5.00\n");
  const measured = async () => {
    const reading = await nextEngine().read(bytes, {
      accountKind: null,
      previousStatement: null,
      memory: null,
      uploadDate: UPLOADED,
    });
    // As the measure does: they are made when asked for.
    return [reading.outcome, reading.offered];
  };
  await expect(measured()).rejects.toThrow(/unheard-of/);
});
