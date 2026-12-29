// ENG-08@engine FR 16: what is kept of the new reading and how much work a row may cost. Every file here is invented.
import { createHash } from "node:crypto";
import type * as Crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { shownWords } from "./text.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput } from "./types.ts";

vi.mock("node:crypto", async (original) => {
  const real = await original<typeof Crypto>();
  return { ...real, createHash: vi.fn(real.createHash) };
});

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "EUR", holds: "money" },
};
const encode = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));

describe("ENG-08@engine FR 16: the guards of the kept reading", () => {
  it("ENG-08@engine FR 16: a row nobody read keeps no digest of its cells either", () => {
    const bytes = encode([
      "Date;Description;Amount;Balance",
      "13.05.2026;Shop 0;-10.00;990.00",
      "14.05.2026;Shop 1;-5.00;985.00",
      "15.05.2026;Shop 2;what;985.00",
      "16.05.2026;Shop 3;-7.00;978.00",
    ]);
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    expect(reading.report.some(({ cells }) => cells !== undefined)).toBe(true);
    const made = statementOfEngine(parseStatement(bytes), reading, "money");
    expect(JSON.stringify(made)).not.toContain('"cells"');
  });

  it("ENG-08@engine FR 16: an IBAN with letters in its number is shown by its last 4 characters", () => {
    const iban = ["MT84", "MALT", "0110", "0001", "2345", "MTLC", "AST0", "01S"];
    for (const printed of [iban.join(""), iban.join(" ")]) expect(shownWords([printed])).toBe("…001S");
  });

  it("ENG-08@engine FR 16: two accounts the new engine alone tells apart are shown on «Рахунки»", () => {
    const bytes = encode(["Date;Description;Amount", "13.05.2026;Shop 0;-10.00", "14.05.2026;Shop 1;-5.00"]);
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    const block = { name: null, last4: null, sheets: [], currency: "EUR", records: 1, marks: [] };
    const owner = { value: "acc-1", basis: "chosen" };
    const two: typeof reading = { ...reading, blocks: [0, 1].map((id) => ({ ...block, id, owner })) };
    const made = statementOfEngine(parseStatement(bytes), two, "money");
    expect(made.parsed.checks.accounts?.accounts.map(({ key }) => key)).toEqual(["a0", "a1"]);
  });

  it("ENG-08@engine FR 16: a description of many repeated parts costs no more than the row's cells", () => {
    const many = Array(400).fill("a").join(" · ");
    const bytes = encode([
      "Date;Description;Details;Amount;Balance",
      ...Array.from(
        { length: 8 },
        (_, at) => `${13 + at}.05.2026;${many};a;-10.00;${(990 - at * 10).toFixed(2)}`,
      ),
    ]);
    const old = parseStatement(bytes);
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    vi.mocked(createHash).mockClear();
    expect(statementOfEngine(old, reading, "money").parsed.events.events).toHaveLength(8);
    expect(vi.mocked(createHash).mock.calls.length).toBeLessThan(8 * 40);
  });

  it("ENG-08@engine FR 16: the detected currency is the new reading's, never the old one's", () => {
    const detected = (currency: string) => {
      let balance = 1000;
      const bytes = encode([
        "Opening balance;;;1000.00;",
        "Date;Description;Amount;Balance;Currency",
        ...[-10, -5, 100, -20, -7, 15, -3, -8].map(
          (amount, at) => `${13 + at}.05.2026;Shop ${at};${amount}.00;${(balance += amount)}.00;${currency}`,
        ),
      ]);
      const read = parseStatement(bytes);
      const old = { ...read, checks: { ...read.checks, detected: { currency: "GBP" } } };
      const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
      return statementOfEngine(old, reading, "money").parsed.checks.detected?.currency;
    };
    expect(detected("EUR")).toBe("EUR");
    // Another currency than the account's: the new reading asks, so none is detected.
    expect(detected("USD")).toBeUndefined();
  });

  it("ENG-08@engine FR 16: the bank and the account number of the header are kept beside the new reading", () => {
    const bytes = encode(["Date;Description;Amount", "13.05.2026;Shop 0;-10.00", "14.05.2026;Shop 1;-5.00"]);
    const read = parseStatement(bytes);
    const kept = { bank: "Test Bank", mask: "…0015", iban: "DE00TEST" };
    const old = { ...read, checks: { ...read.checks, detected: { ...kept, currency: "EUR" } } };
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    expect(statementOfEngine(old, reading, "money").parsed.checks.detected).toMatchObject(kept);
  });
});
