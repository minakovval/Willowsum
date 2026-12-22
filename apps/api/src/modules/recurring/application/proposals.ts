import { Money } from "@willowsum/domain-kernel";
import {
  addDays,
  detectSeries,
  GAP_DAYS,
  historyWindows,
  interruption,
  isFresh,
  isPaymentCurrencyAccepted,
  isRejected,
  nextDate,
  scheduleAnchor,
  type AccountBreak,
  type Charge,
  type Frequency,
  type HistoryWindow,
  type RejectedSeries,
} from "../domain/index.ts";

/**
 * The proposals of regular payments (BUD-07@PoC FR 1–5, AC1, AC6; wave 2 row 25 — part a1): the series found each time
 * they are read, from the space's transactions as they are now — a transaction entered, changed, hidden or deleted is in
 * the next read at once (FR 5 «при відкритті екрана»). Nothing is stored by the analysis itself.
 */

/** FR 1: the days of transactions the analysis reads, today included. */
export const HISTORY_DAYS = 430;
/** The most transactions one analysis reads (newest first); `more` tells the window had older ones. */
export const HISTORY_MAX = 20_000;
/** The most breaks of the accounts' transactions one analysis reads (latest first). */
export const BREAKS_MAX = 2_000;

export interface HistoryCharge {
  readonly id: string;
  readonly accountId: string;
  readonly date: string;
  /** Signed in `currency`: minus — an expense. */
  readonly amount: string;
  readonly currency: string;
  readonly counterparty: string;
}

