import type { StatementEvent } from "../../file-parsers/index.ts";
import type { FileChecks } from "./account-balances.ts";
import { severalOf } from "./account-currency.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { underFill } from "./fill-amount.ts";
import { checkDecision, DecisionRefused, slotOf, type Decided, type FileReview } from "./review.ts";
import { rowFacts } from "./typed-fields.ts";

/**
 * Of a file the new engine read: the same closing balance, off by the same differences — of every currency and, for a
 * file of several accounts, of every account. The old engine's stay as they are.
 */
export function sameMismatch({ checks: before }: FileReview, { checks: after }: FileReview): boolean {
  if (!before.engine && !after.engine) return true;
  const first = ({ flags }: FileReview["checks"]) =>
    flags.find(({ code }) => code === "checksum-mismatch")?.difference ?? null;
  const accounts = (checks: FileReview["checks"]) =>
    ((checks as FileChecks).accountBalances ?? [])
      .filter((b) => b.status === "mismatch")
      .map((b) => [b.key, b.difference, b.row, b.breaks]);
  const of = (checks: FileReview["checks"]) =>
    JSON.stringify([checks.bounds.closing, checks.bounds.currency, first(checks), accounts(checks)]);
  if (of(before) !== of(after)) return false;
  const was = before.engine?.mismatches;
  const now = after.engine?.mismatches;
  // A choice saved on checks without the list was made on the first difference alone: it holds while that is the only one.
  if (!was || !now) return (was ?? now ?? []).length <= 1;
  const all = (list: typeof was) => JSON.stringify(list.map((m) => [m.group, m.currency, m.kind, m.value]));
  return all(was) === all(now);
}

/**
 * ENG-05@engine FR 10, AC 10: what the parse job keeps of a file's decisions when the new engine reads it again. The same
 * bytes number the records alike, so a row's decision goes by its number, kept only if the new checks still take it.
 * A draft read before a workbook of several sheets was numbered as the original view shows it named other rows by the
 * same numbers: its decisions about rows are lost, never moved to another operation.
 * What was said of the account (its repeats, its balance, that it is the right one) is asked of another anew. `held` —
 * slots the caller keeps itself. When only one of the two readings is the new engine's, their records are numbered
 * differently: nothing is carried and every decision is lost, for the audit.
 */
export function carryReread(
  before: FileReview,
  after: FileReview,
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  events: readonly StatementEvent[],
  held: ReadonlySet<string>,
): { readonly carried: readonly Decided[]; readonly lost: readonly Decided[] } {
  const carried: Decided[] = [];
  const lost: Decided[] = [];
  if (!before.checks.engine && !after.checks.engine) return { carried, lost };
  if (!before.checks.engine || !after.checks.engine)
    return {
      carried,
      lost: decisions.filter(
        (d) => (d.fileId === null || d.fileId === after.batchFileId) && !held.has(d.slot) && !takenBack(d),
      ),
    };
  const fileId = after.batchFileId;
  const renumbered = before.checks.engine.numbering !== after.checks.engine.numbering;
  const rows = new Map(events.map((e) => [e.row, rowFacts(e)]));
  const files = new Map([...reviews, after].map((r) => [r.batchFileId, r]));
  // A listed account is told by its key, and is the same one only while its name, days, currency and first row are.
  const listed = ({ checks }: FileReview, key: string) => {
    const one = checks.accounts?.accounts.find((a) => a.key === key);
    return one && JSON.stringify([one.name, one.period, one.currency, one.firstRow]);
  };
  const same = (key: string) => {
    const one = listed(before, key);
    return one !== undefined && one === listed(after, key);
  };
  const several = severalOf(decisions.map((d) => d.decision));
  // The choice of a column first: the directions it leaves unconfirmed are rows other decisions name.
  const ordered = [...decisions].sort(
    (a, b) => Number(b.decision.kind === "fill-amount") - Number(a.decision.kind === "fill-amount"),
  );
  let under: ReadonlyMap<string, FileReview> | undefined;
  for (const d of ordered) {
    const stored = d.decision;
    if ((d.fileId !== null && d.fileId !== fileId) || held.has(d.slot)) continue;
    // Rows are looked at anew (ENG-07@engine FR 14), `recordChecks` keeps an own account's, a taken-back choice is nothing.
    if (stored.kind === "rows-reviewed") continue;
    const own = "account" in stored && stored.account === OWN_ACCOUNT;
    if (own && !after.checks.accounts) continue;
    if (takenBack(d)) continue;
    try {
      const gone = "row" in stored && (renumbered || !rows.has(stored.row));
      const stale =
        stored.kind === "account" ||
        ("account" in stored && !same(stored.account)) ||
        (stored.kind === "file-account" && stored.into !== undefined && !same(stored.into)) ||
        (stored.kind === "row" && stored.action === "import-anyway") ||
        (stored.kind === "balance" && !(before.accountId === after.accountId && sameMismatch(before, after)));
      if (gone || stale) throw new DecisionRefused("NOT_IN_CHECKS", 0);
      const decision = checkDecision(
        stored,
        // Once for the rest: the choices of a column are carried by then.
        stored.kind === "fill-amount"
          ? files
          : (under ??= new Map([...files].map(([id, r]) => [id, underFill(r, carried)]))),
        0,
        undefined,
        new Set(),
        several,
        new Map([[fileId, rows]]),
      );
      carried.push({
        ...d,
        slot: slotOf(stored),
        decision: { ...decision, ...serverNotes(stored) } as Decided["decision"],
      });
    } catch (error) {
      if (!(error instanceof DecisionRefused)) throw error;
      lost.push(d);
    }
  }
  return { carried, lost };
}

/** #2379: `checkDecision` takes no server's note from its input, so a carried decision gets its notes back. */
export function serverNotes(stored: Decided["decision"]) {
  if (stored.kind !== "file-account") return {};
  return {
    ...(stored.heldCurrency !== undefined && { heldCurrency: stored.heldCurrency }),
    ...(stored.regrouped && { regrouped: true as const }),
  };
}

/** Typed fields or a choice of a column taken back: nothing of the person's is left to lose. */
function takenBack({ decision: d }: Decided): boolean {
  return (d.kind === "row-fields" && d.fields === null) || (d.kind === "fill-amount" && d.column === null);
}

/** For the audit: the decisions of `before` that are not in `after`, counted by kind alone. */
export function removedByKind(before: readonly Decided[], after: readonly Decided[]): readonly Decided[] {
  const left = new Map<string, number>();
  for (const { decision } of after) left.set(decision.kind, (left.get(decision.kind) ?? 0) + 1);
  return before.filter((d) => {
    if (takenBack(d)) return false;
    const spare = left.get(d.decision.kind) ?? 0;
    left.set(d.decision.kind, spare - 1);
    return spare <= 0;
  });
}

/** The audit's change for decisions removed by a new reading: kinds and counts, never a value; none — no change. */
export function lostChanges(lost: readonly Decided[]) {
  return lost.length > 0 ? [{ field: "files.decisions.lost", before: null, after: countedByKind(lost) }] : [];
}

/** For the audit: kinds and counts only («row:2,balance:1»). */
export function countedByKind(lost: readonly Decided[]): string {
  const counts = new Map<string, number>();
  for (const { decision } of lost) counts.set(decision.kind, (counts.get(decision.kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${kind}:${n}`).join(",");
}
