import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * ACC-07@accounts: the wiring of «Очистити всі дані» in `scripts/local-dev.ts` itself. The script runs on import (it takes
 * the cluster lock and starts processes), so it is read as text: every role process gets the erasure environment, the
 * log folder exists before the first role starts, and a new database starts with an empty log.
 */
const script = readFileSync(new URL("../local-dev.ts", import.meta.url), "utf8");

describe("ACC-07@accounts: scripts/local-dev.ts wires the erasure roles", () => {
  it("every role's environment is built with roleErasure for that role (the worker alone gets the admin login)", () => {
    const loop = script.slice(script.indexOf("for (const role of ROLES)"));
    expect(loop).toMatch(/roleEnv\(\{[\s\S]*?\.\.\.roleErasure\(role, settings, devUrl\),[\s\S]*?\}\)/);
  });

  it("the erasure log folder is made (mode 0700) before any role starts, and removed with a new database only", () => {
    const made = script.indexOf("mkdirSync(erasureLogDir, { recursive: true, mode: 0o700 })");
    const firstRole = script.indexOf("for (const role of ROLES)");
    expect(made).toBeGreaterThan(-1);
    expect(made).toBeLessThan(firstRole);
    expect(script).toMatch(/if \(created\) rmSync\(erasureLogDir, \{ recursive: true, force: true \}\);/);
    expect(script.indexOf("rmSync(erasureLogDir")).toBeLessThan(made);
  });

  it("the folder comes from the same roleErasure as the roles' (one place), and the admin URL is the dev URL", () => {
    expect(script).toContain('roleErasure("api", settings, devUrl).erasureLogDir');
    expect(script).not.toMatch(/WS_ERASURE_(ADMIN_URL|LOG_DIR)/);
  });
});
