// ENG-08@engine FR 8: «Не імпортувати» of one account says nothing of the rows no account was told of. Invented files.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";

const FIRST = ["Date;Description;Amount", "13.05.2026;A;-10.00", "14.05.2026;B;-5.00", "15.05.2026;C;100.00"];
const SECOND = ["", "Booked;Text;Value;Extra", "21.05.2026;D;-5.00;1", "22.05.2026;E;-6.00;2"];

function skipped(lines: readonly string[], unreadSheet = false) {
  const bytes = new TextEncoder().encode(lines.join("\n"));
  const reading = readEngineFile(
    bytes,
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    {
      tables: {
        "1": {
          dateOrder: "dmy",
          roles: { amount: 2, balance: null },
          direction: [{ field: "table", value: "as-marked" }],
        },
      },
      accounts: { owners: { "0": "skip" } },
    },
    zlibUnzip,
  );
  expect(reading.blocks.map(({ owner }) => owner.value)).toEqual(["skip"]);
  const given = unreadSheet
    ? { ...reading, skippedSheets: [{ name: "Other", reason: "rows-unread" as const }] }
    : reading;
  return statementOfEngine(parseStatement(bytes), given, "money", true).parsed;
}

describe("ENG-08@engine FR 8: a file whose one told account is skipped", () => {
  it("ENG-08@engine FR 8: is left out when it has no other rows", () => {
    const { checks, events } = skipped(FIRST);
    expect(events.events).toEqual([]);
    expect(checks.engine).toMatchObject({ skipped: true, open: [], review: null });
  });

  it("ENG-08@engine FR 8: still asks about the table that is not read yet", () => {
    const { checks, events } = skipped([...FIRST, ...SECOND]);
    expect(events.events.map(({ row }) => row)).toEqual([7, 8]);
    expect(checks.engine!.skipped).toBeUndefined();
    expect(checks.engine!.open.map(({ field }) => field)).toContain("amount");
    expect(checks.engine!.review).not.toBeNull();
  });

  it("ENG-08@engine FR 8: is not left out while a sheet with rows is not read", () => {
    expect(skipped(FIRST, true).checks.engine!.skipped).toBeUndefined();
  });
});
