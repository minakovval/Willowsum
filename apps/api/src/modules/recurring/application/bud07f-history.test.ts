import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { AccountBreak } from "../domain/index.ts";
import { listProposals, type HistoryCharge, type ProposalDeps } from "./index.ts";

/** BUD-07@poc FR 1, FR 5, EC6–EC9: proposals found in history that ends long before today. Synthetic data. */
const TODAY = "2026-12-22";

interface Tx extends Omit<HistoryCharge, "counterparty"> {
  readonly counterparty: string | null;
}

let n = 0;
const tx = (
  accountId: string,
  date: string,
  counterparty: string | null,
  amount = "-9.99",
  currency = "EUR",
): Tx => ({ id: `t${String((n += 1)).padStart(4, "0")}`, accountId, date, amount, currency, counterparty });

/** A series of `counterparty` on the dates. */
const series = (accountId: string, counterparty: string, dates: string[], amount?: string, cur?: string) =>
  dates.map((d) => tx(accountId, d, counterparty, amount, cur));
/** Other spending of the account: every 10 days, so there is no break. */
function other(accountId: string, from: string, to: string): Tx[] {
  const out: Tx[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 10 * 86_400_000)
    out.push(tx(accountId, new Date(t).toISOString().slice(0, 10), null, "-1.00"));
  return out;
}

const newest = (a: Tx, b: Tx) => b.date.localeCompare(a.date);
const withParty = (all: readonly Tx[]) => all.filter((t): t is HistoryCharge => t.counterparty !== null);

/** The ports over a list of transactions, as module transactions reads them. */
function deps(all: readonly Tx[], today = TODAY, asked: unknown[] = []): ProposalDeps {
  return {
    history: {
      async charges(_h, q) {
        return withParty(all)
          .filter((t) => t.date >= q.from && t.date <= q.to)
          .sort(newest)
          .slice(0, q.limit);
      },
      async breaks(_h, q) {
        const out: AccountBreak[] = [];
        for (const accountId of new Set(all.map((t) => t.accountId))) {
          const days = [
            ...new Set(all.filter((t) => t.accountId === accountId && t.date <= q.to).map((t) => t.date)),
          ].sort();
          days.forEach((d, i) => {
            const next = days[i + 1] ?? null;
            const apart = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
            if (next === null || apart(d, next) >= q.gapDays)
              out.push({
                accountId,
                after: d,
                until: next,
                dense: i > 0 && apart(days[i - 1]!, d) < q.gapDays,
              });
          });
        }
        return out;
      },
      async chargesInWindows(_h, q) {
        asked.push(q);
        return withParty(all)
          .filter((t) =>
            q.windows.some((w) => w.accountId === t.accountId && t.date >= w.from && t.date <= w.to),
          )
          .sort(newest)
          .slice(0, q.limit);
      },
      hasTransactions: async (_h, q) => all.some((t) => t.date >= q.from && t.date <= q.to),
    },
    merchants: {
      async shownMerchants(_h, counterparties) {
        return new Map(counterparties.map((c) => [c, { id: `m-${c}`, name: c }]));
      },
    },
    accountKinds: async (_h, ids) => new Map(ids.map((id) => [id, id === "loan" ? "loan" : "current"])),
    today: async () => today,
  };
}

const QUARTER_END = ["2025-10-14", "2025-11-14", "2025-12-14"];
const stream = (account = "a1") => series(account, "Synth Stream", QUARTER_END);
const history = (account = "a1") => [...stream(account), ...other(account, "2025-01-05", "2025-12-31")];
const list = async (all: readonly Tx[], today = TODAY) => (await listProposals(deps(all, today), "h1")).items;
const brief = async (all: readonly Tx[], today = TODAY) =>
  (await list(all, today)).map((p) => [p.merchant.name, p.origin, p.lastDate]);

