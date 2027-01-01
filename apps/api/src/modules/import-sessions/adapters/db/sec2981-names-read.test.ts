import { expect, it } from "vitest";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { formatUsesTx } from "./format-uses.ts";

it("ENG-05@engine AC 15 (sec2981): an affected import names a file kept in full before by its last 4 digits", async () => {
  const row = { file_name: "vypyska 26001234567890.csv", counts: {} };
  const q = { householdId: "h", query: async () => ({ rows: [row] }) } as unknown as HouseholdQueryRunner;
  const uses = await formatUsesTx(q).affectedUses({ formatId: "f", fields: [], version: 2 } as never, 10);
  expect(uses.map((u) => u.fileName)).toEqual(["vypyska …7890.csv"]);
});
