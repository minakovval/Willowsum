import { Decimal, type Money } from "@willowsum/domain-kernel";
import { PlanTooLargeError } from "./import-plan.ts";
import { MATCH_WINDOW_DAYS } from "./matching.ts";

/**
 * The merge of a bank statement with the user's table or a manual record (IMP-04@main-flows FR 5–7; FIN-03@main-flows
 * FR 3–5), pure. A merge is one transaction from several sources. Whatever order the files are imported in, a pair is
 * found the same way: `pairSides` takes every side that can pair — the transactions already in the account and the rows
 * of the files being imported — and the result does not depend on their order.
 *
 * Automatic only with high confidence, the description not compared (FR 6): all four —
 *   the same account; the same amount and currency (a split one: the sum of its parts); the date ±3 days (inclusive);
 *   the candidate is the only one from both sides.
 * Any other pair is doubtful (FR 7): a date beyond ±3 days (up to `DOUBT_WINDOW_DAYS`), another amount within
 * `AMOUNT_DOUBT_SHARE` of the larger one, several candidates, a refund in place of a purchase (the opposite sign), or a
 * transfer. A doubtful pair never merges by itself; its default is «Обидві» (both stay, a mark «Можливий дубль»).
 * Two statement rows never pair here (the key of the row and «Можливий дубль» judge them), nor two table rows.
 */

/** FR 7: a candidate beyond ±3 days is still shown, up to this many days away. */
export const DOUBT_WINDOW_DAYS = 7;
/** FR 7: another amount is a doubtful pair when it differs by at most this share of the larger absolute amount. */
export const AMOUNT_DOUBT_SHARE = "0.1";
/** The most side comparisons one merge plan makes (sides within `DOUBT_WINDOW_DAYS` of each other); more — refused. */
export const MERGE_WORK_MAX = 20_000_000;
/** The most doubtful pairs one merge plan answers; more — refused (`PlanTooLargeError`, the file is split). */
export const MERGE_DOUBTFUL_MAX = 10_000;

export type MergeKind = "statement" | "table" | "manual";

export interface MergeSide {
  /** The transaction id, or `row:<file>:<n>` for a row of a file being imported. */
  readonly id: string;
  readonly accountId: string;
  /** Signed; for a split transaction the sum of its parts. */
  readonly amount: Money;
  readonly date: string;
  /** Its sources: a merged transaction has several and takes no further partner. */
  readonly sources: readonly MergeKind[];
  /** A side of a transfer between own accounts. */
  readonly transfer?: boolean;
  /** The row is being imported now (not yet a transaction). */
  readonly incoming?: boolean;
}

export type DoubtReason = "date" | "amount" | "ambiguous" | "refund" | "transfer";

export interface MergePair {
  readonly first: string;
  readonly second: string;
}

export interface DoubtfulPair extends MergePair {
  readonly reason: DoubtReason;
  /** `amount`: the second's amount minus the first's, in the currency of both. */
  readonly amountDifference?: Money;
  /** Both stay unless the person says «Одну» (FR 7). */
  readonly defaultKeep: "both";
}

