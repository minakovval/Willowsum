// Security review of PR #2679: what currency words may not do silently. Every file here
// is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { mentionOf } from "../../domain/engine/currency/mention.ts";
import { endsShareCurrency, figureLines } from "../../domain/engine/status/figures.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";

const read = (lines: readonly string[], currency: string | null, holds: "money" | null = "money") =>
  readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-07-01", account: holds && { id: "a", currency, holds } },
    {},
    zlibUnzip,
  );
const amounts = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));

const AMOUNTS = ["-45.20", "-12.50", "100.00", "-7.30", "-20.00", "-3.75", "15.00", "-8.25"];
const BALANCES = ["954.80", "942.30", "1042.30", "1035.00", "1015.00", "1011.25", "1026.25", "1018.00"];
type Word = (row: number) => string;

it("ENG-05@engine FR 2: amounts in «zł» beside balances in «€» have no currency in silence", () => {
  const rows = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;${amount} zł;${BALANCES[i]} €`);
  for (const currency of ["PLN", "EUR", null]) {
    const reading = read(["Date;Description;Amount;Balance", ...rows], currency);
    expect(reading.tables.flatMap((t) => t.operations.map((o) => o.currency))).toEqual(
      AMOUNTS.map(() => null),
    );
  }
});

describe("whose dollar", () => {
  /** The opening balance stands in the table, so the file is «verified» and only the currency may be in doubt. */
  const file = (word: Word) => [
    "Date;Description;Amount;Balance",
    `;Opening balance;;1000.00 ${word(0)}`,
    ...AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;${amount} ${word(i)};${BALANCES[i]} ${word(i)}`),
  ];
  const doubted = (word: Word, currency: string) => {
    const reading = read(file(word), currency);
    expect(amounts(reading)).toHaveLength(8);
    expect(reading.status.status).toBe("verified");
    const { open, review } = engineChecksOf(reading, false);
    return open.length > 0 || review !== null;
  };

  it.each([
    ["USD", () => "CA$"],
    ["CAD", () => "US$"],
    ["USD", (row: number) => (row < 4 ? "US$" : "CA$")],
  ] as readonly (readonly [string, Word])[])(
    "ENG-05@engine FR 2: an account in %s never takes another dollar in silence",
    (currency, word) => expect(doubted(word, currency)).toBe(true),
  );

  it.each([
    ["USD", "US$"],
    ["CAD", "CA$"],
    ["CAD", "$"],
  ])("ENG-05@engine FR 3: an account in %s takes «%s» as before", (currency, word) =>
    expect(doubted(() => word, currency)).toBe(false),
  );

  it("ENG-05@engine FR 3: letters before «$» narrow and prove nothing", () => {
    expect(mentionOf("CA$", "cell")).toEqual({ codes: [], shared: [["CAD"]] });
    expect(mentionOf("Balance 10.00 US$", "line")).toEqual({ codes: [], shared: [["USD"]] });
    expect(mentionOf("$", "cell").shared[0]).toContain("CAD");
    expect(mentionOf("XUS$", "cell").shared[0]).toContain("CAD");
  });
});

it("ENG-05@engine FR 3: a short form beside a printed balance is told", () => {
  const lines = figureLines([["Opening balance: 1000,00 Ft"], ["Closing balance: 1018,00 TL"]], [0, 1]);
  expect(lines.map(({ mention }) => mention.shared)).toEqual([[["HUF"]], [["TRY"]]]);
  expect(endsShareCurrency(lines, null)).toBe(false);
});
