// ENG-08: the new engine's reading of a whole file through the real isolated worker. Every file here is invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser } from "./run.ts";

const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
let balance = 100000;
const LINES = AMOUNTS.map((amount, at) => {
  balance += amount;
  return `0${1 + at}/05/2026;Shop ${at};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
});
const file = () =>
  Promise.resolve(new TextEncoder().encode(["Date;Description;Amount;Balance", ...LINES].join("\n")));
const INPUT = { uploadedOn: "2026-07-01", account: { id: "acc-1", holds: "money" as const } };

describe("ENG-08 the engine in the parse worker", () => {
  it("ENG-08@engine FR 7: a variant given back to the worker settles the date order", async () => {
    const reader = isolatedStatementParser();
    const before = await reader.readEngine(file, INPUT);
    const field = before.open.find((one) => one.field === "date-order")!;
    const after = await reader.readEngine(file, INPUT, field.variants[0]!.answers);
    expect(after.open.map((one) => one.field)).not.toContain("date-order");
    expect(after.tables[0]!.operations).toHaveLength(AMOUNTS.length);
  });

  it("ENG-08: the answer is bounded and a refusal is a code", async () => {
    const reader = isolatedStatementParser({ resultChars: 100 });
    await expect(reader.readEngine(file, INPUT)).rejects.toMatchObject({ code: "CORRUPTED" });
  });
});
