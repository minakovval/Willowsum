// The status of each table's operations, by account and currency (ENG-07 FR 2). What cannot be proven takes the weaker
// status: a file is never `verified` by accident.
import {
  figureLines,
  statusOf,
  type AccountBlock,
  type GroupStatus,
  type StatusReason,
} from "../../domain/engine/index.ts";
import type { TableRead } from "./table.ts";

/** A verified group, told as not proven. */
export function capped(group: GroupStatus, reason: StatusReason | null): GroupStatus {
  if (reason === null || !group.status.startsWith("verified")) return group;
  return { ...group, status: "unverified", reason, difference: null, review: [], question: null };
}

const unproven = (account: string | null, reason: StatusReason): GroupStatus => ({
  account,
  currency: null,
  status: "unverified",
  reason,
  difference: null,
  review: [],
  unreconciled: [],
  checks: [],
  question: null,
  closing: null,
  opening: null,
});

const ownerOf = (block: AccountBlock | undefined): string | null => {
  const value = block?.owner.value ?? null;
  return value === "skip" ? null : value;
};

/**
 * The groups of one table. The search tells them for one chain of rows; where the table holds several accounts that
 * chain is not theirs, so each account's rows are counted apart.
 */
export function tableGroups(
  cells: readonly (readonly string[])[],
  read: TableRead,
  blocks: readonly AccountBlock[],
  around: readonly number[],
): readonly GroupStatus[] {
  const result = read.result!;
  const reading = result.reading;
  const records = new Set(reading?.operations.map(({ record }) => record));
  // A table nothing is read of yet is of no block: a file may hold as many of either as it has rows.
  const here =
    records.size === 0 ? [] : blocks.filter((block) => block.records.some((record) => records.has(record)));
  // A block the person skips is not the file's status.
  if (here.length === 1 && here[0]!.owner.value === "skip") return [];
  if (!reading || !result.status || result.status.groups.length === 0) {
    const reason = reading && reading.operations.length === 0 ? "no-operations" : "amount-unknown";
    return [unproven(ownerOf(here[0]), reason)];
  }
  if (here.length <= 1) return result.status.groups.map((group) => ({ ...group, account: ownerOf(here[0]) }));
  // A figure or a total printed once belongs to no one block for sure, and an open state to any of them.
  const figured = figureLines(cells, around).some(({ record }) => !records.has(record));
  const stated = result.status.groups.some((group) => group.reason === "state-open");
  const unsure = figured || reading.ledger.failedChecks.length > 0;
  const cap = stated ? "state-open" : unsure ? "figure-unreadable" : null;
  return here.flatMap((block) => {
    if (block.owner.value === "skip") return [];
    const own = new Set(block.records);
    const operations = reading.operations.filter(({ record, pending }) => own.has(record) && !pending);
    const moved = new Set(operations.map(({ record }) => record));
    const status = statusOf({
      cells,
      reading: {
        ledger: {
          ...reading.ledger,
          failedChecks: [],
          records: reading.ledger.records.filter((row) => row.class !== "operation" || moved.has(row.index)),
        },
        operations,
        chronological: reading.chronological?.filter((record) => moved.has(record)) ?? null,
      },
      lines: [],
      amountColumns: [],
      marked: false,
      mark: null,
      setAside: [],
      account: ownerOf(block),
      balanceMeans: read.owed?.balanceMeans?.value ?? null,
      previous: null,
      breaks: null,
      difference: null,
    });
    return status.groups.map((group) => capped(group, cap));
  });
}
