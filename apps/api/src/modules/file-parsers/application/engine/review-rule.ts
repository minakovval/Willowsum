// ENG-07@engine FR 9, FR 14, ENG-08@engine FR 8: what of a new reading the person still has to answer before
// «Застосувати». Pure: codes, table and row numbers and counts only — never a cell, an amount or an account number.
import type { EngineChecks } from "../../domain/review.ts";
import type { EngineReading } from "./types.ts";

/** The mark that asks for no look at the row («В обробці», FR 10); every other mark of a record does. */
const INFORMATIONAL = new Set(["pending"]);

/** The most row numbers a review keeps. */
export const REVIEW_ROWS_MAX = 10_000;

/**
 * `answered` — the person's answers in force (the refused ones taken out) are not empty. No review: nothing marked,
 * unrecognised or otherwise doubted, no mismatch, nothing blocking open, and either a proof or the person's answers to
 * what was asked about a file that prints a balance (FR 9). A file nobody was asked about and nobody proved, or one
 * without a printed balance and not proven, is looked at.
 */
export function engineChecksOf(
  reading: EngineReading,
  answered: boolean,
  /** IMP-15@engine FR 2: of several accounts «Рахунки» asks whose each is — not asked a second time here. */
  byAccounts = false,
): EngineChecks {
  const blocking = reading.open.filter(({ blocks }) => blocks);
  const open = blocking
    .filter(({ field }) => !(byAccounts && field === "owner"))
    .map(({ field, table }) => ({ field, table }));
  const systemAnswered = reading.open.length - blocking.length;
  const operations = reading.tables.flatMap((table) => table.operations);
  const marked = [
    ...operations.filter(({ marks }) => marks.length > 0),
    ...reading.report.filter(({ marks }) => marks.some((mark) => !INFORMATIONAL.has(mark))),
  ];
  const unread = reading.report.filter((line) => line.class === "unrecognised");
  const unrecognised = unread.length > 0 || reading.unplaced.length > 0;
  const { status, groups } = reading.status;
  const mismatch = status === "mismatch";
  // FR 9: the answers to what was asked stand for the look only where the file prints a balance to hold them against.
  const printed =
    groups.some(({ opening, closing }) => opening !== null || closing !== null) ||
    operations.some(({ balance }) => balance !== null);
  // ENG-03@engine FR 5: a direction taken from the two signs was answered by nobody.
  const bySign = reading.tables.some((table) => table.bySign);
  const proven = status.startsWith("verified") || (printed && answered && open.length === 0 && !bySign);
  // ENG-07@engine FR 12: a typed balance over a start nobody printed or confirmed still asks for a look.
  const unconfirmed = status === "verified-by-person" && reading.entered?.startConfirmed !== true;
  const clean = !mismatch && !unrecognised && marked.length === 0 && !reading.review && !unconfirmed;
  const numbering = reading.numbering && { numbering: reading.numbering };
  if (clean && open.length === 0 && proven) return { open, systemAnswered, ...numbering, review: null };

  const rowOf = new Map([...reading.report, ...operations].map(({ record, row }) => [record, row] as const));
  const rows = [
    ...new Set([
      ...groups.flatMap((group) => group.review.flatMap((record) => rowOf.get(record) ?? [])),
      ...marked.map(({ row }) => row),
      ...unread.map(({ row }) => row),
      ...reading.unplaced.flatMap((record) => rowOf.get(record) ?? []),
    ]),
  ].sort((a, b) => a - b);
  const reason = mismatch
    ? "check-failed"
    : unrecognised
      ? "unrecognised"
      : marked.length > 0
        ? "marks"
        : unconfirmed
          ? "start-not-confirmed"
          : status.startsWith("verified")
            ? "marks"
            : (groups.find((group) => !group.status.startsWith("verified"))?.reason ?? "no-operations");
  return { open, systemAnswered, ...numbering, review: { reason, rows: rows.slice(0, REVIEW_ROWS_MAX) } };
}
