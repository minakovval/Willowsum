// ENG-05@engine FR 7 beside IMP-08@main-flows FR 22: an account the step made itself is no choice of the person.
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { readAnew, type NewEnginePorts } from "./engine-read.ts";

const parser = isolatedStatementParser();
const bytes = new TextEncoder().encode(
  [
    "Date;Description;Amount",
    ...["25.10", "6.40", "-300.00", "41.00"].map((amount, i) => `2026-06-${13 + i};Item ${i};${amount}`),
  ].join("\n"),
);
const file = {
  householdId: "h",
  batchId: "b",
  fileId: "f",
  bytes,
  uploadedAt: new Date("2026-07-01T00:00:00Z"),
  accountId: null,
  account: null,
  debt: false,
  old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
};
const create = {
  slot: "file-account:f:own",
  decision: { kind: "file-account", fileId: "f", account: "own", action: "create" },
};
const tx = { decisions: async () => [create] as never, previousStatement: async () => null };

async function asksSign(accounts: readonly unknown[]) {
  const ports: NewEnginePorts = {
    newEngine: async () => true,
    readEngine: (from, input, held) => parser.readEngine(() => Promise.resolve(from), input, held),
    candidates: async () => accounts,
  };
  const answers = { tables: { "1": { roles: { amount: 2, balance: null } } } };
  const answer = await readAnew(tx, ports, file, async () => answers);
  if (!answer || !("made" in answer)) throw new Error("no statement");
  return answer.made.engine.open.some((o) => o.field === "direction");
}

describe("ENG-05@engine FR 7: the sign is closed only for an account the person chose", () => {
  it("ENG-05@engine FR 7: in a space with no account the sign is asked", async () => {
    expect(await asksSign([])).toBe(true);
  });

  it("ENG-05@engine FR 7: «Створити» beside other accounts still closes it", async () => {
    expect(await asksSign([{}])).toBe(false);
  });
});
