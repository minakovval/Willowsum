// Security review of PR #2690: printed ends prove no column while another one may be the money. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";

const read = (closing: string, header: string, rows: readonly string[]) =>
  readEngineFile(
    new TextEncoder().encode(
      [
        "Opening balance;;1000.00",
        `Closing balance;;${closing}`,
        `Date;Description;${header}`,
        ...rows.map((row, i) => `${13 + i}.05.2026;Shop;${row}`),
      ].join("\n"),
    ),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    {},
    zlibUnzip,
  );
const amounts = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));
const asksAmount = (reading: ReturnType<typeof read>) => {
  expect(amounts(reading)).toEqual([]);
  expect(reading.status.status).toBe("unverified");
  expect(reading.open.map(({ field }) => field)).toContain("amount");
};

describe("printed ends beside other money", () => {
  // Both columns add up to 60: the ends fit the money and the points alike.
  const both = ["10;14", "11;10", "12;11", "13;12", "14;13"];
  it.each(["Paid;Points", "Value;Points", "Cost;Amount", "Xyz;Points"])(
    "ENG-07@engine FR 5: «%s»: whole amounts that grow by one are money, not a counter",
    (header) => {
      asksAmount(read("940.00", header, both));
      asksAmount(read("985.00", header, ["10;4", "11;2", "12;3", "13;1", "14;5"]));
    },
  );

  it.each(["No;Amount", "№;Xyz", "#;Amount"])(
    "ENG-07@engine FR 2: «%s»: a counter does not stop the proof",
    (header) => {
      const reading = read("940.00", header, ["1;-14", "2;-10", "3;-11", "4;-12", "5;-13"]);
      expect(reading.status.status).toBe("verified");
      expect(amounts(reading)).toEqual(["-14", "-10", "-11", "-12", "-13"]);
    },
  );

  it.each(["Debit;Points", "Xyz;Points"])(
    "ENG-07@engine FR 5: «%s»: amounts in some rows of a column of currencies are money",
    (header) => {
      const rows = ["EUR;14", "EUR;10", "EUR;11", "EUR 540;12", "EUR 640;13"];
      asksAmount(read("940.00", header, rows));
    },
  );

  it.each(["Transaction fee", "Fee amount", "Service commission", "Fee EUR"])(
    "ENG-07@engine FR 5: a column named «%s» is never the amount by the ends",
    (name) => {
      const rows = ["-1.10", "-2.20", "-1.50", "-3.00", "-2.70"];
      for (const closing of ["989.50", "300.00"]) asksAmount(read(closing, name, rows));
      const beside = rows.map((fee, i) => `Rs${i + 1}40;${fee}`);
      asksAmount(read("989.50", `Charged;${name}`, beside));
    },
  );

  it("ENG-07@engine FR 5: figures that cannot be read beside a named amount stop the proof", () => {
    const rows = ["-10;(10", "-20;20)", "-15;15.00.00", "-5;5 00 0", "-10;1e5"];
    asksAmount(read("940.00", "Amount;Xo", rows));
  });
});
