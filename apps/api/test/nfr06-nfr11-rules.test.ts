import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Decimal, Money } from "@willowsum/domain-kernel";
import { ESLint } from "eslint";
import { describe, expect, it, vi } from "vitest";
import { STATIC_ANALYSIS_TIMEOUT_MS } from "../../../tools/test-guards/budgets.mjs";
import { migrationCompatProblems } from "../scripts/lib/migration-compat.ts";
import { createFlagAdmin } from "../src/modules/feature-flags/application/admin.ts";
import { memoryFlagStore } from "../src/modules/feature-flags/application/memory-store.test-helper.ts";
import { createFlagRuntime } from "../src/modules/feature-flags/application/runtime.ts";
import { FLAG_KEY_PATTERN, FLAG_KEYS, FLAGS } from "../src/modules/feature-flags/domain/index.ts";
import {
  createFxRateReader,
  type FxRateStore,
  type RatesOfDate,
} from "../src/modules/fx-rates/application/index.ts";
import { RateUnavailableError } from "../src/modules/fx-rates/domain/index.ts";
import { createEntitlements, FEATURE_KEYS } from "../src/modules/plan-catalog/index.ts";
import { readMigrations } from "../src/platform/db/migrate.ts";
import { TECHNICAL_LIMITS } from "../src/platform/http/limits.ts";
import { PROBLEM_CODES } from "../src/platform/http/problem.ts";
import { topologicalOrder, type ModuleRules } from "../src/platform/modules/rules.ts";

/**
 * Wave 2 row 151: the PoC items of NFR-06 (versioned migrations, no hard-coded plans or limits, the nearest earlier
 * rate) and NFR-11 (flags and the plan stub) that need no database. Static analysis shares the budget of the
 * other lint-driven tests (tools/test-guards/budgets.mjs).
 */
vi.setConfig({ testTimeout: STATIC_ANALYSIS_TIMEOUT_MS });

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const API = join(ROOT, "apps/api");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const household = "3b9d7f0e-2c4a-4e8b-9a1d-6f5e4c3b2a01";
const actor = { kind: "system" as const };

const migrations = () => {
  const rules = JSON.parse(readFileSync(join(API, "module-rules.json"), "utf8")) as ModuleRules;
  return readMigrations({ modules: topologicalOrder(rules), modulesDir: join(API, "src/modules") });
};

describe("NFR-06@PoC FR 7: migrations are versioned, backward compatible and tested on a synthetic copy", () => {
  it("NFR-06@PoC FR 7: every migration is NNNN_slug.sql, numbered from 0001 without gaps in its module, and has a checksum", () => {
    const all = migrations();
    expect(all.length).toBeGreaterThan(50);
    // readMigrations itself throws on a bad name or a gap; the checksums pin each released file.
    for (const m of all) {
      expect(m.name, m.module).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
      expect(m.checksum).toMatch(/^[0-9a-f]{64}$/);
    }
    const byModule = new Map<string, number[]>();
    for (const m of all)
      byModule.set(m.module, [...(byModule.get(m.module) ?? []), Number(m.name.slice(0, 4))]);
    for (const [module, numbers] of byModule) expect(numbers, module).toEqual(numbers.map((_, i) => i + 1));
  });

  it("NFR-06@PoC FR 7: the migrations as written are compatible with the previous code (expand, then contract)", () => {
    expect(migrationCompatProblems(migrations())).toEqual([]);
  });

  it("NFR-06@PoC FR 7: a destructive step without a contract mark is refused, so a released schema cannot break the old code", () => {
    const files = [
      {
        module: "demo",
        name: "0001_init.sql",
        sql: "CREATE TABLE t (household_id uuid, a text);",
        checksum: "x",
      },
      { module: "demo", name: "0002_drop.sql", sql: "ALTER TABLE t DROP COLUMN a;", checksum: "y" },
    ];
    expect(migrationCompatProblems(files).length).toBeGreaterThan(0);
  });

  it("NFR-06@PoC FR 7: CI applies the PR's migrations under the previous code and tests them on the synthetic family, never on real data", () => {
    const checks = read(".github/workflows/pr-checks.yml");
    expect(checks).toMatch(/Old code \+ new schema/);
    expect(checks).toMatch(/pnpm --filter @willowsum\/api check:migrations/);
    expect(existsSync(join(ROOT, "tools/synthetic/family.ts"))).toBe(true);
    expect(read("tools/synthetic/package.json")).toMatch(/synthetic household generator/i);
  });
});

