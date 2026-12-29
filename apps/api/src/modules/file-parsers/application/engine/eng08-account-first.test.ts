// ENG-08@engine FR 4: what «Рахунки» needs of a file before any sum is known, and what a new account tells the engine.
// Every file, card and account here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput } from "./types.ts";

const read = (lines: readonly string[], more: Partial<EngineInput> = {}, answers: EngineAnswers = {}) =>
  readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-07-01", account: null, ...more },
    answers,
    zlibUnzip,
  );
const day = (at: number) => `${13 + at}.05.2026`;
const rows = (cell: (at: number) => string) => [0, 1, 2, 3].map((at) => `${day(at)};Shop ${at};${cell(at)}`);
const figures = (at: number) => `-${at + 1}0.00;${at + 1}.00`;
const CARDS = [
  "Date;Description;Card;Amount;Fee total",
  ...rows((at) => `${at % 2 ? "5168 **** **** 0042" : "4149 **** **** 0043"};${figures(at)}`),
];
const WIDE = ["Date;Description;Cash;Card", ...rows((at) => (at % 2 ? "-10.00;" : ";-5.00"))];

describe("ENG-08@engine FR 4: the accounts of a file before its sums", () => {
  it.each([
    ["a card column", CARDS, ["one", "several"]],
    ["a table with a column per account", WIDE, ["one"]],
  ])("%s: what may be answered stays listed after the answer", (_, lines, choices) => {
    const first = read(lines);
    expect(first.splitChoices).toEqual(choices);
    const after = read(lines, {}, { accounts: { split: "one" } });
    expect(after.rejected).toEqual([]);
    expect(after.open.map((f) => f.field)).not.toContain("accounts-split");
    expect(after.splitChoices).toEqual(choices);
  });

  it("a file with no sign of several accounts lists none", () => {
    expect(read(["Date;Description;Amount", ...rows(() => "-1.00")]).splitChoices).toBeUndefined();
  });

  it("a block names its rows and one of them while the sums are open", () => {
    const [block] = read(CARDS).blocks;
    expect(block).toMatchObject({ rows: 4, example: 1 });
  });
});

describe("ENG-05@engine FR 12: the only block of a file is the new account's", () => {
  const HEADER = "Date;Description;Amount";
  const sums = rows((at) => `-${at + 1}0.00`);
  const columns: EngineAnswers = {
    tables: {
      "1": {
        roles: { amount: 2, balance: null },
        direction: [{ field: "table", value: "as-marked" }],
      },
    },
  };
  const readNew = (lines: readonly string[]) => read(lines, { newAccountHolds: "money" }, columns);
  const fields = (reading: ReturnType<typeof read>) => reading.open.map((f) => f.field);

  it("ENG-05@engine FR 12: one block has its owner, which tells no value and is not asked", () => {
    const lines = [HEADER, "Account: 1111222233;;", ...sums];
    const reading = readNew(lines);
    expect(fields(reading)).not.toContain("owner");
    expect(reading.blocks.map((block) => block.owner.value)).toEqual([null]);
    // Without the choice of a new account the block is still to be placed.
    expect(fields(read(lines, {}, columns))).toContain("owner");
  });

  it("ENG-05@engine FR 12: two blocks are still asked about", () => {
    const [first, second] = [sums.slice(0, 2), sums.slice(2)];
    const lines = [HEADER, "Account: 1111222233;;", ...first, "Account: 4444555566;;", ...second];
    expect(fields(readNew(lines))).toContain("owner");
  });
});
