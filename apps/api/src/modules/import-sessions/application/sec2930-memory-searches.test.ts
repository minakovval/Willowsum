// Security review of #2930: the search of memory before the signs is bounded on a file of many tables.
// Every file here is invented.
import { expect, it, vi } from "vitest";

import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { readAnew, type NewEnginePorts } from "./engine-read.ts";

const parser = isolatedStatementParser();
const TABLES = 60;
const lines = Array.from({ length: TABLES }, (_, i) => [
  `Date;Description;Amount;H${i}`,
  "2026-06-13;A;-10.00;x",
  "2026-06-14;B;20.00;y",
  "2026-06-15;C;-5.00;z",
  "",
  "",
]).flat();

async function searched(find: NonNullable<NewEnginePorts["accountMemory"]>["find"]) {
  const memoryFailed = vi.fn();
  const ports: NewEnginePorts = {
    newEngine: async () => true,
    readEngine: (from, input, held) => parser.readEngine(() => Promise.resolve(from), input, held),
    accountMemory: { find },
    memoryFailed,
  };
  const file = {
    householdId: "h",
    batchId: "b",
    fileId: "f",
    bytes: new TextEncoder().encode(lines.join("\n")),
    uploadedAt: new Date("2026-07-01T00:00:00Z"),
    accountId: "a",
    account: { currencies: ["EUR"] },
    debt: false,
    old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
  };
  const tx = { decisions: async () => [], previousStatement: async () => null };
  const answer = await readAnew(tx, ports, file, async () => ({ accounts: { split: "one" } }));
  if (!answer || !("made" in answer)) throw new Error("no statement");
  expect(answer.made.engine.tables).toHaveLength(TABLES);
  return memoryFailed;
}

it("ENG-09@engine FR 3: many tables of different looks ask memory a bounded number of times", async () => {
  const find = vi.fn(async () => null);
  await searched(find);
  // At most 20 looks before the signs and 20 for the hints of a reading.
  expect(find.mock.calls.length).toBeLessThanOrEqual(40);
});

it("ENG-09@engine FR 3: a memory that cannot be read is not asked again for every table", async () => {
  const memoryFailed = await searched(async () => {
    throw new Error("no key");
  });
  expect(memoryFailed.mock.calls.length).toBeLessThanOrEqual(5);
});