describe("NFR-06@PoC FR 8: no hard-coded plan names or limits in code; limits block only creating, and come from the plan's configuration", () => {
  const eslint = new ESLint({ cwd: ROOT });
  const messages = async (code: string, file: string) => {
    const [result] = await eslint.lintText(code, { filePath: join(ROOT, file) });
    return (result?.messages ?? []).filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
  };

  it("NFR-06@PoC FR 8: a plan name in the API's or the web's code is a lint error", async () => {
    const code = `export const p = "family"; export const q = \`free\`; export const r = "Trial";`;
    for (const file of ["apps/api/src/modules/accounts/probe.ts", "apps/web/src/accounts/probe.ts"])
      expect((await messages(code, file)).filter((m) => m.includes("No plan names in code"))).toHaveLength(3);
  });

  it("NFR-06@PoC FR 8: the plan stub answers by feature key only: every key of the catalogue is on, and a key outside it is an error", async () => {
    const entitlements = createEntitlements("all-enabled");
    for (const key of FEATURE_KEYS) expect(await entitlements.isEnabled(household, key), key).toBe(true);
    await expect(entitlements.isEnabled(household, "family")).rejects.toThrow(/Unknown feature key/);
    // The interface takes a space and a feature key — no plan name or limit parameter.
    expect(createEntitlements.length).toBe(1);
  });

  it("NFR-06@PoC FR 8: a plan's limit is a 402 PLAN_LIMIT_REACHED of the plan catalogue; the technical limits are another code and never the plan's", () => {
    expect(PROBLEM_CODES).toContain("PLAN_LIMIT_REACHED");
    expect(PROBLEM_CODES).toContain("LIMIT_REACHED");
    const text = readFileSync(join(API, "src/platform/http/limits.ts"), "utf8");
    expect(text).toMatch(/402 PLAN_LIMIT_REACHED, plan-catalog\)/);
    expect(Object.keys(TECHNICAL_LIMITS).filter((k) => /plan|free|family|trial/i.test(k))).toEqual([]);
  });

  it("NFR-06@PoC FR 8: the limit blocks only the new thing — the plan stub and the flags never delete or hide existing data", async () => {
    const entitlements = createEntitlements("all-enabled");
    expect(Object.keys(entitlements)).toEqual(["isEnabled"]);
    const runtime = createFlagRuntime(memoryFlagStore(), { now: () => 1_000_000 });
    expect(Object.keys(runtime).filter((k) => /delete|remove|purge|hide/i.test(k))).toEqual([]);
  });
});

describe("NFR-06@PoC EC1: no rate for the date — the nearest earlier rate is used and the display says its date", () => {
  /** An in-memory history: UAH per unit, by date (all NBU). */
  function history(days: Record<string, Record<string, string>>): FxRateStore {
    const dates = Object.keys(days).sort();
    const of = (date: string): RatesOfDate | null => {
      const day = dates.filter((d) => d <= date).at(-1);
      return day === undefined
        ? null
        : {
            date: day,
            source: "NBU",
            rates: new Map(Object.entries(days[day]!).map(([c, v]) => [c, new Decimal(v)])),
          };
    };
    return {
      saveUpdate: async () => {},
      lastSuccessAt: async () => Date.UTC(2026, 10, 20, 12),
      ratesOnOrBefore: async (currencies, date) => {
        const day = of(date);
        return day && currencies.every((c) => day.rates.has(c)) ? day : null;
      },
      ratesOnOrBeforeEach: async (requests) => requests.map((r) => of(r.date)),
      claimStaleAlert: async () => true,
      releaseStaleAlert: async () => {},
    };
  }
  const reader = (store: FxRateStore) => createFxRateReader({ store, now: () => Date.UTC(2026, 10, 20, 13) });

  it("NFR-06@PoC EC1: 100 EUR on Thursday 12 Nov, with rates of 5 Nov and 20 Nov, converts at the rate of 5 Nov — approximate, never the later one", async () => {
    const fx = reader(history({ "2026-11-05": { EUR: "45.00" }, "2026-11-20": { EUR: "50.00" } }));
    const { conversion } = await fx.convert(Money.of("100", "EUR"), "UAH", "2026-11-12");
    expect(conversion.rateDate).toBe("2026-11-05");
    expect(conversion.requestedDate).toBe("2026-11-12");
    expect(conversion.source).toBe("NBU");
    expect(conversion.approximate).toBe(true);
    expect(conversion.rate.toFixed()).toBe("45");
    expect(conversion.to.toDecimalString()).toBe("4500");
    expect(conversion.from.toDecimalString()).toBe("100");
  });

  it("NFR-06@PoC EC1: a date that has its rate uses it and is not marked approximate", async () => {
    const fx = reader(history({ "2026-11-05": { EUR: "45.00" }, "2026-11-12": { EUR: "46.00" } }));
    const { conversion } = await fx.convert(Money.of("100", "EUR"), "UAH", "2026-11-12");
    expect([conversion.rateDate, conversion.approximate, conversion.to.toDecimalString()]).toEqual([
      "2026-11-12",
      false,
      "4600",
    ]);
  });

  it("NFR-06@PoC EC1: with no earlier rate at all there is no rate — an error, never zero and never a later date's rate", async () => {
    const fx = reader(history({ "2026-11-20": { EUR: "50.00" } }));
    await expect(fx.rate("EUR", "UAH", "2026-11-12")).rejects.toBeInstanceOf(RateUnavailableError);
    expect(await fx.rates([{ from: "EUR", to: "UAH", date: "2026-11-12" }])).toEqual([null]);
  });

  it("NFR-06@PoC EC1: many dated rates at once each take their own nearest earlier day", async () => {
    const fx = reader(history({ "2026-11-02": { EUR: "40.00" }, "2026-11-09": { EUR: "42.00" } }));
    const rates = await fx.rates([
      { from: "EUR", to: "UAH", date: "2026-11-04" },
      { from: "EUR", to: "UAH", date: "2026-11-16" },
    ]);
    expect(rates.map((r) => [r?.date, r?.rate.toFixed()])).toEqual([
      ["2026-11-02", "40"],
      ["2026-11-09", "42"],
    ]);
  });
});

