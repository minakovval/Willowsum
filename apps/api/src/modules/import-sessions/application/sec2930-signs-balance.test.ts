// Security review of #2930: a direction taken from the two signs is never proven by a balance that fits both directions.
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser, type EngineAnswers } from "../../file-parsers/index.ts";
import { readAnew, type NewEnginePorts } from "./engine-read.ts";

const parser = isolatedStatementParser();
const HEADER = "Date;Description;Amount";

/** The account's last statement ended at 500.00 and the person types `closing`; the sum column is answered. */
async function typed(rows: readonly string[], closing: string, more: object = {}) {
  const lines = [HEADER, ...rows.map((row, i) => `2026-06-${13 + i};${row}`)];
  const bounds = { end: "2026-06-12", closing: "500.00", currency: "EUR" };
  const tx = { decisions: async () => [], previousStatement: async () => ({ bounds }) };
  const ports: NewEnginePorts = {
    newEngine: async () => true,
    readEngine: (from, input, held) => parser.readEngine(() => Promise.resolve(from), input, held),
    startBalance: async () => "500.00",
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
  const answers: EngineAnswers = {
    tables: { "1": { roles: { amount: 2, balance: null }, ...more } },
    balance: { closing },
  };
  const answer = await readAnew(tx as never, ports, file, async () => answers);
  if (!answer || !("made" in answer)) throw new Error("no statement");
  const { engine, parsed } = answer.made;
  return { engine, review: parsed.checks.engine!.review };
}

// Purchases with a plus and a payment with a minus: the signs are the opposite of what the engine takes.
const ZERO = ["Shop a;40.00", "Shop b;60.00", "Pay;-100.00"];

describe("ENG-03@engine FR 5: a typed balance and a direction taken from the two signs", () => {
  it("a sum of zero fits both directions: not «Перевірено», and the rows are looked at", async () => {
    const { engine, review } = await typed(ZERO, "500.00");
    expect(engine.tables[0]!.bySign).toBe(true);
    expect(engine.status.status).toBe("unverified");
    expect(engine.balanceEntry).toBeNull();
    expect(review).not.toBeNull();
  });

  it("a sum of zero with the direction the person answered is proven by the balance, as before", async () => {
    const direction = [{ field: "table", value: "reversed" }];
    const { engine, review } = await typed(ZERO, "500.00", { direction });
    expect(engine.status.status).toBe("verified-by-person");
    expect(review).toBeNull();
  });

  it("another sum fits one direction alone: the typed balance proves it", async () => {
    const rows = ["Shop a;-40.00", "Shop b;-60.00", "Pay;150.00"];
    expect((await typed(rows, "550.00")).engine.status.status).toBe("verified-by-person");
    expect((await typed(rows, "450.00")).engine.status.status).toBe("mismatch");
  });
});
