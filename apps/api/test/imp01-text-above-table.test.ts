import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";

/**
 * IMP-01@PoC FR 3 (#2299): a file with a text line above its table is now accepted by file-storage, so both readings
 * must give the same operations as for the file without that line. Invented data.
 */
const ROWS = [
  ["Date", "Amount", "Description"],
  ["01.10.2026", "-4.50", "Coffee Example"],
  ["13.10.2026", "1000.00", "Salary Example"],
  ["23.10.2026", "-300.00", "Rent Example"],
];
const file = (d: string, above: readonly string[] = []) =>
  new TextEncoder().encode([...above, ...ROWS.map((r) => r.join(d))].join("\n") + "\n");

describe("IMP-01@PoC FR 3: a text line above the table changes no operation", () => {
  const parser = isolatedStatementParser();

  it.each([
    ["semicolon", ";"],
    ["comma", ","],
    ["tab", "\t"],
  ])(
    "IMP-01@poc FR 3: statement and history readings, %s",
    async (_name, d) => {
      const statement = async (bytes: Uint8Array) =>
        (await parser.parse(bytes)).events.events.map((e) => ({
          date: e.date,
          amounts: e.legs.map((l) => l.amount),
          description: e.description,
        }));
      const history = async (bytes: Uint8Array) =>
        (await parser.parseHistory(bytes)).rows.map((r) => ({
          date: r.date,
          amount: r.amount,
          description: r.description,
        }));
      for (const read of [statement, history]) {
        const plain = await read(file(d));
        expect(plain).toHaveLength(3);
        expect(plain[0]!.date).toBe("2026-10-01");
        expect(plain[0]!.description).toContain("Coffee Example");
        expect(await read(file(d, ["Example Bank statement"]))).toEqual(plain);
      }
    },
    60_000,
  );
});
