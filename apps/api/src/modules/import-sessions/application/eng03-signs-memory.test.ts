// ENG-03@engine FR 5 beside ENG-09: a direction taken from the signs never takes the place of what account memory holds.
// Every file here is invented.
import { describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers } from "../../file-parsers/index.ts";
import type { FoundFormat } from "../../import-recipes/index.ts";
import { readAnew, type NewEnginePorts } from "./engine-read.ts";

const parser = isolatedStatementParser();
const bytes = new TextEncoder().encode(
  [
    "Date;Description;Amount",
    ...["-10.00", "-5.00", "100.00", "-20.00"].map((amount, i) => `2026-06-${13 + i};Item ${i};${amount}`),
  ].join("\n"),
);
const file = {
  householdId: "h",
  batchId: "b",
  fileId: "f",
  bytes,
  uploadedAt: new Date("2026-07-01T00:00:00Z"),
  accountId: "a",
  account: { currencies: ["EUR"] },
  debt: false,
  old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
};
const tx = { decisions: async () => [], previousStatement: async () => null };

const remembers = (direction: FoundFormat["recall"]["direction"]): FoundFormat => ({
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: [],
  recall: {
    amount: { ground: "person", value: "single", columns: [3] },
    ...(direction && { direction }),
  },
});
const told = (rule: string) => remembers({ ground: "person", value: { rule }, columns: [3] });

/** The sum column is answered: what is left to say is of the sign alone. */
const SUM: EngineAnswers = { tables: { "1": { roles: { amount: 2, balance: null } } } };

async function readWith(find: () => Promise<FoundFormat | null>, answers = SUM) {
  const readEngine = vi.fn<NonNullable<NewEnginePorts["readEngine"]>>((from, input, held) =>
    parser.readEngine(() => Promise.resolve(from), input, held),
  );
  const ports = { newEngine: async () => true, readEngine, accountMemory: { find }, memoryFailed: vi.fn() };
  const answer = await readAnew(tx, ports, file, async () => answers);
  if (!answer || !("made" in answer)) throw new Error("no statement");
  const reading = answer.made.engine;
  const direction = answer.remembered?.[0]?.fields.find((f) => f.field === "direction");
  return {
    direction,
    asked: reading.open.some((o) => o.field === "direction"),
    amounts: answer.made.parsed.events.events,
    readEngine,
  };
}

describe("ENG-03@engine FR 5: account memory comes before the signs", () => {
  it("ENG-03@engine FR 5: with nothing remembered the minus is an expense and the file is read once", async () => {
    const { asked, amounts, readEngine } = await readWith(async () => null);
    expect(asked).toBe(false);
    expect(amounts).toHaveLength(4);
    expect(readEngine.mock.calls.every(([, input]) => !input.askSigns)).toBe(true);
  });

  it("ENG-05@engine FR 7: remembered «reversed» is not lost: the field is asked and offers it", async () => {
    const { asked, direction } = await readWith(async () => told("reversed"));
    expect(asked).toBe(true);
    expect(direction).toMatchObject({
      mark: "as-previous",
      answers: { tables: { "1": { direction: [{ field: "table", value: "reversed" }] } } },
    });
  });

  it("ENG-09@engine FR 3: remembered «reversed» is also offered before the sum column is answered", async () => {
    const { direction } = await readWith(async () => told("reversed"), {});
    expect(direction).toMatchObject({ mark: "as-previous", underHints: true });
  });

  it("ENG-09@engine FR 3: remembered «as marked» says what the signs say: nothing is asked", async () => {
    const { asked, direction } = await readWith(async () => told("as-marked"));
    expect(asked).toBe(false);
    expect(direction).toBeUndefined();
  });

  it("ENG-09@engine FR 4: a remembered rule of a changed column leaves the question", async () => {
    const { asked } = await readWith(async () => remembers({ empty: "format-changed" }));
    expect(asked).toBe(true);
  });

  it("ENG-09@engine FR 3: a memory that cannot be read leaves the question", async () => {
    const { asked } = await readWith(async () => {
      throw new Error("no key");
    });
    expect(asked).toBe(true);
  });
});
