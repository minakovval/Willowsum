import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IMP-19@import FR 6 (PR 2304 security): the process falls back to the checker that refuses every file, and the test
 * checker needs both its own setting and a process that is not deployed. No test uploads through main.ts without a
 * checker, so the wiring is checked by its text (as sec292-wallet-usage-wiring).
 */
describe("PR 2304 security: main.ts wires the virus checker closed by default", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  it("IMP-19@import FR 6: clamd by its address, the test checker only locally and by name, otherwise none", () => {
    const at = main.indexOf("const scanner = ");
    expect(main.slice(at, main.indexOf(";", at)).replace(/\s+/g, " ")).toBe(
      "const scanner = config.files.clamdAddress ? clamdScanner({ address: config.files.clamdAddress }) " +
        ": config.files.testScanner && !config.deployed ? testVirusScanner() : missingVirusScanner()",
    );
  });
  it("IMP-19@import FR 6: the storage gets that checker", () => {
    const call = main.slice(main.indexOf("createFileStorage({"));
    expect(call.slice(0, call.indexOf("})"))).toMatch(/^\s*scanner,$/m);
  });
});
