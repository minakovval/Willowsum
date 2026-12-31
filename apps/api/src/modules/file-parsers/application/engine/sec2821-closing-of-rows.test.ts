// Security review of #2821: every condition of the balance offered from the rows, alone. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "EUR", holds: "money" },
};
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
const old = parseStatement(BYTES);
const read = readEngineFile(BYTES, INPUT, {}, zlibUnzip);
const offer = (reading: EngineReading, holds: "money" | "debt" = "money") =>
  statementOfEngine(old, reading, holds).parsed.checks.bounds.closingOfRows;

type Group = EngineReading["status"]["groups"][number];
const group = read.status.groups[0]!;
const grouped = (more: Partial<Group>): EngineReading => ({
  ...read,
  status: { ...read.status, groups: [{ ...group, ...more }] },
});
const chained = (more: object): EngineReading =>
  grouped({
    checks: group.checks.map((check) => (check.kind === "balance-chain" ? { ...check, ...more } : check)),
  });

describe("IMP-08@main-flows FR 8: when the balance after the last row is offered", () => {
  it("IMP-08@main-flows FR 8: the file as it is — offered", () => {
    expect(offer(read)).toBe("1062");
  });

  it.each([
    ["a debt account", read, "debt"],
    ["a second table", { ...read, tables: [read.tables[0]!, { ...read.tables[0]!, operations: [] }] }],
    ["a second group of the status", { ...read, status: { ...read.status, groups: [group, group] } }],
    ["a balance the person typed", { ...read, entered: { closing: "1" } }],
    ["a figure with no place", { ...read, unplaced: [{}] }],
    [
      "a row nobody read",
      { ...read, report: [...read.report, { ...read.report[0]!, record: 99, class: "unrecognised" }] },
    ],
    ["another reason", grouped({ reason: "amount-unknown" })],
    ["a chain that does not hold", chained({ state: "failed" })],
    ["a row outside the chain which is not an end", chained({ unlinked: [5] })],
  ] as unknown as [string, EngineReading, "debt"?][])(
    "IMP-08@main-flows FR 8: %s — not offered",
    (_name, reading, holds) => {
      expect(offer(reading, holds)).toBeUndefined();
    },
  );

  it("IMP-08@main-flows FR 8: the rows are another account's — nothing is offered for the file's own", () => {
    const answers = { accounts: { owners: { "0": "acc-2" } } };
    const reading = readEngineFile(BYTES, INPUT, answers, zlibUnzip);
    const { parsed } = statementOfEngine(old, reading, "money", true);
    expect(parsed.checks.accounts?.accounts).toHaveLength(1);
    expect(parsed.checks.bounds.closingOfRows).toBeUndefined();
  });
});
