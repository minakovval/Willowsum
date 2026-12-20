// CICD-05@cloud FR 4 (C5f, security review of #2117): scripts/smoke.ts refuses a release commit that is not exactly
// 7 lower-case hex characters before any request (exit 2 = not configured). An empty commit would make the version
// step pass for any slot (`startsWith("")`). Synthetic values only; every case exits before the network.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.resolve(import.meta.dirname, "../../scripts/smoke.ts");
const ENV = {
  PATH: process.env["PATH"] ?? "",
  WS_SMOKE_EMAIL: "smoke@example.test",
  WS_SMOKE_PASSWORD: "synthetic",
};
const smoke = (...args: string[]) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { env: ENV, encoding: "utf8", timeout: 20_000 });

describe("CICD-05@cloud FR 4 (C5f): the smoke script's release commit argument", () => {
  it.each([
    ["missing", []],
    ["empty", [""]],
    ["6 characters", ["abcdef"]],
    ["8 characters", ["abcdef01"]],
    ["upper case", ["ABCDEF0"]],
    ["not hex", ["abcdefg"]],
    ["shell text", ["abc$(x)"]],
  ])("a %s commit is refused with exit 2 before any request", (_name, extra) => {
    const r = smoke("http://api-a:8080", ...extra);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage: smoke.ts");
  });
});
