// Which parts are one account (ENG-05 FR 9, IMP-06@engine FR 4): the same full number, or the closing balance of one is
// the opening of the next; never with another currency or two different names or numbers. Position in the file and sheet
// names join nothing. When two parts could follow, neither is chosen.
import type { Decimal } from "@willowsum/domain-kernel";

import { checkBalanceChain, type Check } from "../facts/checks.ts";
import { timeOrder } from "../facts/ties.ts";
import type { AccountsInput, AccountsTable } from "./input.ts";
import { sortedTables, type Part } from "./parts.ts";

/** The balance chain of one part, oldest first; null when the dates do not prove the order of its rows or a sum is calculated. */
export function chainOf(
  input: AccountsInput,
  part: Pick<Part, "order">,
  records: readonly number[],
  account: string | null = null,
  currency: string | null = null,
): Check | null {
  if (!part.order || records.some((record) => input.calculated?.has(record))) return null;
  const ordered = part.order === "oldest-first" ? records : [...records].reverse();
  return checkBalanceChain(input.ledger, { account, currency, records: ordered });
}

interface Ends {
  readonly opening: Decimal | null;
  readonly closing: Decimal | null;
  readonly first: string;
  readonly last: string;
}

/** What the part opens and closes with, by its rows or by the figures printed for its whole table. */
function endsOf(input: AccountsInput, part: Part, printed: AccountsTable | undefined): Ends | null {
  if (part.records.some((record) => input.calculated?.has(record))) return null;
  if (part.codes.size > 1 || chainOf(input, part, part.records)?.state === "failed") return null;
  const records = part.records.map((index) => input.ledger.records[index]!);
  if (part.order === "newest-first") records.reverse();
  // The operations of one printed moment in the order the chain has just been checked in.
  const inTime = timeOrder(
    input.ledger.records,
    records.map((record) => record.index),
    "after",
    "money",
  ).sequence.map((index) => input.ledger.records[index]!);
  const dates = records.flatMap((record) => record.date ?? []).sort();
  const [first, last] = [dates[0], dates.at(-1)];
  if (!first || !last) return null;
  let opening: Decimal | null = null;
  let closing: Decimal | null = null;
  let sum: Decimal | null = null;
  // With a proven order: back from the first printed balance, on from the last one.
  if (part.order) {
    for (const { amount, balance } of inTime) {
      sum = sum ? sum.plus(amount!) : amount!;
      if (closing) closing = closing.plus(amount!);
      if (!balance) continue;
      opening ??= balance.minus(sum);
      closing = balance;
    }
  } else sum = records.reduce((total, record) => total.plus(record.amount!), records[0]!.amount!.times(0));
  const [from, to] = [printed?.opening ?? null, printed?.closing ?? null];
  if (opening && closing) {
    if ((from && !from.equals(opening)) || (to && !to.equals(closing))) return null;
  } else if (from && to && from.plus(sum!).equals(to)) [opening, closing] = [from, to];
  return { opening, closing, first, last };
}

/** Links between the parts where exactly one closes and exactly one opens with a figure. */
function links(parts: readonly Part[], ends: readonly (Ends | null)[]): [number, number][] {
  const at = (side: "opening" | "closing") => {
    const found = new Map<string, number[]>();
    ends.forEach((end, i) => {
      const value = end?.[side];
      // Nothing is shown by a zero: any emptied or new account has it.
      if (!value || value.isZero()) return;
      const key = value.toFixed();
      let list = found.get(key);
      if (!list) found.set(key, (list = []));
      list.push(i);
    });
    return found;
  };
  const opens = at("opening");
  return [...at("closing")].flatMap(([value, closers]) => {
    const [a, b] = [closers[0]!, opens.get(value)?.[0]];
    if (closers.length !== 1 || opens.get(value)?.length !== 1 || b === undefined || a === b) return [];
    // The next one: it starts no earlier than the other ends.
    const [before, after] = [ends[a]!, ends[b]!];
    const next = before.last <= after.first && before.first < after.last;
    // Rows of one table that a column or a line told apart are not put back together.
    const apart = parts[a]!.table !== parts[b]!.table;
    return next && apart && parts[a]!.columns === parts[b]!.columns ? [[a, b] as [number, number]] : [];
  });
}

function groups(count: number, pairs: readonly (readonly [number, number])[]): number[][] {
  const parent = Array.from({ length: count }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  for (const [a, b] of pairs) parent[root(a)] = root(b);
  const found = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const list = found.get(root(i));
    if (list) list.push(i);
    else found.set(root(i), [i]);
  }
  return [...found.values()];
}

/** One name or number at most, one currency at most, and no sign of another one. */
function fits(parts: readonly Part[]): boolean {
  const names = new Set(parts.flatMap((part) => part.ref?.key ?? []));
  const codes = new Set(parts.flatMap((part) => [...part.codes]));
  const signs = parts.flatMap((part) => [...part.signs]);
  if (names.size > 1 || codes.size > 1) return false;
  const [code] = codes;
  if (code !== undefined) return signs.every((candidates) => candidates.includes(code));
  return signs.length === 0 || signs[0]!.some((c) => signs.every((candidates) => candidates.includes(c)));
}

/** Parts with one full number and the same columns, of one currency each: a summary beside the rows is no more rows. */
function sameNumber(parts: readonly Part[]): [number, number][] {
  const found = new Map<string, number[]>();
  parts.forEach((part, i) => {
    if (!part.ref?.strong) return;
    const key = `${part.ref.key}\u0001${part.columns}`;
    const list = found.get(key);
    if (list) list.push(i);
    else found.set(key, [i]);
  });
  return [...found.values()].flatMap((list) => {
    const codes = new Set(list.flatMap((i) => [...parts[i]!.codes]));
    const sets = new Map<string, number>();
    return list.flatMap((i): [number, number][] => {
      // With several currencies under one number, a part joins only those of its own.
      const key = codes.size > 1 ? [...parts[i]!.codes].sort().join() : "all";
      if (codes.size > 1 && parts[i]!.codes.size === 0) return [];
      const first = sets.get(key);
      if (first === undefined) sets.set(key, i);
      return first === undefined ? [] : [[first, i]];
    });
  });
}

export function mergeParts(input: AccountsInput, parts: readonly Part[]): Part[][] {
  const inTable = new Map<number, number>();
  for (const part of parts) inTable.set(part.table, (inTable.get(part.table) ?? 0) + 1);
  // Figures printed for a table are of one account only when the table has one.
  const tables = sortedTables(input);
  const ends = parts.map((part) =>
    endsOf(input, part, inTable.get(part.table) === 1 ? tables[part.table] : undefined),
  );
  const numbered = sameNumber(parts);
  const firstOf = new Map(numbered.map(([a, b]) => [b, a]));
  return groups(parts.length, [...numbered, ...links(parts, ends)]).flatMap((group) => {
    const members = group.map((i) => parts[i]!);
    if (fits(members)) return [members];
    // A chain that would join two accounts is wrong somewhere: only the numbers stay.
    const own = new Map(group.map((i, k) => [i, k]));
    const kept = group.flatMap((i, k): [number, number][] =>
      firstOf.has(i) ? [[own.get(firstOf.get(i)!)!, k]] : [],
    );
    return groups(group.length, kept).map((list) => list.map((k) => members[k]!));
  });
}
