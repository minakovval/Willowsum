import type { ModuleRules } from "./rules.ts";
import { schemaName } from "./rules.ts";

/**
 * apps/api/module-groups.json (ADR-0017, owner answer Q-063 «а»): one database role per group of close modules; the most
 * sensitive modules (`solo`) keep their own role. Inside a group the database no longer separates the modules, so the
 * boundary is kept by code: `groupProblems` (the file against module-rules.json) and `foreignSchemaProblems` (no SQL of
 * a module names a table of another module), both run by `pnpm check:modules`.
 */
export interface ModuleGroups {
  readonly status: "proposed" | "applied";
  /** Connections one module pool may hold (the default of `ModuleDatabase`). */
  readonly poolSize: number;
  readonly solo: readonly string[];
  readonly groups: Readonly<Record<string, readonly string[]>>;
}

/** Roles (one per group or solo module) → the modules that use it. */
export function roleOfModules(groups: ModuleGroups): Map<string, string[]> {
  const roles = new Map<string, string[]>();
  for (const m of groups.solo) roles.set(schemaName(m), [m]);
  for (const [name, modules] of Object.entries(groups.groups)) roles.set(`group_${name}`, [...modules]);
  return roles;
}

/** Problems of the grouping file: every module in exactly one place, no unknown module, no group of one. */
export function groupProblems(groups: ModuleGroups, rules: ModuleRules): string[] {
  const problems: string[] = [];
  const placed = new Map<string, number>();
  const all = [...groups.solo, ...Object.values(groups.groups).flat()];
  for (const m of all) placed.set(m, (placed.get(m) ?? 0) + 1);
  for (const [m, n] of placed) {
    if (!(m in rules.modules)) problems.push(`module-groups.json: «${m}» is not a declared module`);
    if (n > 1) problems.push(`module-groups.json: «${m}» is placed ${n} times`);
  }
  for (const m of Object.keys(rules.modules)) {
    if (!placed.has(m))
      problems.push(`module-groups.json: module «${m}» has no group (add it, or to «solo»)`);
  }
  for (const [name, modules] of Object.entries(groups.groups)) {
    if (modules.length < 2) problems.push(`module-groups.json: group «${name}» has one module; use «solo»`);
  }
  return problems;
}

/** Connections the module pools of one process may hold together before the budget caps them. */
export function poolConnections(groups: ModuleGroups): { perModule: number; perRole: number } {
  const modules = new Set([...groups.solo, ...Object.values(groups.groups).flat()]).size;
  return { perModule: modules * groups.poolSize, perRole: roleOfModules(groups).size * groups.poolSize };
}

const SQL_TABLE = /\b(?:from|join|into|update|table|truncate)\s+"?([a-z][a-z0-9_]*)"?\s*\.\s*"?[a-z_]/gi;

/**
 * Module code that names a table of another module's schema (`FROM ledger.entries` in the accounts module). A role
 * shared by a group would let it through; the rule holds for every module, so a later grouping needs no new check.
 * @param files path relative to `src/modules` → file text (non-test sources and .sql)
 */
export function foreignSchemaProblems(
  files: ReadonlyMap<string, string>,
  modules: readonly string[],
): string[] {
  const schemas = new Map(modules.map((m) => [schemaName(m), m]));
  const problems: string[] = [];
  for (const [file, text] of files) {
    const owner = file.split("/")[0]!;
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*(\/\/|--).*$/gm, "");
    for (const match of code.matchAll(SQL_TABLE)) {
      const schema = match[1]!.toLowerCase();
      if (schemas.has(schema) && schemas.get(schema) !== owner)
        problems.push(`src/modules/${file}: SQL names a table of module «${schemas.get(schema)}»`);
    }
  }
  return problems;
}
