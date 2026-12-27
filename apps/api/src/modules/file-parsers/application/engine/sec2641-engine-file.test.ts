// Security review of #2641: money outside a table, an open encoding, account numbers in names. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, num, row, text } from "../../domain/engine/excel/testing.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
let balance = 100000;
const ROWS = AMOUNTS.map((amount, at) => {
  balance += amount;
  return `${13 + at}.05.2026;Shop ${at};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
});
const FILE = ["Opening balance;;;1000", "Date;Description;Amount;Balance", ...ROWS];
const read = (bytes: Uint8Array) => readEngineFile(bytes, INPUT, {}, zlibUnzip);
const lines = (list: readonly string[]) => read(new TextEncoder().encode(list.join("\n")));

describe("security review of #2641", () => {
  it("ENG-08: the file without the line is verified", () => {
    expect(lines(FILE).status.status).toBe("verified");
    expect(lines(FILE).unplaced).toEqual([]);
  });

  it.each(["12 May 2026 Refund;-1,250", "Refund 2026-05-12;250", "2026-05-12T10:00:00 Refund;250"])(
    "ENG-08: a dated line of whole money outside the table is told and nothing is verified: %s",
    (line) => {
      const reading = lines([line, "", ...FILE]);
      expect(reading.unplaced).toContain(0);
      expect(reading.review).toBe(true);
      expect(reading.status.status).toBe("unverified");
    },
  );

  it.each(["Refund;12.05", "Refund;25.50", "Card fee;1.12;EUR", "Refund;250 UAH"])(
    "ENG-08: a sum that could be a day and a month, or has a code beside it, is told: %s",
    (line) => {
      const reading = lines([line, "", ...FILE]);
      expect(reading.unplaced).toContain(0);
      expect(reading.review).toBe(true);
    },
  );

  it("ENG-08@engine FR 8: an open encoding the figures hang on blocks", () => {
    const list = FILE.map((line, at) => (at > 1 ? line.replace(/;([\d.]+)$/, ";\u00a3$1") : line));
    const reading = read(new Uint8Array(Buffer.from(list.join("\n"), "latin1")));
    expect(reading.open.find((one) => one.field === "encoding")).toMatchObject({ blocks: true });
  });

  it.each([".", "\u00a0", "/", "  ", "\u2013"])(
    "ENG-05@engine FR 6: a sheet name shows 4 digits: «%s»",
    (sep) => {
      const group = "1".repeat(4);
      const rows = FILE.map((line, at) =>
        row(
          at + 1,
          ...line
            .split(";")
            .map((cell, i) => (/^-?\d+(\.\d+)?$/.test(cell) ? num : text)(`${"ABCD"[i]}${at + 1}`, cell)),
        ),
      ).join("");
      const reading = read(
        book({ sheets: [{ name: `Card ${["4111", group, group, group].join(sep)}`, rows }] }),
      );
      expect(reading.blocks[0]!.sheets).toEqual(["Card …1111"]);
    },
  );
});
