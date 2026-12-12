import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "./run.ts";

/**
 * Security review of #1612 (owner, 2026-12-12, answer 3б: one parse worker per process, 2 GiB each): a parser made
 * with no `concurrent` — as main.ts and wiring.ts make theirs — runs one parse worker at a time, whatever it reads.
 */
const slow = new URL("../../../../../test/fixtures/file-storage/slow-worker.ts", import.meta.url);
const file = new TextEncoder().encode("Дата;Сума\n01.03.2026;1,00\n");

describe("Security review of #1612: one parse worker per process", () => {
  it("IMP-19@main-flows FR 2: the default parser runs two parses and a history read one after the other", async () => {
    const parser = isolatedStatementParser({ workerUrl: slow });
    const started = performance.now();
    await Promise.allSettled([parser.parse(file), parser.parseHistory(file), parser.parse(file)]);
    // Each slow worker answers after 300 ms: one at a time takes at least three of them.
    expect(performance.now() - started).toBeGreaterThanOrEqual(3 * 300 - 20);
  });
});
