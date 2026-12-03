import { describe, expect, it } from "vitest";
import { PARSE_CEILINGS } from "../../domain/index.ts";
import { csv } from "../../synthetic-files.ts";
import { isolatedInspector } from "./run.ts";

/**
 * The inspection of an upload (ARC-06@PoC FR 4, IMP-01@PoC FR 13): at most `concurrent` isolated inspection workers of
 * one inspector at a time — the same bound file-parsers keeps for its parse workers; the others wait in order.
 */
const slow = new URL("../../../../../test/fixtures/file-storage/slow-worker.ts", import.meta.url);

/** Each slow worker answers after 300 ms: `n` rounds of them take at least `n` × 300 ms (with a little slack). */
const atLeastRounds = (n: number) => n * 300 - 20;

describe("ARC-06@PoC FR 4: the inspection workers at a time are limited", () => {
  it("ARC-06@PoC FR 4: the default is two inspections at a time; a third waits for a free turn", async () => {
    expect(PARSE_CEILINGS.concurrent).toBe(2);
    const inspector = isolatedInspector({ workerUrl: slow });
    const started = performance.now();
    await Promise.all([inspector.inspect(csv()), inspector.inspect(csv()), inspector.inspect(csv())]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(atLeastRounds(2));
  });

  it("IMP-01@PoC FR 13: with one turn, inspections run one after the other and each still gets its answer", async () => {
    const one = isolatedInspector({ workerUrl: slow, concurrent: 1 });
    const started = performance.now();
    const answers = await Promise.all([one.inspect(csv()), one.inspect(csv()), one.inspect(csv())]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(atLeastRounds(3));
    expect(answers).toHaveLength(3);
  });

  it("IMP-01@PoC FR 13: a failed inspection frees its turn for the next one", async () => {
    const one = isolatedInspector({ concurrent: 1 });
    const refused = one.inspect(Buffer.from("%PDF-1.4\n")).catch((e: { code?: string }) => e.code);
    const accepted = one.inspect(csv());
    expect(await refused).toBe("UNSUPPORTED_FORMAT");
    await expect(accepted).resolves.toMatchObject({ format: "csv" });
  });

  it("ARC-06@PoC FR 4: the number of turns is a positive integer", () => {
    expect(() => isolatedInspector({ concurrent: 0 })).toThrow();
    expect(() => isolatedInspector({ concurrent: 1.5 })).toThrow();
  });
});
