// The worker that runs the new engine has the same memory limit and timer as the old reading (ENG-01 FR 7).
import { describe, expect, it } from "vitest";

import { isolatedStatementParser } from "./run.ts";

const fixture = (name: string) =>
  new URL(`../../../../../test/fixtures/file-storage/${name}`, import.meta.url);

const file = () => Promise.resolve(new TextEncoder().encode("Date;Amount\n01.03.2026;-1.00\n"));
const INPUT = { uploadedOn: "2026-07-01", account: null };

describe("ENG-01@engine FR 7: the engine's worker is bounded", () => {
  it("ENG-01@engine FR 7: over the memory limit the reading is refused with PARSE_MEMORY", async () => {
    const reader = isolatedStatementParser({ memoryMb: 64, workerUrl: fixture("hog-worker.ts") });
    await expect(reader.readEngine(file, INPUT)).rejects.toMatchObject({ code: "PARSE_MEMORY" });
    await expect(reader.readBoth(file, {}, INPUT)).rejects.toMatchObject({ code: "PARSE_MEMORY" });
  }, 60_000);

  it("ENG-01@engine AC 7: over the time limit the reading is refused with PARSE_TIMEOUT", async () => {
    const reader = isolatedStatementParser({ timeoutMs: 500, workerUrl: fixture("spin-worker.ts") });
    await expect(reader.readEngine(file, INPUT)).rejects.toMatchObject({ code: "PARSE_TIMEOUT" });
    await expect(reader.readBoth(file, {}, INPUT)).rejects.toMatchObject({ code: "PARSE_TIMEOUT" });
  }, 30_000);
});