export interface ProposalDeps {
  /** Module transactions' `TransactionHistory`. */
  readonly history: {
    charges(
      householdId: string,
      query: { readonly from: string; readonly to: string; readonly limit: number },
    ): Promise<readonly HistoryCharge[]>;
    /** The breaks of each account's transactions up to `to`, latest first. */
    breaks(
      householdId: string,
      query: { readonly to: string; readonly gapDays: number; readonly limit: number },
    ): Promise<readonly AccountBreak[]>;
    /** As `charges`, each account within its own days; newest first. */
    chargesInWindows(
      householdId: string,
      query: { readonly windows: readonly HistoryWindow[]; readonly limit: number },
    ): Promise<readonly HistoryCharge[]>;
    /** Whether there is any transaction `charges` would read if it had a counterparty. */
    hasTransactions(
      householdId: string,
      query: { readonly from: string; readonly to: string },
    ): Promise<boolean>;
  };
  /** Module merchants' `MerchantDirectory`. */
  readonly merchants: {
    shownMerchants(
      householdId: string,
      counterparties: readonly string[],
    ): Promise<ReadonlyMap<string, { readonly id: string; readonly name: string }>>;
  };
  /** The kind of each account (module accounts' directory): FR 4 — no proposals from a «Кредит» account. */
  readonly accountKinds: (
    householdId: string,
    accountIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** «Сьогодні» of the space — `today(space)`, module household (ARC-03@PoC FR 7). */
  readonly today: (householdId: string) => Promise<string>;
}

export interface Proposal {
  /** The series' key: merchant, type, currency, frequency and its first charge. */
  readonly key: string;
  readonly merchant: { readonly id: string; readonly name: string };
  /** FR 6 «тип (витрата або дохід)». */
  readonly type: "expense" | "income";
  readonly frequency: Frequency;
  /** FR 3: «змінна». */
  readonly variable: boolean;
  /** FR 4 «очікувану суму»: positive, in the currency of the charges. */
  readonly expectedAmount: Money;
  /** FR 4 «дату»: the next date of the schedule anchored at the latest charge — on or after today, after that charge. */
  readonly nextDate: string;
  /** FR 6 «дата прив'язки»: the charge the schedule is counted from (the series' day of the month kept). */
  readonly anchorDate: string;
  readonly lastDate: string;
  /** The account of the latest charge («рахунок списання»). */
  readonly accountId: string;
  /** The charges of the series, oldest first. */
  readonly transactionIds: readonly string[];
  /** `history` — EC6: the series is old, but its account's transactions broke off where the next charge was due. */
  readonly origin: "current" | "history";
  /** For `history`, the day the account's transactions end; null for `current`. */
  readonly dataEndsOn: string | null;
}

export interface Proposals {
  readonly items: readonly Proposal[];
  /** A read had more transactions than one analysis takes; the oldest were left out. */
  readonly more: boolean;
  /** FR 5: there are transactions but none has a counterparty, so there is nothing to search. */
  readonly noCounterparty: boolean;
}

/** FR 4: a loan account («Кредит») — its payments are the account's monthly payment (FR 16), never a proposal. */
const LOAN = "loan";

/** FR 4: what the user has decided — the merchants that are regular payments, and the series rejected. */
export interface Decisions {
  readonly merchantIds: ReadonlySet<string>;
  readonly rejections: readonly RejectedSeries[];
}

const NONE: Decisions = { merchantIds: new Set(), rejections: [] };

/** A series found in one set of the charges, before the choice between current and history. */
interface Found {
  readonly proposal: Omit<Proposal, "origin" | "dataEndsOn">;
  readonly series: RejectedSeries;
}

/** FR 1–3: the series of the charges, without the merchants that are payments and the rejected series. */
function seriesOf(
  charges: readonly HistoryCharge[],
  merchants: ReadonlyMap<string, { readonly id: string; readonly name: string }>,
  decided: Decisions,
  today: string,
): Found[] {
  // FR 1: by merchant; a series is of one type and one currency.
  const groups = new Map<
    string,
    { merchant: { id: string; name: string }; type: Proposal["type"]; charges: HistoryCharge[] }
  >();
  for (const h of charges) {
    const merchant = merchants.get(h.counterparty);
    if (!merchant) continue;
    const type: Proposal["type"] = h.amount.startsWith("-") ? "expense" : "income";
    const key = `${merchant.id}:${type}:${h.currency}`;
    const group = groups.get(key) ?? { merchant, type, charges: [] as HistoryCharge[] };
    group.charges.push(h);
    groups.set(key, group);
  }

  const out: Found[] = [];
  for (const [groupKey, group] of groups) {
    if (decided.merchantIds.has(group.merchant.id)) continue;
    const byId = new Map(group.charges.map((h) => [h.id, h]));
    const input: Charge[] = group.charges.map((h) => ({
      id: h.id,
      date: h.date,
      amount: Money.of(h.amount.replace(/^-/, ""), h.currency),
    }));
    for (const series of detectSeries(input)) {
      const first = series.charges[0]!;
      const last = series.charges.at(-1)!;
      const found = {
        merchantId: group.merchant.id,
        type: group.type,
        frequency: series.frequency,
        variable: series.variable,
        expected: series.expected,
        transactionIds: series.charges.map((c) => c.id),
      };
      if (decided.rejections.some((r) => isRejected(found, r))) continue;
      const anchor = scheduleAnchor(
        series.charges.map((c) => c.date),
        series.frequency,
      );
      out.push({
        series: found,
        proposal: {
          key: `${groupKey}:${series.frequency}:${first.id}`,
          merchant: group.merchant,
          type: group.type,
          frequency: series.frequency,
          variable: series.variable,
          expectedAmount: series.expected,
          nextDate: nextDate(anchor, series.frequency, today > last.date ? today : addDays(last.date, 1)),
          anchorDate: anchor,
          lastDate: last.date,
          accountId: byId.get(last.id)!.accountId,
          transactionIds: found.transactionIds,
        },
      });
    }
  }
  return out;
}

const byName = (a: Proposal, b: Proposal) =>
  a.merchant.name.localeCompare(b.merchant.name, "uk") || a.key.localeCompare(b.key);

/**
 * FR 1–4: the proposals of the space. First the current ones, by next date, then merchant name, then key: FR 2, a series
 * whose latest charge is no older than one interval + 3 days. Then those found in history (EC6), the latest charge
 * first: an older series whose account's transactions broke off where the next charge was due, none in a currency no
 * longer accepted today. FR 4: none for a merchant that is a regular payment already, and none for a series rejected
 * («Не регулярний»).
 */
export async function listProposals(
  deps: ProposalDeps,
  householdId: string,
  decided: Decisions = NONE,
): Promise<Proposals> {
  const today = await deps.today(householdId);
  const from = addDays(today, -(HISTORY_DAYS - 1));
  const [recent, breaks] = await Promise.all([
    deps.history.charges(householdId, { from, to: today, limit: HISTORY_MAX + 1 }),
    deps.history.breaks(householdId, { to: today, gapDays: GAP_DAYS, limit: BREAKS_MAX }),
  ]);
  const windows = historyWindows(breaks, today, HISTORY_DAYS);
  const old =
    windows.length === 0
      ? []
      : await deps.history.chargesInWindows(householdId, { windows, limit: HISTORY_MAX + 1 });
  const more = recent.length > HISTORY_MAX || old.length > HISTORY_MAX;
  const sets = [old.slice(0, HISTORY_MAX), recent.slice(0, HISTORY_MAX)];
  const all = sets.flat();
  const kinds = await deps.accountKinds(householdId, [...new Set(all.map((h) => h.accountId))]);
  const merchants = await deps.merchants.shownMerchants(householdId, [
    ...new Set(all.filter((h) => kinds.get(h.accountId) !== LOAN).map((h) => h.counterparty)),
  ]);
  const [older, latest] = sets.map((set) =>
    seriesOf(
      set.filter((h) => kinds.get(h.accountId) !== LOAN),
      merchants,
      decided,
      today,
    ),
  ) as [Found[], Found[]];

  const fresh = (f: Found) => isFresh(f.proposal.lastDate, f.proposal.frequency, today);
  const current: Found[] = latest.filter(fresh);
  const kept = [...current];
  const found: Proposal[] = [];
  // The days before the break first: they hold a whole series where the days up to today hold only its end.
  // EC3, EC8: a series that went on later (on another account too) is judged by its later charges.
  const wentOn = (f: Found) =>
    latest.some((l) => l.proposal.lastDate > f.proposal.lastDate && isRejected(f.series, l.series));
  for (const f of [...older.filter((o) => !wentOn(o)), ...latest]) {
    if (fresh(f) || kept.some((k) => isRejected(f.series, k.series))) continue;
    const { lastDate, frequency, accountId, anchorDate, expectedAmount } = f.proposal;
    // «Ще діє» on a payment its own check refuses (a withdrawn currency) would never succeed.
    if (!isPaymentCurrencyAccepted(expectedAmount.currency, today, anchorDate)) continue;
    const gap = interruption(lastDate, frequency, accountId, breaks, today);
    if (!gap) continue;
    kept.push(f);
    const end = windows.find((w) => w.accountId === accountId)?.to;
    found.push({ ...f.proposal, origin: "history", dataEndsOn: end && end > gap.after ? end : gap.after });
  }

  const items: Proposal[] = [
    ...current
      .map((f): Proposal => ({ ...f.proposal, origin: "current", dataEndsOn: null }))
      .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || byName(a, b)),
    ...found.sort((a, b) => b.lastDate.localeCompare(a.lastDate) || byName(a, b)),
  ];
  const noCounterparty =
    recent.length === 0 &&
    old.length === 0 &&
    (await deps.history.hasTransactions(householdId, {
      from: [from, ...windows.map((w) => w.from)].sort()[0]!,
      to: today,
    }));
  return { items, more, noCounterparty };
}
