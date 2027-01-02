import { expect, it } from "vitest";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { createImportBatchDirectory } from "./index.ts";

it("ENG-05@engine AC 15 (sec2981): a pair's side names a file kept in full before by its last 4 digits", async () => {
  const q = { query: async () => ({ rows: [{ id: "f", file_name: "vypyska 26001234567890.csv" }] }) };
  const db = {
    inHousehold: (_: string, run: (runner: typeof q) => unknown) => run(q),
  } as unknown as ModuleDatabase;
  expect((await createImportBatchDirectory(db).fileNames("h", ["f"])).get("f")).toBe("vypyska …7890.csv");
});
