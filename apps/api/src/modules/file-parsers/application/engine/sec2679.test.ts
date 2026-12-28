// Security review of PR #2679: what printed ends, currency words and a summary sheet may not do silently. Every file here
// is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { mentionOf } from "../../domain/engine/currency/mention.ts";
import { summaryRows } from "../../domain/engine/table/summary.ts";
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

describe("printed ends", () => {
  const points = (closing: string, unit: string) => [
    "Opening balance;;900.00",
    `Closing balance;;${closing}`,
    "Date;Description;Amount;Points",
    ...AMOUNTS.map((_, i) => `${13 + i}.05.2026;Shop;${i + 1}40,20 ${unit};${i + 1}`),
  ];

  it.each([
    ["864.00", "the ends fit the points"],
    ["500.00", "the ends fit nothing"],
  ])("ENG-07@engine FR 2: money that is not read stands beside, closing %s: %s", (closing) => {
    const reading = read(points(closing, "R$"), "BRL");
    expect(amounts(reading)).toEqual([]);
    expect(reading.status.status).toBe("unverified");
    expect(reading.open.map(({ field }) => field)).toContain("amount");
  });

  const written: readonly (readonly [string, string, (n: number) => string])[] = [
    ["R$140,20", "Amount", (n) => `R$${n}40,20`],
    ["140 R$", "Amount", (n) => `${n}40 R$`],
    ["140,2 R$", "Amount", (n) => `${n}40,2 R$`],
    ["NT$140", "Amount", (n) => `NT$${n}40`],
    ["140 zz", "Amount", (n) => `${n}40 zz`],
    ["R$140", "Xyz", (n) => `R$${n}40`],
    ["140 R$", "Xyz", (n) => `${n}40 R$`],
    ["R$340,20 in one row", "Amount", (n) => (n === 3 ? "R$340,20" : "")],
    ["R$140,20-", "Valor (R$)", (n) => `R$${n}40,20-`],
    ["R$140,20 D", "Valor (R$)", (n) => `R$${n}40,20 D`],
    ["Rs.140.20", "Withdrawal Amt.", (n) => `Rs.${n}40.20`],
    ["Rs140 Dr", "Withdrawal Amt.", (n) => `Rs${n}40 Dr`],
    ["KSh 140 Dr", "Withdrawal Amt.", (n) => `KSh ${n}40 Dr`],
    ["R$140,20 debit", "Valor (R$)", (n) => `R$${n}40,20 debit`],
    ["Rupees 140", "Xyz", (n) => `Rupees ${n}40`],
    ["140 руб. 20 коп.", "Xyz", (n) => `${n}40 руб. 20 коп.`],
    ["full-width digits", "金額", (n) => `NT$${String.fromCharCode(0xff10 + n)}`],
  ];
  const cases = written.flatMap((one) => ["864.00", "500.00"].map((closing) => [...one, closing] as const));
  it.each(cases)(
    "ENG-07@engine FR 2: «%s» under «%s» is money not read, so the points beside it are no amount",
    (_, name, cell, closing) => {
      const lines = [
        "Opening balance;;900.00",
        `Closing balance;;${closing}`,
        `Date;Description;${name};Points`,
        ...AMOUNTS.map((_amount, i) => `${13 + i}.05.2026;Shop;${cell(i + 1)};${i + 1}`),
      ];
      const reading = read(lines, "BRL");
      expect(amounts(reading)).toEqual([]);
      expect(reading.status.status).toBe("unverified");
      expect(reading.open.map(({ field }) => field)).toContain("amount");
    },
  );

  it("ENG-07@engine FR 2: a sign of money in another column stops the proof of a column named an amount", () => {
    const rows = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;R$${i + 1}40,20-;${amount}`);
    const ends = ["Opening balance;;;1000.00", "Closing balance;;;1018.00"];
    const reading = read([...ends, "Date;Description;Xyz;Amount", ...rows], "BRL");
    expect(reading.status.status).toBe("unverified");
  });

  it("ENG-07@engine FR 2: references and numbers inside the texts do not stop the proof", () => {
    const rows = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop ${i}, $5 off;TX10${i};${amount}`);
    const reading = read(
      [
        "Opening balance;;;1000.00",
        "Closing balance;;;1018.00",
        "Date;Description;Reference;Amount",
        ...rows,
      ],
      "EUR",
    );
    expect(reading.status.status).toBe("verified");
    expect(amounts(reading)).toHaveLength(8);
  });

  it.each(["Fee", "Quantity", "Reference"])(
    "ENG-07@engine FR 5: ends that do not agree never make a column named «%s» the amount",
    (name) => {
      const rows = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;${amount.replace("-", "")}`);
      const reading = read(
        ["Opening balance;;1000.00", "Closing balance;;1019.00", `Date;Description;${name}`, ...rows],
        "EUR",
      );
      expect(amounts(reading)).toEqual([]);
      expect(reading.open.map(({ field }) => field)).toContain("amount");
    },
  );

  const plain = (name: string, closing: string, row: (amount: string, at: number) => string = (a) => a) => [
    "Opening balance;;1000.00",
    `Closing balance;;${closing}`,
    `Date;Description;${name}`,
    ...AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;${row(amount, i)}`),
  ];
  it.each([
    ["a row whose amount is not read", plain("Amount", "1018.00", (a, i) => (i === 3 ? "abc" : a)), "money"],
    [
      "a row whose amount is not read and ends of the others",
      plain("Amount", "1025.30", (a, i) => (i === 3 ? "abc" : a)),
      "money",
    ],
    ["no account, so an unknown kind", plain("Amount", "1019.00"), null],
    ["a column named a balance", plain("Balance", "1019.00", (a) => a.replace("-", "")), "money"],
    [
      "a fee that may be in the amounts",
      plain("Amount;Fee", "1018.00", (a, i) => `${a};${i === 2 ? "1.00" : ""}`),
      "money",
    ],
  ] as const)("ENG-07@engine FR 5: %s: the ends prove nothing", (_, lines, holds) => {
    const reading = read(lines, "EUR", holds);
    expect(reading.status.status).toBe("unverified");
    expect(reading.open.map(({ field }) => field)).toContain("amount");
  });

  const ends = (end: string, own: Word) => [
    `Opening balance;1000.00 ${end}`,
    `Closing balance;1018.00 ${end}`,
    "Date;Description;Amount",
    ...AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop;${amount} ${own(i)}`),
  ];
  it.each([
    ["Ft", () => "€"],
    ["TL", () => "€"],
    ["Fr.", () => "€"],
    ["€", () => "TL"],
    ["€", (row: number) => (row === 2 ? "TL" : "€")],
  ] as readonly (readonly [string, Word])[])(
    "ENG-07@engine FR 2: ends in «%s» prove no amounts in another currency",
    (end, own) => {
      const reading = read(ends(end, own), "EUR");
      expect(reading.status.status).toBe("unverified");
      expect(reading.open.map(({ field }) => field)).toContain("amount");
    },
  );

  it.each(["€", "TL", "Ft", "zł"])("ENG-07@engine FR 2: ends and amounts in «%s» still prove", (word) => {
    expect(
      read(
        ends(word, () => word),
        word === "zł" ? "PLN" : "EUR",
      ).status.status,
    ).toBe("verified");
  });
});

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

it("ENG-02@engine FR 7: long cells of spaces keep the summary test linear", () => {
  const cells = Array.from({ length: 30 }, (_, i) => [`a${" ".repeat(32_000)}b`, String(i)]);
  const started = performance.now();
  summaryRows([...cells, ["Total income", "1"]]);
  // Without the bound one such row takes more than half a second.
  expect(performance.now() - started).toBeLessThan(3000);
});
