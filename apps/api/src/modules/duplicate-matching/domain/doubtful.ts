import { pairSides, type MergeKind, type MergeSide } from "./bank-merge.ts";
import {
  isSheetOnly,
  PlanTooLargeError,
  type IncomingRow,
  type KnownTransaction,
  type RowOutcome,
} from "./import-plan.ts";

/**
 * IMP-04@main-flows FR 7, AC12, pure: of the rows of a statement file that are written as new transactions, those that
 * form a doubtful pair with a transaction of the account the statement does not stand for — a table's, or a manual one
 * (a date beyond ±3 days, another amount within 10 %, a refund, a transfer, several candidates). The plan stays what it
 * was: both stay and the pair is stored for the person's decision (`ImportedRowInput.doubtful`). Rows that merge,
 * duplicates and replacements have no such pair.
 *
 * Advisory: a window too dense for the merge scan (`PlanTooLargeError`) gives no pairs — the import itself is not refused.
 */
const writes = (o: RowOutcome) =>
  o.kind === "import" || o.kind === "repeat" || o.kind === "possible-duplicate";

export function withDoubts(
  accountId: string,
  rows: readonly IncomingRow[],
  existing: readonly KnownTransaction[],
  outcomes: readonly RowOutcome[],
): readonly RowOutcome[] {
  const newRows = new Set(outcomes.filter(writes).map((o) => o.row));
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const sides: MergeSide[] = [];
  for (const t of existing) {
    if (t.accountId !== accountId || t.hidden || t.merged || t.status !== "posted" || t.bankStatus != null)
      continue;
    const tableOnly = isSheetOnly(t);
    // A manual one already matched with a bank row is a merged one: no partner (as the merge plan reads it).
    if (!tableOnly && (t.source !== "manual" || t.matched)) continue;
    const sources: MergeKind[] = [tableOnly ? "table" : "manual"];
    sides.push({
      id: t.transactionId,
      accountId: t.accountId,
      amount: t.amount,
      date: t.date,
      sources,
      transfer: t.transfer,
    });
  }
  if (sides.length === 0 || newRows.size === 0) return outcomes;
  for (const row of newRows) {
    const r = byRow.get(row);
    if (r)
      sides.push({
        id: `row:${row}`,
        accountId,
        amount: r.amount,
        date: r.date,
        sources: ["statement"],
        incoming: true,
      });
  }
  let plan;
  try {
    plan = pairSides(sides);
  } catch (error) {
    if (error instanceof PlanTooLargeError) return outcomes;
    throw error;
  }
  const found = new Map<
    number,
    { with: string; reason: NonNullable<RowOutcome["doubtful"]>[number]["reason"] }[]
  >();
  for (const d of plan.doubtful) {
    const [incoming, other] = d.first.startsWith("row:") ? [d.first, d.second] : [d.second, d.first];
    if (!incoming.startsWith("row:") || other.startsWith("row:")) continue;
    const row = Number(incoming.slice(4));
    const list = found.get(row) ?? [];
    list.push({ with: other, reason: d.reason });
    found.set(row, list);
  }
  return outcomes.map((o) => {
    const links = found.get(o.row);
    // IMP-18@import FR 4: the pairs the plan found already (the same identifier, another amount) stay.
    return links && writes(o) ? { ...o, doubtful: [...(o.doubtful ?? []), ...links] } : o;
  });
}
