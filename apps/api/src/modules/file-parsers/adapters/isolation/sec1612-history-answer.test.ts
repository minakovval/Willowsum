import { describe, expect, it } from "vitest";
import { isolatedStatementParser, StatementParseError } from "./run.ts";

/**
 * Security review of #1612 (BUD-21@poc: a history file stays 25 MiB, 20 000 rows, 32 MiB sealed): the statement's
 * answer grew to 256 Mi characters with IMP-19, a history file's answer keeps its 16 Mi bound. Synthetic rows only.
 */
const MiB = 1024 * 1024;

function historyFile(): Uint8Array {
  const lines = ["Дата;Сума;Опис;Категорія"];
  for (let i = 0; i < 12_000; i += 1) {
    const text = `Синтетика ${String(i)} ${"x".repeat(1_500)}`;
    lines.push(`01.03.2026;-${String((i % 900) + 1)},00;${text};Їжа`);
  }
  return new TextEncoder().encode(lines.join("\r\n") + "\r\n");
}

describe("Security review of #1612: a history file's answer keeps its bound", () => {
  it("BUD-21@poc: a history file under 25 MiB whose answer passes 16 Mi characters is refused, not returned", async () => {
    const bytes = historyFile();
    expect(bytes.length).toBeLessThan(25 * MiB);
    const result = await isolatedStatementParser()
      .parseHistory(bytes)
      .then(
        (p) => JSON.stringify(p).length,
        (e: unknown) => e,
      );
    expect(result).toBeInstanceOf(StatementParseError);
  }, 120_000);
});