export interface MergePlan {
  readonly auto: readonly MergePair[];
  readonly doubtful: readonly DoubtfulPair[];
  /** Incoming sides with no partner at all: «Нові без пари». */
  readonly unpaired: readonly string[];
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const gap = (a: MergeSide, b: MergeSide) => Math.abs(dayNumber(a.date) - dayNumber(b.date));

/** Can the two sides be one operation from different sources. */
export function canPair(a: MergeSide, b: MergeSide): boolean {
  if (a.id === b.id || a.accountId !== b.accountId) return false;
  if (a.amount.currency !== b.amount.currency) return false;
  if (a.sources.length !== 1 || b.sources.length !== 1) return false;
  return a.sources[0] !== b.sources[0];
}

const exact = (a: MergeSide, b: MergeSide) =>
  canPair(a, b) &&
  a.amount.amount.equals(b.amount.amount) &&
  gap(a, b) <= MATCH_WINDOW_DAYS &&
  !a.transfer &&
  !b.transfer;

function doubt(a: MergeSide, b: MergeSide): Pick<DoubtfulPair, "reason" | "amountDifference"> | null {
  if (!canPair(a, b)) return null;
  const same = a.amount.amount.equals(b.amount.amount);
  const days = gap(a, b);
  if (same && days <= MATCH_WINDOW_DAYS) return a.transfer || b.transfer ? { reason: "transfer" } : null;
  if (same && days <= DOUBT_WINDOW_DAYS) return { reason: "date" };
  if (days > MATCH_WINDOW_DAYS) return null;
  const x = a.amount.amount;
  const y = b.amount.amount;
  if (x.isNegative() !== y.isNegative() && x.abs().equals(y.abs()) && !x.isZero())
    return { reason: "refund" };
  if (x.isNegative() !== y.isNegative()) return null;
  const larger = Decimal.max(x.abs(), y.abs());
  const diff = y.minus(x);
  if (diff.abs().lte(larger.times(AMOUNT_DOUBT_SHARE)))
    return { reason: "amount", amountDifference: b.amount.minus(a.amount) };
  return null;
}

export function pairSides(sides: readonly MergeSide[]): MergePlan {
  const ordered = [...sides].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Only sides within DOUBT_WINDOW_DAYS of each other can be exact or doubtful: scan a date-sorted window, bounded.
  const dated = ordered.filter((s) => Number.isFinite(dayNumber(s.date)));
  dated.sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
  const days = dated.map((s) => dayNumber(s.date));
  let work = 0;
  const near = (a: MergeSide, within: number): MergeSide[] => {
    const d = dayNumber(a.date);
    if (!Number.isFinite(d)) return [];
    let lo = 0;
    let hi = days.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (days[mid]! < d - within) lo = mid + 1;
      else hi = mid;
    }
    const found: MergeSide[] = [];
    for (let i = lo; i < dated.length && days[i]! <= d + within; i++) {
      if (++work > MERGE_WORK_MAX) throw new PlanTooLargeError();
      found.push(dated[i]!);
    }
    return found;
  };
  const exactOf = new Map<string, MergeSide[]>();
  // A side with several exact candidates makes every one of its pairs doubtful («ambiguous»), so the doubtful bound is
  // checked while the candidates are found: a plan that will be refused stops before the pairs of every side are scored.
  let ambiguousPairs = 0;
  for (const a of ordered) {
    const mine = near(a, MATCH_WINDOW_DAYS).filter((b) => exact(a, b));
    exactOf.set(a.id, mine);
    if (mine.length > 1) {
      for (const b of mine) if (a.id < b.id && (a.incoming || b.incoming)) ambiguousPairs++;
      if (ambiguousPairs > MERGE_DOUBTFUL_MAX) throw new PlanTooLargeError();
    }
  }
  const auto: MergePair[] = [];
  const paired = new Set<string>();
  for (const a of ordered) {
    const mine = exactOf.get(a.id) ?? [];
    const [b] = mine;
    if (mine.length !== 1 || !b) continue;
    const theirs = exactOf.get(b.id) ?? [];
    if (theirs.length !== 1 || a.id > b.id) continue;
    if (!a.incoming && !b.incoming) continue;
    auto.push({ first: a.id, second: b.id });
    paired.add(a.id).add(b.id);
  }
  const doubtful: DoubtfulPair[] = [];
  const touched = new Set<string>(paired);
  for (const a of ordered) {
    if (paired.has(a.id)) continue;
    for (const b of near(a, DOUBT_WINDOW_DAYS)) {
      if (a.id >= b.id || paired.has(b.id)) continue;
      if (!a.incoming && !b.incoming) continue;
      const many = (exactOf.get(a.id)?.length ?? 0) > 1 || (exactOf.get(b.id)?.length ?? 0) > 1;
      const found = exact(a, b) ? (many ? { reason: "ambiguous" as const } : null) : doubt(a, b);
      if (!found) continue;
      if (doubtful.length >= MERGE_DOUBTFUL_MAX) throw new PlanTooLargeError();
      doubtful.push({ first: a.id, second: b.id, defaultKeep: "both", ...found });
      touched.add(a.id).add(b.id);
    }
  }
  // The order of the full scan: by the first side, then the second.
  doubtful.sort((x, y) =>
    x.first < y.first ? -1 : x.first > y.first ? 1 : x.second < y.second ? -1 : x.second > y.second ? 1 : 0,
  );
  return {
    auto,
    doubtful,
    unpaired: ordered.filter((s) => s.incoming && !touched.has(s.id)).map((s) => s.id),
  };
}
