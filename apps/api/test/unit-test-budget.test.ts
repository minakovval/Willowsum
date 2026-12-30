import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every unit vitest config of the repository sets the hang guard of tools/test-guards/budgets.mjs. Without it a
 * test runs under Vitest's 5 s (hook 10 s) default and fails at random on a busy CI runner (the basis is in
 * budgets.mjs). The integration and S3 configs have their own limits and names (vitest.<kind>.config.ts).
 */
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const LIMITS = ["testTimeout: UNIT_TEST_TIMEOUT_MS", "hookTimeout: UNIT_HOOK_TIMEOUT_MS"];

function unitConfigs(): string[] {
  const packages = ["apps", "packages", "tools"].flatMap((group) =>
    readdirSync(path.join(repoRoot, group)).map((name) => path.join(group, name)),
  );
  return packages
    .map((dir) => path.join(dir, "vitest.config.ts"))
    .filter((file) => existsSync(path.join(repoRoot, file)));
}

describe("unit vitest configs have the hang guard of budgets.mjs", () => {
  it("every unit config sets testTimeout and hookTimeout", () => {
    const configs = unitConfigs();
    // Fails closed: the scan must see the known ones.
    expect(configs).toEqual(
      expect.arrayContaining([
        "apps/api/vitest.config.ts",
        "apps/web/vitest.config.ts",
        "packages/domain-kernel/vitest.config.ts",
        "tools/synthetic/vitest.config.ts",
      ]),
    );
    const missing = configs.filter((file) => {
      const text = readFileSync(path.join(repoRoot, file), "utf8");
      return !LIMITS.every((limit) => text.includes(limit));
    });
    expect(missing).toEqual([]);
  });
});
