import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseLogFindings } from "./log-alert.ts";
import { MAX_FIELD, logScanner, scanLogLines } from "./log-scan.ts";

// Security review of PR #2127 (CICD-07@cloud FR 7, ARC-09@cloud FR 4). Synthetic values only.
const line = (o: Record<string, unknown>) => JSON.stringify(o);
const CLI = fileURLToPath(new URL("../log-scan.ts", import.meta.url));
const runCli = (input: string) => spawnSync(process.execPath, [CLI], { input, encoding: "utf8" });

describe("sec #2127: log scan", () => {
  it("ARC-09@cloud FR 4: a plain-name key that itself trips a detector is printed as _key_, so a card number cannot ride in the field name", () => {
    const digits = ["4111", "1111", "1111", "1111"].join("");
    const out = JSON.stringify(scanLogLines([line({ [`k${digits}`]: "a@b.example" })]));
    expect(out).not.toContain(digits);
    expect(out).toContain("_key_");
  });

  it("CICD-07@cloud FR 7: the version core is stripped only for a closed allow-listed key; elsewhere 1.2.3 is a decimal", () => {
    expect(scanLogLines([line({ note: "1.2.3" })]).map((f) => f.detector)).toContain("decimal");
  });

  it("CICD-07@cloud FR 7: a finding in a field path longer than the letter takes is cut and marked, never dropped", () => {
    const k = "a".repeat(40);
    const deep = { [k]: { [k]: { [k]: { [k]: "a@b.example" } } } };
    const [f] = scanLogLines([line(deep)]);
    expect(f?.detector).toBe("email");
    expect(f!.field.length).toBeLessThanOrEqual(MAX_FIELD);
    expect(f!.field.endsWith("._long_")).toBe(true);
    expect(() => parseLogFindings([`logpii=${f!.field}:${f!.detector}`])).not.toThrow();
  });

  it("CICD-07@cloud FR 7: lines that are not JSON objects are counted, never judged silently", () => {
    const s = logScanner();
    for (const l of ["plain a@b.example", "[1]", line({ ok: "x" })]) s.add(l);
    expect(s.skipped).toBe(2);
  });

  it("CICD-07@cloud FR 7: the CLI confirms a whole stdin only when the #end line came last; an empty stdin is not a clean week", () => {
    const whole = runCli(`${line({ a: "a@b.example" })}\nplain\n#end\n`);
    expect(whole.status).toBe(0);
    expect(whole.stdout).toBe("a:email\n#complete skipped=1\n");
    expect(runCli("").stdout).toBe("");
    expect(runCli(`${line({ a: "x" })}\n`).stdout).not.toContain("#complete");
    expect(runCli(`#end\n${line({ a: "x" })}\n`).stdout).not.toContain("#complete");
  });

  it("ARC-09@cloud FR 4: the letter refuses more than 20 findings", () => {
    const args = Array.from({ length: 21 }, (_, i) => `logpii=f${i}:email`);
    expect(() => parseLogFindings(args)).toThrow();
    expect(parseLogFindings(args.slice(0, 20))).toHaveLength(20);
  });
});
