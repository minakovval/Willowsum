// Defects noted in issues and reproduced again here. Each test states the wanted behaviour, so it
// fails while the defect stands. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";

type Answers = Parameters<typeof readEngineFile>[2];

const encode = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const read = (lines: readonly string[], currency: string | null, answers: Answers = {}) =>
  readEngineFile(
    encode(lines),
    { uploadedOn: "2026-07-01", account: { id: "a", currency, holds: "money" } },
    answers,
    zlibUnzip,
  );

const AMOUNTS = ["-45.20", "-12.50", "100.00", "-7.30", "-20.00", "-3.75", "15.00", "-8.25"];
const day = (at: number) => `${13 + at}.05.2026`;
const ENDS = ["Opening balance;;900.00", "Closing balance;;918.00"];
const rows = AMOUNTS.map((amount, at) => `${day(at)};Shop ${at};${amount}`);
const chained = (sign: (at: number) => string) => {
  let balance = 1000;
  return AMOUNTS.map((amount, at) => {
    balance += Number(amount);
    return `${day(at)};Shop ${at};${amount}${sign(at)};${balance.toFixed(2)}`;
  });
};
const asked = (reading: ReturnType<typeof read>) => reading.open.map(({ field }) => field);

describe("a currency the file leaves open is asked about", () => {
  it("ENG-05@engine FR 3: two ambiguous signs beside a full balance chain", () => {
    const lines = ["Date;Description;Amount;Balance", ...chained((at) => (at % 2 ? " €" : " kr"))];
    expect(asked(read(lines, null))).toContain("currency");
  });

  const lone = (sign: string): Record<string, readonly string[]> => ({
    "beside the one printed balance": [
      `Opening balance;;900.00 ${sign}`,
      ENDS[1]!,
      "Date;Description;Amount",
      ...rows,
    ],
    "in the header alone": [`Date;Description;Amount (${sign});Balance`, ...chained(() => "")],
  });
  const signs = ["kr", "TL", "US$"].flatMap((sign) =>
    Object.keys(lone(sign)).map((where) => [sign, where] as const),
  );

  it.each(signs)("ENG-05@engine FR 3: «%s» %s is not the chosen account's euro", (sign, where) => {
    expect(asked(read(lone(sign)[where]!, "EUR"))).toContain("currency");
  });

  it.each(signs)("ENG-05@engine FR 3: «%s» %s: with no account the currency goes with it", (sign, where) => {
    const reading = read(lone(sign)[where]!, null);
    expect(asked(reading)).not.toContain("currency");
    // Not told by the file, so the step «Рахунки» asks for it; the sign is no proof.
    expect(reading.tables[0]!.operations.every(({ currency }) => currency === null)).toBe(true);
  });
});