describe("NFR-11@PoC FR 8: a function is available when its flag is on; the plan check is the all-enabled stub; a function key is immutable and never deleted", () => {
  const store = () => memoryFlagStore();

  it("NFR-11@PoC FR 8: a function is available only while its flag is on, for any plan (the plan stub says yes to every key)", async () => {
    const key = "accounts.manual";
    const s = store();
    const runtime = createFlagRuntime(s, { now: () => 1_000_000 });
    const admin = createFlagAdmin({
      store: s,
      audit: { record: async () => ({}) as never, recordPlatform: async () => ({}) as never },
      modules: [],
    });
    expect(await runtime.isEnabled(household, key)).toBe(false);
    await admin.setRollout(actor, key, { stage: "all" });
    await runtime.refresh();
    expect(await runtime.isEnabled(household, key)).toBe(true);
    expect(await createEntitlements("all-enabled").isEnabled(household, key)).toBe(true);
    await admin.setRollout(actor, key, { stage: "off" });
    await runtime.refresh();
    expect(await runtime.isEnabled(household, key)).toBe(false);
  });

  it("NFR-11@PoC FR 8: the key of a function is the key of the plan catalogue, and it has one shape for ever", () => {
    for (const key of FLAG_KEYS) {
      expect(key, key).toMatch(FLAG_KEY_PATTERN);
      expect(FEATURE_KEYS as readonly string[], `${key} is a feature key of the plan catalogue`).toContain(
        key,
      );
    }
    expect(new Set(FLAG_KEYS).size).toBe(FLAG_KEYS.length);
    for (const key of FLAG_KEYS) {
      const requires = (FLAGS[key] as { requires?: string }).requires;
      if (requires) expect(FLAG_KEYS as readonly string[], `${key} requires ${requires}`).toContain(requires);
    }
  });

  it("NFR-11@PoC FR 8: the flag administration can switch a function but has no way to rename or delete one", () => {
    const admin = createFlagAdmin({
      store: store(),
      audit: { record: async () => ({}) as never, recordPlatform: async () => ({}) as never },
      modules: [],
    });
    expect(Object.keys(admin).sort()).toEqual([
      "overdue",
      "setKillSwitch",
      "setRollout",
      "setTestHousehold",
      "state",
    ]);
    expect(Object.keys(admin).filter((k) => /delete|remove|rename|drop|purge/i.test(k))).toEqual([]);
  });

  it("NFR-11@PoC FR 8: an unknown key is a programming error, not a silent «off» that would hide a deleted function", async () => {
    const runtime = createFlagRuntime(store(), { now: () => 1_000_000 });
    await expect(runtime.isEnabled(household, "no.such-function")).rejects.toThrow(/Unknown flag/);
    await expect(createEntitlements("all-enabled").isEnabled(household, "no.such-function")).rejects.toThrow(
      /Unknown feature key/,
    );
  });
});
