import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { AccountKind } from "../domain/index.ts";
import { accountView, type StoredAccount, type StoredSubaccount } from "./accounts.ts";
import { balanceHistory } from "./history.ts";

/**
 * GRID-02@PoC FR 16 (server part) on the use case with in-memory ports: the chart's line is the card's balance at each
 * date — the journal's, with a loan's carried interest (FIN-01 FR 26) and the card's sign — per currency, and its last
 * point is the card's balance today. Synthetic ids and amounts; the clock is the test's own.
 */
const TODAY = "2026-12-03";
const HH = "hh-1";

function stored(kind: AccountKind): StoredAccount {
  return {
    id: "acc-1",
    kind,
    name: "Синтетичний",
    openedOn: "2026-11-01",
    status: "active",
    closedOn: null,
    source: "manual",
    favourite: false,
    institutionName: null,
    institutionCountry: null,
    numberLast4: null,
    note: null,
    annualRate: null,
    depositOpenedOn: null,
    depositMaturesOn: null,
    cardExpiry: null,
  } as unknown as StoredAccount;
}

const sub = (currency: string, position: number): StoredSubaccount =>
  ({
    id: `sub-${currency}`,
    accountId: "acc-1",
    currency,
    position,
    ledgerAccountId: `led-${currency}`,
    balanceDate: "2026-11-01",
    statementBalance: null,
    statementBalanceOn: null,
  }) as unknown as StoredSubaccount;

/** The journal: by ledger account, the balance changes by date (the ledger's sign, a liability's debt positive). */
function journal(moves: Record<string, Record<string, string>>) {
  const at = (id: string, date: string) => {
    const currency = id.slice(4);
    let sum = Money.zero(currency);
    for (const [d, amount] of Object.entries(moves[id] ?? {}))
      if (d <= date) sum = sum.plus(Money.of(amount, currency));
    return sum;
  };
  return {
    balanceAt: async (_h: string, id: string, date: string) => at(id, date),
    balancesAt: async (_h: string, id: string, dates: readonly string[]) => dates.map((d) => at(id, d)),
    liveEntries: async () => [],
  };
}

function tx(kind: AccountKind, subs: StoredSubaccount[]) {
  return {
    account: async (h: string, id: string) => (h === HH && id === "acc-1" ? stored(kind) : null),
    subaccounts: async () => subs,
    owners: async () => [],
  };
}

const liabilities = { forAccount: async () => null };

describe("GRID-02@PoC FR 16: balance history use case", () => {
  it("GRID-02@PoC FR 16: each currency's line ends at the card's balance, in that currency, with the change", async () => {
    const ledger = journal({
      "led-EUR": { "2026-11-01": "1000.00", "2026-11-20": "-250.10", "2026-12-03": "-0.01" },
      "led-USD": { "2026-11-01": "75.00", "2026-11-25": "24.99" },
    });
    const t = tx("current", [sub("EUR", 0), sub("USD", 1)]);
    const deps = { ledger, liabilities, today: async () => TODAY };
    const history = await balanceHistory(deps, t, HH, "acc-1", "1m");
    const card = await accountView(deps, t, HH, "acc-1");
    expect(history!.currencies.map((c) => c.currency)).toEqual(["EUR", "USD"]);
    for (const [i, c] of history!.currencies.entries()) {
      expect(c.points.at(-1)!.date).toBe(TODAY);
      expect(c.points.at(-1)!.balance.equals(card!.currencies[i]!.balance)).toBe(true);
      expect(c.points.every((p) => p.balance.currency === c.currency)).toBe(true);
    }
    const eur = history!.currencies[0]!;
    expect(eur.points[0]).toMatchObject({ date: "2026-11-03" });
    expect(eur.points[0]!.balance.toDecimalString()).toBe("1000");
    expect(eur.points.find((p) => p.date === "2026-11-20")!.balance.toDecimalString()).toBe("749.9");
    expect(eur.points.at(-1)!.balance.toDecimalString()).toBe("749.89");
    expect(eur.change.toDecimalString()).toBe("-250.11");
    expect(history!.currencies[1]!.change.toDecimalString()).toBe("24.99");
  });

  it("GRID-02@PoC FR 16: a loan's line holds its carried interest and the card's sign; the last point is the card's debt", async () => {
    const ledger = journal({ "led-EUR": { "2026-11-01": "5000.00", "2026-11-15": "-800.00" } });
    const asked: (readonly string[])[] = [];
    const interestOn = (date: string) =>
      new Map(date >= "2026-11-15" ? [["led-EUR", Money.of("41.67", "EUR")] as const] : []);
    const loanInterest = {
      carried: async (_h: string, date: string) => interestOn(date),
      carriedAt: async (_h: string, dates: readonly string[]) => {
        asked.push(dates);
        return dates.map(interestOn);
      },
    };
    const t = tx("loan", [sub("EUR", 0)]);
    const deps = { ledger, liabilities, today: async () => TODAY, loanInterest };
    const history = await balanceHistory(deps, t, HH, "acc-1", "3m");
    const card = await accountView(deps, t, HH, "acc-1");
    const line = history!.currencies[0]!.points;
    expect(asked).toHaveLength(1);
    expect(line[0]).toMatchObject({ date: "2026-11-01" });
    expect(line[0]!.balance.toDecimalString()).toBe("-5000");
    expect(line.find((p) => p.date === "2026-11-15")!.balance.toDecimalString()).toBe("-4241.67");
    expect(line.at(-1)!.balance.equals(card!.currencies[0]!.balance)).toBe(true);
  });

  it("GRID-02@PoC FR 16: another space's or an unknown account has no history, as it has no card", async () => {
    const deps = { ledger: journal({}), today: async () => TODAY };
    const t = tx("current", [sub("EUR", 0)]);
    expect(await balanceHistory(deps, t, "hh-2", "acc-1", "3m")).toBeNull();
    expect(await balanceHistory(deps, t, HH, "acc-x", "3m")).toBeNull();
  });
});