describe("the account of an operation in a file of several accounts", () => {
  const iban = "UA213223130000026007233566001";
  const HEADER = "Date;Description;Amount;Original amount;Original currency";
  const ops = AMOUNTS.map((amount, at) => `${day(at)};Shop ${at};${amount};;`);
  const COLUMNS = {
    roles: { amount: 2, balance: null },
    direction: [{ field: "table" as const, value: "as-marked" as const }],
  };
  const three = [
    HEADER,
    "Account: 1111222233;;;;",
    ...ops.slice(0, 4),
    "Account: 4444555566;;;;",
    "17.05.2026;Shop unread;;-3.00;USD",
    "Account: 7777888899;;;;",
    ...ops.slice(4),
  ];
  const owners = { split: "several" as const, owners: { "0": "a", "1": "other" } };

  it("ENG-05@engine FR 12: rows below another account's line do not go to the account above it", () => {
    const lines = [
      HEADER,
      `Account: IBAN ${iban};;;;`,
      "13.05.2026;Shop unread;??;;",
      "Account number: 5566778899;;;;",
      ...ops,
    ];
    const reading = read(lines, "EUR", { tables: { "1": COLUMNS } });
    const block = reading.tables[0]!.operations[0]!.block;
    expect(reading.blocks.find(({ id }) => id === block)?.last4).toBe("8899");
  });

  it("ENG-05@engine FR 12: an unread row between two account lines stays with its account", () => {
    const reading = read(three, "EUR", { tables: { "1": COLUMNS }, accounts: owners });
    const unread = reading.report.find(({ record }) => record === 7);
    expect(reading.blocks.find(({ id }) => id === unread?.block)?.last4).toBe("5566");
  });

  describe("ENG-05@engine FR 5, FR 12: an account whose rows are all unread is still an account of the file", () => {
    const UNREAD = "13.05.2026;Shop unread;??;;";
    const COLUMN = "Date;Description;Amount;Account";
    const files: Record<string, readonly string[]> = {
      "numbered, above": [HEADER, "Account: 1111222233;;;;", UNREAD, "Account: 7777888899;;;;", ...ops],
      "named, above": [HEADER, "Account: Everyday;;;;", UNREAD, "Account: Savings;;;;", ...ops],
      "named, between": [
        HEADER,
        "Account: 1111222233;;;;",
        ...ops.slice(0, 4),
        "Account: Savings;;;;",
        UNREAD,
        "Account: 1111222233;;;;",
        ...ops.slice(4),
      ],
      "in a column": [
        COLUMN,
        ...rows.map((row, at) => (at < 7 ? `${row};1111222233` : `${day(at)};Shop;??;4444555566`)),
      ],
    };
    const chosen = {
      "an existing account": { account: { id: "a", currency: "EUR", holds: "money" as const } },
      "a new account": { account: null, newAccountHolds: "money" as const, chosenCurrency: "EUR" },
    };
    const cases = Object.keys(files).flatMap((file) =>
      Object.keys(chosen).map((to) => [file, to as keyof typeof chosen] as const),
    );
    it.each(cases)("%s: %s does not take the operations unasked", (file, to) => {
      const input = { uploadedOn: "2026-07-01", ...chosen[to] };
      const reading = readEngineFile(encode(files[file]!), input, { tables: { "1": COLUMNS } }, zlibUnzip);
      expect(asked(reading)).toContain("owner");
      expect(reading.blocks.every(({ owner }) => owner.basis === "open")).toBe(true);
    });
  });

  describe("ENG-05@engine FR 5, FR 11: a card whose rows are all unread is still a card of the file", () => {
    const UNREAD = "13.05.2026;Shop unread;??;;";
    const files: Record<string, readonly string[]> = {
      above: [HEADER, "Card: **** 1111;;;;", UNREAD, "Card: **** 2222;;;;", ...ops],
      between: [
        HEADER,
        "Card: **** 1111;;;;",
        ...ops.slice(0, 4),
        "Card: **** 2222;;;;",
        UNREAD,
        "Card: **** 1111;;;;",
        ...ops.slice(4),
      ],
      below: [HEADER, "Card: **** 1111;;;;", ...ops, "Card: **** 2222;;;;", UNREAD],
      "in a column": [
        "Date;Description;Amount;Card",
        ...rows.map((row, at) => (at < 7 ? `${row};**** 1111` : `${day(at)};Shop;??;**** 2222`)),
      ],
    };
    const chosen = {
      "an existing account": { account: { id: "a", currency: "EUR", holds: "money" as const } },
      "a new account": { account: null, newAccountHolds: "money" as const, chosenCurrency: "EUR" },
    };
    const readTo = (lines: readonly string[], to: keyof typeof chosen, split?: "one" | "several") => {
      const answers = { tables: { "1": COLUMNS }, ...(split && { accounts: { split } }) };
      return readEngineFile(encode(lines), { uploadedOn: "2026-07-01", ...chosen[to] }, answers, zlibUnzip);
    };
    const cases = Object.keys(files).flatMap((file) =>
      Object.keys(chosen).map((to) => [file, to as keyof typeof chosen] as const),
    );
    it.each(cases)("%s: %s does not take the operations unasked", (file, to) => {
      expect(asked(readTo(files[file]!, to))).toContain("accounts-split");
      const several = readTo(files[file]!, to, "several");
      expect(several.blocks.every(({ owner }) => owner.basis === "open")).toBe(true);
      const one = readTo(files[file]!, to, "one");
      expect(one.blocks.map(({ owner }) => owner.basis)).toEqual(["person"]);
    });

    it("the same card or account named again asks nothing", () => {
      const again = (...lines: readonly string[]) => [HEADER, ...lines, UNREAD, lines[0]!, ...ops];
      for (const lines of [
        again("Card: **** 1111;;;;"),
        again("Account: 7777888899;;;;", "Card: **** 1111;;;;"),
      ])
        expect(asked(readTo(lines, "an existing account"))).toEqual([]);
    });
  });

  it("ENG-05@engine FR 5: a decision stays on its account when a typed sum adds another", () => {
    const answered = (typed: boolean) =>
      read(three, "EUR", {
        tables: {
          "1": { ...COLUMNS, ...(typed && { debited: [{ record: 7, value: "-2.50" }] }) },
        },
        accounts: owners,
      });
    const ownerOfLast = (reading: ReturnType<typeof read>) => {
      const block = reading.tables[0]!.operations.at(-1)!.block;
      return reading.blocks.find(({ id }) => id === block)?.owner.value;
    };
    expect(ownerOfLast(answered(false))).toBe("other");
    expect(ownerOfLast(answered(true))).toBe("other");
  });

  it("ENG-05@engine FR 5: the one account left keeps the owner the person chose", () => {
    const lines = [
      HEADER,
      "Account: 1111222233;;;;",
      ...ops.slice(0, 4),
      "Account: 7777888899;;;;",
      ...ops.slice(4),
    ];
    const reading = read(lines, "EUR", {
      tables: { "1": COLUMNS },
      accounts: { split: "several", owners: { "0": "skip", "1": "other" } },
    });
    const { parsed } = statementOfEngine(parseStatement(encode(lines)), reading, "money");
    expect(parsed.events.events).toHaveLength(4);
    // Without the account fields every row goes to the account chosen at upload.
    expect(parsed.checks.accounts).toBeDefined();
    expect(parsed.events.events.every(({ account }) => account !== undefined)).toBe(true);
  });
});

describe("printed ends prove nothing beside money that is not read", () => {
  it("ENG-07@engine FR 2: a counter column «Paid units» beside «Points»", () => {
    const points = [5, 3, 9, 2, 8, 1, 7, 4];
    const lines = [
      "Opening balance;;900.00",
      "Closing balance;;939.00",
      "Date;Description;Paid units;Points",
      ...points.map((value, at) => `${day(at)};Shop;${140 + at};${value}`),
    ];
    const reading = read(lines, "EUR");
    expect(reading.status.status).toBe("unverified");
    expect(asked(reading)).toContain("amount");
  });

  it("ENG-07@engine FR 2: «EUR 540» in some rows beside a column named an amount", () => {
    const lines = [
      ...ENDS,
      "Date;Description;Amount;Note",
      ...rows.map((row, at) => `${row};${at === 1 || at === 4 ? "EUR 540" : "ok"}`),
    ];
    expect(read(lines, "EUR").status.status).toBe("unverified");
  });
});
