/**
 * #2528: what the person's import writes where an amount or fee column names another money than the account's —
 * the old reading (parse, then the account's currency) and the new engine's rows under the same rules. Synthetic data.
 */
import { describe, expect, it } from "vitest";
import { isolatedStatementParser, statementOfEngine } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { fileRows } from "./apply.ts";
import type { Decided, FileReview } from "./review.ts";

const review = {
  batchFileId: "f",
  accountId: null,
  accountCurrency: null,
  checks: {},
} as unknown as FileReview;
const chosen = {
  slot: "account-currency:f:own",
  fileId: "f",
  decision: { kind: "account-currency", fileId: "f", account: "own", currency: "UAH", multiCurrency: false },
  decidedBy: "u",
  decidedAt: new Date(0),
} as Decided;

/** What the rows write into an account in UAH: the sum, or why the row is a question. */
async function written(lines: string[], decisions: Decided[] = []) {
  const parsed = await isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { today: "2026-12-22", account: { currencies: ["UAH"], multiCurrency: false } },
  );
  const events = eventsInAccountCurrency(parsed.events.events, review, decisions, parsed.analysis);
  const out = fileRows(
    events,
    {
      fileId: "f",
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
    },
    { accountCurrency: "UAH", checks: {} as FileReview["checks"], accountId: null },
  );
  return events.map((e) => {
    const row = out.rows.find((r) => r.row === e.row);
    return row
      ? `${row.amount.amount.toFixed(2)} ${row.amount.currency}`
      : out.issues.find((i) => i.row === e.row)?.issue;
  });
}

describe("IMP-02@PoC FR 9, FR 5: a column named in another money", () => {
  const pair = [
    "Date,Description,Debit (UAH),Credit (USD)",
    "2026-05-01,shop,5.00,",
    "2026-05-02,pay,,7.00",
    "2026-05-03,cafe,3.00,",
  ];

  it("IMP-02@PoC FR 9: the old reading asks of the sum under «Credit (USD)», chosen UAH or not", async () => {
    for (const decisions of [[], [chosen]]) expect((await written(pair, decisions))[1]).toBe("currency");
  });

  it("IMP-02@PoC FR 9: a side named by a sign, a withdrawn code or in capitals is named too", async () => {
    for (const header of [
      "Debit (UAH),Credit (€)",
      "Debit (UAH),Credit ($)",
      "Debit (UAH),Credit (BGN)",
      "DEBIT UAH,CREDIT USD",
    ]) {
      const lines = [`Date,Description,${header}`, ...pair.slice(1)];
      for (const decisions of [[], [chosen]]) {
        expect([header, (await written(lines, decisions))[1]]).toEqual([header, "currency"]);
      }
    }
  });

  it("IMP-02@PoC FR 5: «FEE EUR» is never taken off a sum in UAH: the row is a question", async () => {
    const rows = [
      "Date,Description,Amount,FEE EUR,Currency",
      "2026-05-01,shop,-50.00,1.00,UAH",
      "2026-05-02,pay,70.00,,UAH",
      "2026-05-03,cafe,-30.00,1.00,UAH",
    ];
    expect(await written(rows)).toEqual(["currency", "70.00 UAH", "currency"]);
  });

  it("IMP-02@PoC FR 9: the new engine's row stays a question with both currencies, under a chosen one too", async () => {
    const table = {
      roles: { amount: { out: 2, in: 3 }, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
      currency: { kind: "one", code: "UAH" },
    } as const;
    const bytes = new TextEncoder().encode(pair.join("\n"));
    const reading = await isolatedStatementParser().readEngine(
      () => Promise.resolve(bytes),
      { uploadedOn: "2026-07-01", account: { id: "a", currency: "UAH", holds: "money" } },
      { accounts: { owners: { "0": "a" } }, tables: { "1": table } },
    );
    const old = { events: { events: [] }, checks: { flags: [] } } as never;
    const [, credit] = statementOfEngine(old, reading, "money", true, "UAH").parsed.events.events;
    expect(credit).toMatchObject({
      currency: null,
      currencyAbsent: true,
      currencyMark: { text: "UAH", candidates: ["USD", "UAH"] },
    });
    const decided = { ...review, checks: { engine: {} } } as unknown as FileReview;
    for (const decisions of [[], [chosen]]) {
      const [event] = eventsInAccountCurrency([credit!], decided, decisions, { columns: [] } as never);
      expect([event!.currency, event!.currencyAbsent, event!.currencyMark?.candidates]).toEqual([
        null,
        true,
        ["USD", "UAH"],
      ]);
    }
  });

  it("IMP-02@PoC FR 9: a chosen currency settles no such row where the old reading misses the column's name", async () => {
    const table = {
      roles: { amount: { out: 2, in: 3 }, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
      currency: { kind: "one", code: "UAH" },
    } as const;
    for (const header of ["Debit (UAH),Incoming (USD)", "Debit UAH,USD Credit"]) {
      const bytes = new TextEncoder().encode(
        [`Date,Description,${header}`, ...pair.slice(1)].join("\n") + "\n",
      );
      const parser = isolatedStatementParser();
      const old = await parser.parse(
        bytes,
        {},
        { today: "2026-12-22", account: { currencies: ["UAH"], multiCurrency: false } },
      );
      const reading = await parser.readEngine(
        () => Promise.resolve(bytes),
        { uploadedOn: "2026-07-01", account: { id: "a", currency: "UAH", holds: "money" } },
        { accounts: { owners: { "0": "a" } }, tables: { "1": table } },
      );
      const { parsed } = statementOfEngine(old, reading, "money", true, "UAH");
      const engine = { ...review, checks: { engine: {} } } as unknown as FileReview;
      const events = eventsInAccountCurrency(parsed.events.events, engine, [chosen], parsed.analysis);
      expect(events.map((e) => [e.legs[0]?.amount, e.currency])).toEqual([
        ["-5", "UAH"],
        ["7", null],
        ["-3", "UAH"],
      ]);
    }
  });
});
