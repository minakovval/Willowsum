import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONNECTIONS_OUTSIDE_BUDGET,
  DEFAULT_CONNECTION_BUDGET_BY_ROLE,
  POSTGRES_MAX_CONNECTIONS,
  connectionsOfStack,
} from "../db/connection-budget.ts";
import {
  foreignSchemaProblems,
  groupProblems,
  poolConnections,
  roleOfModules,
  type ModuleGroups,
} from "./groups.ts";
import type { ModuleRules } from "./rules.ts";

const read = <T>(file: string): T =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), "utf8")) as T;
const groups = read<ModuleGroups>("module-groups.json");
const rules = read<ModuleRules>("module-rules.json");

describe("ARC-10@accounts FR1: roles per group of modules (ADR-0017, Q-063 а)", () => {
  it("ARC-10@accounts FR1: every module is in exactly one group or keeps its own role", () => {
    expect(groupProblems(groups, rules)).toEqual([]);
  });

  it("ARC-10@accounts FR1: the most sensitive modules keep their own role", () => {
    for (const m of ["audit", "identity", "ledger", "data-erasure", "staff-admin"]) {
      expect(groups.solo).toContain(m);
      expect(roleOfModules(groups).get(m.replaceAll("-", "_"))).toEqual([m]);
    }
  });

  it("ARC-10@accounts FR1: a module left out, placed twice or unknown is reported; a group of one too", () => {
    const small: ModuleRules = {
      modules: { a: { layer: "platform", dependsOn: [] }, b: { layer: "platform", dependsOn: [] } },
    };
    const bad = { ...groups, solo: ["a", "a", "zzz"], groups: { g: ["a"] } } as ModuleGroups;
    const problems = groupProblems(bad, small).join("\n");
    expect(problems).toContain("«a» is placed 3 times");
    expect(problems).toContain("«zzz» is not a declared module");
    expect(problems).toContain("module «b» has no group");
    expect(problems).toContain("group «g» has one module");
  });

  it("ARC-10@accounts FR1: module code naming another module's table is reported, comments and own schema are not", () => {
    const files = new Map([
      ["accounts/adapters/db/store.ts", 'q("SELECT 1 FROM accounts.items i JOIN ledger.entries e ON true")'],
      [
        "budget/application/x.ts",
        "// FROM ledger.entries is read through the public interface\nconst a = 1;",
      ],
      ["budget/adapters/db/0001.sql", "INSERT INTO budget.lines VALUES (1);"],
    ]);
    expect(foreignSchemaProblems(files, Object.keys(rules.modules))).toEqual([
      "src/modules/accounts/adapters/db/store.ts: SQL names a table of module «ledger»",
    ]);
  });

  it("ARC-10@accounts FR1: grouping cuts the module pools of a process from one per module to one per role", () => {
    const { perModule, perRole } = poolConnections(groups);
    expect(Object.keys(rules.modules)).toHaveLength(31);
    expect(perModule).toBe(93);
    expect(perRole).toBe(27);
  });

  it("ARC-10@accounts FR1: more load is more api instances; the stack grows by one process each, not by a new design", () => {
    const one = DEFAULT_CONNECTION_BUDGET_BY_ROLE.api + CONNECTIONS_OUTSIDE_BUDGET;
    expect(connectionsOfStack(2) - connectionsOfStack(1)).toBe(one);
    expect(connectionsOfStack(5) - connectionsOfStack(4)).toBe(one);
    // The default PostgreSQL limit holds two instances; more need a larger `max_connections` (database capacity),
    // not another code path.
    expect(connectionsOfStack(2)).toBeLessThanOrEqual(POSTGRES_MAX_CONNECTIONS);
    expect(connectionsOfStack(3)).toBeGreaterThan(POSTGRES_MAX_CONNECTIONS - 4);
  });
});
