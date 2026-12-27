// ENG-08@engine FR 5: the old reading and the new engine's in one turn of the real isolated worker. The file is invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser } from "./run.ts";

const FILE = new TextEncoder().encode(
  ["Date;Description;Amount", "13.04.2026;A;-10.00", "15.04.2026;B;-5.00", "17.04.2026;C;100.00"].join("\n"),
);
const load = () => Promise.resolve(FILE);
const INPUT = { uploadedOn: "2026-07-01", account: null };

describe("ENG-08 both readings in one turn of the parse worker", () => {
  it("ENG-08@engine FR 5: each is what it is when read alone, the engine told the old reading's country", async () => {
    const reader = isolatedStatementParser();
    const old = await reader.parse(FILE);
    const country = old.events.country?.code ?? null;
    const engine = await reader.readEngine(load, { ...INPUT, country });
    await expect(reader.readBoth(load, {}, INPUT)).resolves.toEqual({ old, engine });
  });

  it("ENG-08@engine FR 5: each of the two is bounded and a refusal is a code", async () => {
    const reader = isolatedStatementParser();
    const { old, engine } = await reader.readBoth(load, {}, INPUT);
    const sizes = [JSON.stringify(old).length, JSON.stringify(engine).length];
    // Under the larger one and not under the smaller: whichever is larger is refused alone.
    const resultChars = Math.max(...sizes) - 1;
    expect(Math.min(...sizes)).toBeLessThanOrEqual(resultChars);
    await expect(isolatedStatementParser({ resultChars }).readBoth(load, {}, INPUT)).rejects.toMatchObject({
      code: "CORRUPTED",
    });
    await expect(
      reader.readBoth(() => Promise.resolve(new Uint8Array(101 * 1024 * 1024)), {}, INPUT),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  });
});