describe("BUD-07@poc FR 1, EC6: a series found in history that breaks off", () => {
  it("BUD-07@poc EC6: history ends 31 December 2025, read on 22 December 2026 — proposed as found in history", async () => {
    const [p, ...rest] = await list(history());
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      origin: "history",
      lastDate: "2025-12-14",
      dataEndsOn: "2025-12-31",
      nextDate: "2027-01-14",
      frequency: "month",
    });
    expect(p!.expectedAmount.equals(Money.of("9.99", "EUR"))).toBe(true);
  });

  it("BUD-07@poc FR 2: a fresh series is as before", async () => {
    expect(await brief(history(), "2026-01-02")).toEqual([["Synth Stream", "current", "2025-12-14"]]);
    expect((await list(history(), "2026-01-02"))[0]!.dataEndsOn).toBeNull();
  });

  it("BUD-07@poc EC3: a series that stopped while its account goes on is not proposed", async () => {
    const all = [
      ...series("a1", "Synth Gym", ["2025-07-10", "2025-08-10", "2025-09-10"]),
      ...other("a1", "2025-01-05", "2025-12-31"),
    ];
    expect(await brief(all)).toEqual([]);
    expect(await brief(all, "2026-01-02")).toEqual([]);
  });

  it("BUD-07@poc EC8: one account's history ended, another goes on", async () => {
    const all = [
      ...history("a1"),
      ...other("a2", "2025-01-05", "2026-12-20"),
      ...series("a2", "Synth Gym", ["2025-07-10", "2025-08-10", "2025-09-10"]),
    ];
    expect(await brief(all)).toEqual([["Synth Stream", "history", "2025-12-14"]]);
  });

  it("BUD-07@poc EC3, EC8: a series that moved to a live account and stopped there is not proposed", async () => {
    const all = [
      ...history("a1"),
      ...series("a2", "Synth Stream", ["2026-01-14", "2026-02-14", "2026-03-14"]),
      ...other("a2", "2025-01-05", "2026-12-20"),
    ];
    expect(await brief(all)).toEqual([]);
  });

  it("BUD-07@poc FR 4, EC6: a series in a currency no longer accepted today is not proposed", async () => {
    const all = series("a1", "Synth Rent", ["2022-08-14", "2022-09-14", "2022-10-14"], "-75.00", "HRK");
    expect(await brief([...all, ...other("a1", "2022-01-05", "2022-10-31")])).toEqual([]);
  });

  it("BUD-07@poc EC9: one transaction entered today does not hide the history", async () => {
    const all = [...history(), tx("a1", TODAY, "Synth Cafe", "-3.00")];
    expect(await brief(all)).toEqual([["Synth Stream", "history", "2025-12-14"]]);
    // The same transaction of the series' own merchant: one charge is no new series.
    expect(await brief([...history(), tx("a1", TODAY, "Synth Stream", "-1.00")])).toEqual([
      ["Synth Stream", "history", "2025-12-14"],
    ]);
  });

  it("BUD-07@poc FR 3: one merchant in two currencies — two series", async () => {
    const all = [...history(), ...series("a1", "Synth Stream", QUARTER_END, "-4.00", "GBP")];
    expect((await list(all)).map((p) => [p.expectedAmount.currency, p.origin])).toEqual(
      expect.arrayContaining([
        ["EUR", "history"],
        ["GBP", "history"],
      ]),
    );
  });

  it("BUD-07@poc EC7: a yearly series older than a year", async () => {
    const all = [
      ...series("a1", "Synth Domain", ["2024-12-02", "2025-12-02"], "-20.00"),
      ...other("a1", "2025-01-05", "2025-12-31"),
    ];
    expect((await list(all)).map((p) => [p.frequency, p.origin, p.nextDate])).toEqual([
      ["year", "history", "2027-12-02"],
    ]);
  });

  it("BUD-07@poc FR 4: a rejected series and a merchant that is a payment are not proposed from history", async () => {
    const all = history();
    const [p] = await list(all);
    const rejected = {
      merchantId: p!.merchant.id,
      type: p!.type,
      frequency: p!.frequency,
      variable: p!.variable,
      expected: p!.expectedAmount,
      transactionIds: p!.transactionIds,
    };
    const after = await listProposals(deps(all), "h1", { merchantIds: new Set(), rejections: [rejected] });
    expect(after.items).toEqual([]);
    const paid = await listProposals(deps(all), "h1", {
      merchantIds: new Set([p!.merchant.id]),
      rejections: [],
    });
    expect(paid.items).toEqual([]);
  });

  it("BUD-07@poc FR 4: nothing from a «Кредит» account", async () => {
    expect(await brief(history("loan"))).toEqual([]);
  });

  it("BUD-07@poc FR 2: a series that goes on again after the break is proposed once, as current", async () => {
    const all = [
      ...history(),
      ...series("a1", "Synth Stream", ["2026-10-14", "2026-11-14", "2026-12-14"]),
      ...other("a1", "2026-10-01", "2026-12-20"),
    ];
    expect(await brief(all)).toEqual([["Synth Stream", "current", "2026-12-14"]]);
  });
});

describe("BUD-07@poc FR 1: what is read and what cannot be searched", () => {
  it("BUD-07@poc FR 1: no second read while every account goes on", async () => {
    const asked: unknown[] = [];
    await listProposals(deps(history(), "2026-01-02", asked), "h1");
    expect(asked).toEqual([]);
    await listProposals(deps(history(), TODAY, asked), "h1");
    expect(asked).toEqual([
      { windows: [{ accountId: "a1", from: "2024-10-28", to: "2025-12-31" }], limit: 20_001 },
    ]);
  });

  it("BUD-07@poc FR 5: transactions without a counterparty — the search is not possible", async () => {
    const without = await listProposals(deps(other("a1", "2025-01-05", "2025-12-31")), "h1");
    expect(without).toMatchObject({ items: [], noCounterparty: true });
    expect((await listProposals(deps([]), "h1")).noCounterparty).toBe(false);
    expect((await listProposals(deps(history()), "h1")).noCounterparty).toBe(false);
  });
});
