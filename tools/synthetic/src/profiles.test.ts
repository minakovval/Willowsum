import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generate, loadModuleGenerators, PROFILES } from "./index.ts";

const modules = fileURLToPath(new URL("../../../apps/api/src/modules", import.meta.url));

describe("ARC-03@accounts FR 6: the full profile", () => {
  it("ARC-03@accounts FR 6: the modules' generators give 10 000 assets and 100 000 transactions per space", async () => {
    const tables = await loadModuleGenerators(modules);
    const counts = new Map<string, number>();
    let assets = 0;
    for (const { table, household, row } of generate({
      seed: "s",
      households: 2,
      tables,
      counts: PROFILES["full"]!,
    })) {
      const key = `${table}/${household.index}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (table === "ledger.accounts" && row["type"] === "asset") assets++;
    }
    for (const space of [1, 2]) {
      expect(counts.get(`accounts.accounts/${space}`)).toBe(10_000);
      expect(counts.get(`transactions.transactions/${space}`)).toBe(100_000);
      expect(counts.get(`ledger.entries/${space}`)).toBe(100_000);
      expect(counts.get(`ledger.postings/${space}`)).toBe(100_000);
    }
    expect(assets).toBe(20_000);
  }, 60_000);
});
