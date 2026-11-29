import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * IMP-01@PoC item 18, «Ліміти плану»: the import has no product limits and quotas — only the feature switch `data.import`.
 * A statement's original is not counted in `documents.storage`; the import never answers with a plan's limit error
 * (402 `PLAN_LIMIT_REACHED`) or the plans' comparison. The parts of item 18 that live in other modules — the space's full
 * export and the clean-up of the demo space — are tested where those modules are (not yet built).
 */
const MODULES = join(import.meta.dirname, "..", "..");
const sources = (module: string): { file: string; text: string }[] => {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.ts$/.test(entry.name) && !/\.test\.ts$|synthetic/.test(entry.name))
        out.push({ file: path, text: readFileSync(path, "utf8") });
    }
  };
  walk(join(MODULES, module));
  return out;
};

describe("IMP-01@PoC (source guard for plan-limit and quota text only): import without product limits and quotas", () => {
  it("IMP-01@PoC (source guard for plan-limit and quota text only): the import has one feature key, a switch; the modules that store and read statements ask no plan limit, count no quota and name no plan", () => {
    const routes = sources("import-sessions").filter((s) => s.file.includes("/adapters/http/"));
    for (const { file, text } of routes)
      expect(text.match(/feature: "([^"]+)"/g) ?? [], file).toSatisfy((f: string[]) =>
        f.every((x) => x === 'feature: "data.import"'),
      );
    for (const module of ["import-sessions", "file-storage", "file-parsers"]) {
      for (const { file, text } of sources(module)) {
        const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
        expect(code, file).not.toMatch(
          /PLAN_LIMIT_REACHED|documents\.storage|entitlements\.limit|plan-catalog/,
        );
      }
    }
  });

  it("IMP-01@PoC (source guard for plan-limit and quota text only): a statement's original is stored as its own kind, apart from the documents the quota counts", () => {
    const storage = sources("file-storage")
      .map((s) => s.text)
      .join("\n");
    expect(storage).toMatch(/"statement"/);
    // The only space-wide bound of the storage is the technical one (NFR-15), never a plan's.
    expect(storage).toMatch(/SPACE_STORAGE_LIMIT/);
    expect(storage).not.toMatch(/quota/i);
  });
});
