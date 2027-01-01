// Security review of #2984: whose memory is asked about the signs, and what of it keeps the question.
// Every file here is invented.
import { describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers } from "../../file-parsers/index.ts";
import type { FoundFormat } from "../../import-recipes/index.ts";
import { readAnew, type EngineFile, type NewEnginePorts } from "./engine-read.ts";

const parser = isolatedStatementParser();
const bytes = new TextEncoder().encode(
  [
    "Date;Description;Amount",
    ...["-10.00", "-5.00", "100.00", "-20.00"].map((amount, i) => `2026-06-${13 + i};Item ${i};${amount}`),
  ].join("\n"),
);
const SUM: EngineAnswers = { tables: { "1": { roles: { amount: 2, balance: null } } } };
const tx = { decisions: async () => [], previousStatement: async () => null };

const format = (found: Partial<FoundFormat> & Pick<FoundFormat, "recall">): FoundFormat => ({
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: [],
  ...found,
});
const REVERSED = format({
  recall: { direction: { ground: "person", value: { rule: "reversed" }, columns: [3] } },
});

type Find = NonNullable<NewEnginePorts["accountMemory"]>["find"];

async function read(find: Find, remembered?: EngineFile["remembered"]) {
  const ports: NewEnginePorts = {
    newEngine: async () => true,
    readEngine: (from, input, held) => parser.readEngine(() => Promise.resolve(from), input, held),
    accountMemory: { find },
  };
  const file: EngineFile = {
    householdId: "household-1",
    batchId: "b",
    fileId: "f",
    bytes,
    uploadedAt: new Date("2026-07-01T00:00:00Z"),
    accountId: "account-1",
    account: { currencies: ["EUR"] },
    debt: false,
    old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
    remembered,
  };
  const answer = await readAnew(tx, ports, file, async () => SUM);
  if (!answer || !("made" in answer)) throw new Error("no statement");
  return { answer, asked: answer.made.engine.open.some((o) => o.field === "direction") };
}

describe("ENG-09@engine FR 3: the memory asked before the signs", () => {
  it("is of the file's own household and account", async () => {
    const find = vi.fn<Find>(async () => null);
    await read(find);
    expect(find).toHaveBeenCalled();
    for (const [household, account] of find.mock.calls) {
      expect([household, account]).toEqual(["household-1", "account-1"]);
    }
  });

  it("FR 4: a direction saved for a column whose look changed keeps the question", async () => {
    const held = { direction: { value: { rule: "reversed" }, columns: [3] } };
    expect((await read(async () => format({ recall: {}, held }))).asked).toBe(true);
  });

  it("FR 5: a direction the batch was already offered keeps the question once memory is forgotten", async () => {
    const before = await read(async () => REVERSED);
    const remembered = "remembered" in before.answer ? before.answer.remembered : undefined;
    expect(remembered?.[0]?.fields.some((f) => f.field === "direction")).toBe(true);
    expect((await read(async () => null, remembered)).asked).toBe(true);
  });
});
