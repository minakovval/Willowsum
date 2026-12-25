import { expect, it } from "vitest";

import { decideNumberColumn, numberQuestion, readNumberCell } from "./column.ts";

it.each([
  ["012.50", "12.5"],
  ["0001.234", "1.234"],
])("ENG-03@engine FR 4: a padded «%s» still proves its mark", (cell, value) => {
  const of = decideNumberColumn({ cells: [cell] });
  expect(of.rule).toMatchObject({ value: "dot", basis: "proof", because: "one-reading" });
  const { reading } = readNumberCell(of, cell);
  expect(reading.kind === "value" && reading.value.toFixed()).toBe(value);
});

it("ENG-03@engine AC2: the opposite column is shown even when its text is the same", () => {
  const plain = decideNumberColumn({ cells: ["1.234", "5.678"] });
  const kwd = { fractionDigits: 3, provenByFile: false };
  const columns = new Map([
    [0, plain],
    [1, decideNumberColumn({ cells: ["1.234"], currency: kwd })],
  ]);
  expect(numberQuestion(columns)!.examples.map(({ column }) => column)).toEqual([0, 1]);
});
