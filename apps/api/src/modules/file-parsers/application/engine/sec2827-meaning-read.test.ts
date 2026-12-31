// Security review of #2827: every condition on the old reading, alone. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";

const AMOUNTS = [-10, -5, 100, -20, -7, 15, -3, -8];
const BYTES = new TextEncoder().encode(
  [
    "Date;Description;Amount;Currency;Balance",
    ...AMOUNTS.map((amount, at) => {
      const balance = 1000 + AMOUNTS.slice(0, at + 1).reduce((sum, one) => sum + one, 0);
      return `${13 + at}.05.2026;Shop ${at};${amount}.00;EUR;${balance}.00`;
    }),
  ].join("\n"),
);
type Old = ReturnType<typeof parseStatement>;
type Event = Old["events"]["events"][number];
const old = parseStatement(BYTES);
const read = readEngineFile(
  BYTES,
  { uploadedOn: "2026-07-01", account: null, chosenCurrency: "EUR", newAccountHolds: "money" },
  {},
  zlibUnzip,
);
const offer = (from: Old) =>
  statementOfEngine(from, read, "money", false, "EUR").parsed.checks.bounds.closingOfRows;
const controls = (change: (all: Old["checks"]["controls"]) => unknown): Old =>
  ({ ...old, checks: { ...old.checks, controls: change(old.checks.controls) } }) as Old;
const events = (change: (all: readonly Event[]) => unknown): Old =>
  ({ ...old, events: { ...old.events, events: change(old.events.events) } }) as Old;
const third = (more: object) =>
  events((all) => all.map((event, at) => (at === 2 ? { ...event, ...more } : event)));
const sum = (amount: string) => ({ legs: [{ ...old.events.events[2]!.legs[0]!, amount }] });
const fee = { amount: "1", currency: "EUR" };

describe("IMP-08@main-flows FR 8: what the old reading must have read for the offer", () => {
  it("IMP-08@main-flows FR 8: the old reading as it is — offered", () => {
    expect(offer(old)).toBe("1062");
  });

  it("IMP-08@main-flows FR 8: a fee beside the sum, taken off — offered", () => {
    expect(offer(third({ ...sum("101"), fee, feeIncluded: false }))).toBe("1062");
    expect(offer(third({ fee, feeIncluded: true }))).toBe("1062");
  });

  it.each([
    ["no balance chain", controls((all) => all.filter(({ kind }) => kind !== "balance-chain"))],
    [
      "a balance chain that does not hold",
      controls((all) =>
        all.map((one) => (one.kind === "balance-chain" ? { ...one, status: "mismatch" } : one)),
      ),
    ],
    ["an operation it has no row for", events((all) => all.filter((_, at) => at !== 2))],
    ["another balance on a row", third({ balance: "1" })],
    ["no balance on a row", third({ balance: null })],
    ["a fee that may be in the sum", third({ ...sum("101"), fee, feeIncluded: undefined })],
    ["a fee beside the sum", third({ fee, feeIncluded: false })],
  ])("IMP-08@main-flows FR 8: %s — not offered", (_name, from) => {
    expect(offer(from)).toBeUndefined();
  });
});
