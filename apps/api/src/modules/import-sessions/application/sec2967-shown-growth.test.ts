// The offers of account memory are told in the API process at every look at the reading: the work grows with the tables
// of the file and not with their square (ARC-06@PoC FR 4, IMP-19@PoC). Counted, never timed. Synthetic data only.
import { describe, expect, it } from "vitest";

import type { EngineOpenField } from "../../file-parsers/index.ts";
import type { RememberedTable } from "./account-memory.ts";
import { shownRemembered } from "./engine-reading.ts";

function run(tables: number) {
  let reads = 0;
  const ids = Array.from({ length: tables }, (_, i) => 1 + i * 4);
  const fields = ids.map((table) => ({
    field: "date-order",
    table,
    block: null,
    blocks: true,
    variants: [{ answers: { tables: { [String(table)]: { dateOrder: "dmy" } } } }],
    example: null,
    unshown: 0,
  })) as unknown as EngineOpenField[];
  const open = new Proxy(fields, {
    get(target, key, self) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, self) as unknown;
    },
  });
  const remembered = ids.map((table) => ({
    table,
    format: { id: "format-1", version: 1 },
    number: 1,
    similarity: 1,
    changedColumns: [],
    fields: [{ field: "date-order", answers: {}, mark: "differs-this-time" }],
  })) as unknown as RememberedTable[];
  return { shown: shownRemembered(open, remembered).length, reads: () => reads };
}

describe("ENG-09: the offers of a file of many tables", () => {
  it("ARC-06@poc FR 4: telling them reads the open fields once, not once per table", () => {
    const [few, many] = [run(100), run(400)];
    expect([few.shown, many.shown]).toEqual([100, 400]);
    expect(many.reads()).toBeLessThan(5 * few.reads());
  });
});
