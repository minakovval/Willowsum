import { describe, expect, it } from "vitest";
import { parseStatement } from "../src/modules/file-parsers/application/parse-statement.ts";
import type { StatementOptions } from "../src/modules/file-parsers/index.ts";
import { fileRows } from "../src/modules/import-sessions/application/apply.ts";

/**
 * Security review of #2344, from the file to the rows the apply writes: a currency the file prints for the card is never
 * written as another one. Every name, amount and date is invented.
 */
const PLAN = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const event = {
  row: 1,
  date: "2026-03-01",
  valueDate: null,
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: "a",
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
};
const written = (lines: readonly string[], account: string, parsedWith: string | null = account) => {
  const p = parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, {
    ...(parsedWith === null ? {} : { account: { currencies: [parsedWith], multiCurrency: false } }),
  } as StatementOptions);
  const out = fileRows(p.events.events, PLAN, { accountCurrency: account, checks: p.checks });
  return {
    rows: out.rows.map((r) => [r.amount.amount.toFixed(2), r.amount.currency]),
    issues: out.issues.map((i) => i.issue),
  };
};
const HEAD = "Date,Description,Card amount,Card currency,Original amount,Original currency";
const EQUAL_EUR = [
  "2026-03-01,a,-10.00,,-10.00,EUR",
  "2026-03-02,b,-20.00,,-20.00,EUR",
  "2026-03-03,c,-30.00,,-30.00,EUR",
];

describe("IMP-02@main-flows FR 1: a printed card currency is written as printed", () => {
  it("IMP-02@main-flows FR 1: two codes in a sparse column beside three equal rows stay their rows'", () => {
    const lines = [
      HEAD,
      ...EQUAL_EUR,
      "2026-03-04,d,-500.00,UAH,-12.00,USD",
      "2026-03-05,e,-40.00,USD,-33.00,CHF",
    ];
    expect(written(lines, "EUR").rows).toEqual([
      ["-10.00", "EUR"],
      ["-20.00", "EUR"],
      ["-30.00", "EUR"],
      ["-500.00", "UAH"],
      ["-40.00", "USD"],
    ]);
  });

  it("IMP-02@main-flows FR 1: one code of a sparse column against the equal rows — every row is asked", () => {
    const lines = [HEAD, ...EQUAL_EUR, "2026-03-04,d,-500.00,UAH,-12.00,USD"];
    expect(written(lines, "EUR")).toEqual({ rows: [], issues: Array(4).fill("currency") });
  });

  // The account may be chosen after the parse, which then knew none.
  it.each([["EUR"], [null]])(
    "IMP-02@main-flows FR 1: a code printed on half of the rows — asked for another account, written for its own (parsed with %s)",
    (parsedWith) => {
      const lines = [HEAD, "2026-03-01,a,-112.50,UAH,-112.50,UAH", "2026-03-02,b,-162.50,,-162.50,UAH"];
      expect(written(lines, "EUR", parsedWith)).toEqual({ rows: [], issues: ["currency", "currency"] });
      expect(written(lines, "UAH", parsedWith === null ? null : "UAH").rows).toEqual([
        ["-112.50", "UAH"],
        ["-162.50", "UAH"],
      ]);
    },
  );

  it("IMP-02@main-flows FR 1: a header's code against a row's — refused for a decision, not the account's currency", () => {
    const lines = [
      "Date,Description,Billing amount (EUR),Billing currency,Transaction amount,Transaction currency",
      "2026-03-01,a,-10.00,USD,-11.00,CHF",
      "2026-03-02,b,-20.00,,-22.00,CHF",
    ];
    expect(written(lines, "UAH")).toEqual({ rows: [], issues: ["currency", "currency"] });
  });

  // prettier-ignore
  it.each([
    ["oldest first", ["-10.00,,-10.00,EUR,90.00", "-20.00,,-20.00,EUR,70.00", "-30.00,,-30.00,EUR,40.00", "-5.00,UAH,-6.00,USD,35.00", "-1.00,USD,-2.00,CHF,34.00"], 3],
    ["newest first", ["-1.00,USD,-2.00,CHF,34.00", "-5.00,UAH,-6.00,USD,35.00", "-30.00,,-30.00,EUR,40.00", "-20.00,,-20.00,EUR,70.00", "-10.00,,-10.00,EUR,90.00"], 1],
  ] as const)(
    "IMP-02@main-flows FR 1: balances that move by the card amount prove the account's currency — %s",
    (_, rows, at) => {
      const lines = [`${HEAD},Balance`, ...rows.map((r, i) => `2026-03-0${i + 1},s${i},${r}`)];
      expect(written(lines, "EUR").rows[at]).toEqual(["-5.00", "EUR"]);
      const broken = lines.map((l) => l.replace(",35.00", ",7777.00"));
      expect(written(broken, "EUR").rows[at]).toEqual(["-5.00", "UAH"]);
    },
  );
});

describe("IMP-02@main-flows FR 1: what the apply does with a row whose account's currency is not told", () => {
  // The first row prints no card amount: its amount and currency are the operation's.
  const lines = [HEAD, "2026-03-01,a,,,-12.00,USD", "2026-03-02,b,-40.00,,-41.00,CHF"];

  it("IMP-02@main-flows FR 1: an operation's amount is written only into an account of its currency", () => {
    expect(written(lines, "EUR", null)).toEqual({ rows: [["-40.00", "EUR"]], issues: ["currency"] });
    expect(written(lines, "USD", null).rows).toEqual([
      ["-12.00", "USD"],
      ["-40.00", "USD"],
    ]);
  });

  it("IMP-02@main-flows FR 1: a failed row is not read in another account's currency either", () => {
    const failed = { bankStatus: "failed", currency: null, legs: [{ amount: "-5.00", currency: null }] };
    const read = (over: object, account: string) =>
      fileRows([{ ...event, ...failed, ...over }] as unknown as Parameters<typeof fileRows>[0], PLAN, {
        accountCurrency: account,
        checks: {} as never,
      }).failedRows.length;
    expect(read({}, "EUR")).toBe(1);
    expect(read({ currencyAbsent: true }, "EUR")).toBe(0);
    expect(read({ currencyNamed: "UAH" }, "EUR")).toBe(0);
    expect(read({ currencyNamed: "UAH" }, "UAH")).toBe(1);
  });
});

describe("IMP-02@main-flows FR 1: «Сумма платежа» is the card's amount like any other", () => {
  const head = "Date,Description,Сумма платежа,Сумма операции,Валюта операции";

  it("IMP-02@main-flows FR 1: three equal rows tell the currency, whatever account was chosen", () => {
    const lines = [head, ...[1, 2, 3].map((d) => `2026-03-0${d},s${d},-1${d}8.50,-1${d}8.50,UAH`)];
    expect(written(lines, "EUR").rows.map((r) => r[1])).toEqual(["UAH", "UAH", "UAH"]);
  });

  it("IMP-02@main-flows FR 1: fewer equal rows in another currency than the account's are asked", () => {
    const lines = [head, "2026-03-01,a,-8.50,-8.50,UAH", "2026-03-02,b,-9.50,-9.50,UAH"];
    expect(written(lines, "EUR")).toEqual({ rows: [], issues: ["currency", "currency"] });
    expect(written(lines, "UAH").rows.map((r) => r[1])).toEqual(["UAH", "UAH"]);
  });
});
