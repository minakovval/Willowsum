import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { fileRows } from "./apply.ts";
import { previousAccountsOf } from "./previous-accounts-of.ts";
import { PREVIOUS_FINGERPRINTS_MAX, PREVIOUS_SAMPLE, previousAccounts } from "./previous-accounts.ts";
import type { FilePlan } from "./review.ts";

/**
 * IMP-04@main-flows FR 3 («Зіставлення рахунків … з минулого імпорту цієї таблиці діють знову»; acceptance scenario 5
 * «Оновлена таблиця через місяць», #1761): a table with an account column imported before is told by its rows'
 * fingerprints, and each of its accounts gets the space account its rows went to last time. Synthetic rows.
 */
const CASH = "0b8a2f8e-5c1d-4b7a-9a3e-1f2d3c4b5a69";
const CARD = "5d1c7e00-2b3a-4c5d-8e9f-0a1b2c3d4e5f";
const EUR = "7e2d9c11-3a4b-4c6d-9e8f-1a2b3c4d5e6f";
const candidates = [
  { accountId: CASH, currency: "UAH" },
  { accountId: CARD, currency: "UAH" },
  { accountId: EUR, currency: "EUR" },
];

const event = (
  row: number,
  account: string,
  amount: string,
  over: Partial<StatementEvent> = {},
): StatementEvent => ({
  row,
  date: `2025-03-${String(row).padStart(2, "0")}`,
  valueDate: null,
  currency: "UAH",
  legs: [{ amount, currency: "UAH" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Synthetic row ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  account,
  ...over,
});

const checks = (keys: readonly string[], kind: "table" | "statement" = "table") =>
  ({
    currency: null,
    card: { kind },
    accounts: {
      source: "column",
      unassigned: 0,
      accounts: keys.map((key) => ({
        key,
        name: `Synthetic ${key}`,
        source: "column",
        currency: "UAH",
        period: null,
        rowCount: 1,
      })),
    },
  }) as unknown as StatementChecks;

/** The fingerprints the apply wrote for the rows of `key` into `accountId` (what the space holds after the first import). */
function written(events: readonly StatementEvent[], c: StatementChecks, key: string, accountId: string) {
  const plan: FilePlan = {
    fileId: "f",
    balance: null,
    excluded: [],
    flipped: [],
    forced: [],
    readings: [],
    dateOrder: null,
    accounts: [{ key, accountId }],
  };
  return fileRows(events, plan, { accountCurrency: "UAH", checks: c, accountId }).rows.map(
    (r) => r.sheetFingerprint!,
  );
}

/** The space: these fingerprints, each in its account; records what was asked. */
function space(held: ReadonlyMap<string, string>) {
  const asked: string[][] = [];
  return {
    asked,
    lookup: async (fps: readonly string[]) => {
      asked.push([...fps]);
      return new Map(fps.flatMap((fp) => (held.has(fp) ? [[fp, held.get(fp)!] as const] : [])));
    },
  };
}

const first = [
  event(1, "a0", "-10.00"),
  event(2, "a1", "-20.00"),
  event(3, "a0", "-30.00"),
  event(4, "a1", "-40.00"),
];

describe("IMP-04@main-flows FR 3: the accounts of the table's last import apply again", () => {
  it("IMP-04@main-flows FR 3: each account of the re-imported table gets the space account its rows went to last time", async () => {
    const c = checks(["a0", "a1"]);
    const held = new Map([
      ...written(first, c, "a0", CASH).map((fp) => [fp, CASH] as const),
      ...written(first, c, "a1", CARD).map((fp) => [fp, CARD] as const),
    ]);
    // The updated table: one amount changed, one row gone, one new — the known rows still tell the accounts.
    const updated = [
      event(1, "a0", "-11.11"),
      event(3, "a0", "-30.00"),
      event(4, "a1", "-40.00"),
      event(5, "a1", "-50.00"),
    ];
    const s = space(held);
    expect(await previousAccounts({ events: updated, checks: c, candidates, lookup: s.lookup })).toEqual([
      { key: "a0", accountId: CASH },
      { key: "a1", accountId: CARD },
    ]);
    // Only fingerprints are asked (no text, amount or date).
    expect(
      s.asked
        .flat()
        .every((fp) => /^s1:[0-9a-f]{10}:\d{8}:[0-9a-f]{10}:[0-9a-f]{10}:[0-9a-f]{10}:\d+$/.test(fp)),
    ).toBe(true);
  });

  it("IMP-04@main-flows FR 3: a new table, or a table whose rows are spread over two accounts, gets no earlier account", async () => {
    const c = checks(["a0", "a1"]);
    expect(
      await previousAccounts({ events: first, checks: c, candidates, lookup: space(new Map()).lookup }),
    ).toEqual([]);
    const a0 = written(first, c, "a0", CASH);
    const split = new Map([
      [a0[0]!, CASH],
      [written(first, c, "a0", CARD)[1]!, CARD],
    ]);
    expect(
      await previousAccounts({ events: first, checks: c, candidates, lookup: space(split).lookup }),
    ).toEqual([]);
  });

  it("IMP-04@main-flows FR 3: a bank statement, an account column with no accounts and a space with no accounts are not looked up", async () => {
    const none = space(new Map());
    expect(
      await previousAccounts({
        events: first,
        checks: checks(["a0"], "statement"),
        candidates,
        lookup: none.lookup,
      }),
    ).toEqual([]);
    expect(
      await previousAccounts({ events: first, checks: checks([]), candidates, lookup: none.lookup }),
    ).toEqual([]);
    expect(
      await previousAccounts({ events: first, checks: checks(["a0"]), candidates: [], lookup: none.lookup }),
    ).toEqual([]);
    expect(none.asked).toEqual([]);
  });

  it("IMP-04@main-flows FR 3: at most PREVIOUS_SAMPLE rows an account are asked, and never over PREVIOUS_FINGERPRINTS_MAX", async () => {
    const many = Array.from({ length: 40 }, (_, i) => event(i + 1, "a0", `-${i + 1}.00`));
    const s = space(new Map());
    await previousAccounts({ events: many, checks: checks(["a0"]), candidates, lookup: s.lookup });
    // Two UAH accounts take the UAH rows; the EUR account's currency gives these UAH rows nothing new to ask.
    expect(s.asked.flat().length).toBeLessThanOrEqual(PREVIOUS_SAMPLE * candidates.length);
    const wide = Array.from({ length: 6000 }, (_, i) => ({ accountId: `acc-${i}`, currency: "UAH" }));
    const t = space(new Map());
    await previousAccounts({ events: many, checks: checks(["a0"]), candidates: wide, lookup: t.lookup });
    expect(t.asked.flat().length).toBeLessThanOrEqual(PREVIOUS_FINGERPRINTS_MAX);
  });

  it("IMP-04@main-flows FR 3: an account the lookup answers that is not the space account the fingerprint was asked for is never an earlier account", async () => {
    const c = checks(["a0"]);
    const FOREIGN = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f";
    // A lookup that answers every asked fingerprint with an account outside the space's candidates (a defective or
    // cross-space read) must not bind the file's account to it.
    const foreign = async (fps: readonly string[]) => new Map(fps.map((fp) => [fp, FOREIGN] as const));
    expect(await previousAccounts({ events: first, checks: c, candidates, lookup: foreign })).toEqual([]);
  });

  it("IMP-04@main-flows FR 3: an updated table with its new rows on top still gets the account of its last import", async () => {
    const c = checks(["a0"]);
    const known = Array.from({ length: 20 }, (_, i) =>
      event(i + 1, "a0", `-${i + 1}.00`, { date: `2025-03-${String(20 - i).padStart(2, "0")}` }),
    );
    const held = new Map(written(known, c, "a0", CASH).map((fp) => [fp, CASH] as const));
    // A month later: more new rows than PREVIOUS_SAMPLE, written above the known ones (newest first).
    const fresh = Array.from({ length: PREVIOUS_SAMPLE + 2 }, (_, i) =>
      event(i + 1, "a0", `-${100 + i}.00`, { date: `2025-04-${String(20 - i).padStart(2, "0")}` }),
    );
    const updated = [...fresh, ...known.map((e, i) => ({ ...e, row: fresh.length + i + 1 }))];
    expect(
      await previousAccounts({ events: updated, checks: c, candidates, lookup: space(held).lookup }),
    ).toEqual([{ key: "a0", accountId: CASH }]);
  });

  it("IMP-04@main-flows FR 3: the updated table uploaded without its account column gets the account its rows went to last time (key own)", async () => {
    // The first import: a table with no account column, applied to the card account.
    const own = { currency: null, card: { kind: "table" } } as unknown as StatementChecks;
    const rows: StatementEvent[] = first.map((e) => {
      const { account, ...rest } = e;
      expect(account).toMatch(/^a\d$/);
      return rest;
    });
    const plan: FilePlan = {
      fileId: "f",
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
    };
    const held = new Map(
      fileRows(rows, plan, { accountCurrency: "UAH", checks: own, accountId: CARD }).rows.map(
        (r) => [r.sheetFingerprint!, CARD] as const,
      ),
    );
    // A month later: one amount changed, one row added.
    const updated = [...rows.slice(0, 3), { ...rows[3]!, legs: [{ amount: "-44.00", currency: "UAH" }] }];
    updated.push({ ...rows[0]!, row: 5, date: "2025-03-05", description: "Synthetic row 5" });
    expect(
      await previousAccounts({ events: updated, checks: own, candidates, lookup: space(held).lookup }),
    ).toEqual([{ key: OWN_ACCOUNT, accountId: CARD }]);
    // A new table without the column gets none.
    expect(
      await previousAccounts({ events: rows, checks: own, candidates, lookup: space(new Map()).lookup }),
    ).toEqual([]);
    // The checks keep `own` only for a file without an account column; a column's file keeps its own keys.
    expect(previousAccountsOf([{ key: OWN_ACCOUNT, accountId: CARD }], new Set([OWN_ACCOUNT]))).toEqual({
      previousAccounts: [{ key: OWN_ACCOUNT, accountId: CARD }],
    });
    expect(previousAccountsOf([{ key: OWN_ACCOUNT, accountId: CARD }], new Set(["a0"]))).toEqual({});
  });
});
