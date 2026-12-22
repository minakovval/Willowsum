import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FULL_PROFILE,
  generate,
  loadModuleGenerators,
  PERF_ACCOUNTS,
  PERF_CURRENCIES,
  PROFILES,
  spreadOverCurrencies,
} from "./index.ts";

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

describe("NFR-04 the performance set over the full profile", () => {
  it("NFR-04 data set: 100 000 transactions in three currencies, each with its journal posting on the same money", async () => {
    const tables = (await loadModuleGenerators(modules)).filter((t) => t.table in FULL_PROFILE);
    const spread = spreadOverCurrencies();
    const ledgerOf = new Map<unknown, unknown>();
    const currencyOf = new Map<unknown, unknown>();
    const postings: Record<string, unknown>[] = [];
    const perCurrency = new Map<unknown, number>();
    const accounts = new Set<unknown>();
    let n = 0;
    let wrong = 0;
    for (const { table, row } of generate({ seed: "s", households: 1, tables, counts: FULL_PROFILE })) {
      const next = spread(table, row);
      if (table === "accounts.subaccounts") ledgerOf.set(next["id"], next["ledger_account_id"]);
      if (table === "ledger.accounts") currencyOf.set(next["id"], next["currency"]);
      if (table === "ledger.postings") postings.push(next);
      if (table !== "transactions.transactions") continue;
      const posting = postings[n++]!;
      const own = ledgerOf.get(next["subaccount_id"]);
      const amount = String(next["amount"]);
      const side = amount.startsWith("-") ? "credit_account_id" : "debit_account_id";
      if (
        posting[side] !== own ||
        posting["amount"] !== amount.replace("-", "") ||
        currencyOf.get(posting["debit_account_id"]) !== next["currency"] ||
        currencyOf.get(posting["credit_account_id"]) !== next["currency"]
      )
        wrong++;
      perCurrency.set(next["currency"], (perCurrency.get(next["currency"]) ?? 0) + 1);
      accounts.add(next["account_id"]);
    }
    expect(wrong).toBe(0);
    expect(n).toBe(100_000);
    expect([...perCurrency.keys()].sort()).toEqual([...PERF_CURRENCIES].sort());
    expect(Math.min(...perCurrency.values())).toBeGreaterThan(30_000);
    expect(accounts.size).toBe(PERF_ACCOUNTS);
  }, 60_000);
});
