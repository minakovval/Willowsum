// Synthetic statements for the tests of the search. No real bank and no real data.
import { findTables } from "../table/find.ts";
import { searchTable, type SearchInput, type SearchResult } from "./search.ts";

export function input(cells: readonly (readonly string[])[], more: Partial<SearchInput> = {}): SearchInput {
  return {
    cells,
    table: findTables(cells)[0]!,
    uploadedOn: "2026-12-26",
    balanceMeans: "money",
    ...more,
  };
}

export const search = (
  cells: readonly (readonly string[])[],
  more: Partial<SearchInput> = {},
): SearchResult => searchTable(input(cells, more));

/** Cells of lines «a; b; c». */
export const lines = (...text: string[]): string[][] =>
  text.map((line) => line.split(";").map((c) => c.trim()));

export const money = (cents: number): string => {
  const size = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(size / 100)},${String(size % 100).padStart(2, "0")}`;
};

export const day = (n: number): string => {
  const date = new Date(Date.UTC(2026, 0, 13 + n));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getUTCDate())}.${two(date.getUTCMonth() + 1)}.${date.getUTCFullYear()}`;
};

/** «date; text; amount; balance» oldest first from 1000,00; the amounts in cents. */
export function statement(cents: readonly number[], dayOf: (i: number) => number = (i) => i): string[][] {
  let balance = 100_000;
  return cents.map((amount, i) => {
    balance += amount;
    return [day(dayOf(i)), `Shop ${String.fromCharCode(65 + (i % 26))}`, money(amount), money(balance)];
  });
}

export const AMOUNTS = [
  -1250, -300, 50000, -4210, -99, -15000, 2500, -760, -3300, -45, -18000, 7000, -520, -1999, -250, 1200,
  -6100, -80, -2900, -410,
];

export const signed = (result: SearchResult): (string | null)[] =>
  result.reading!.operations.map((operation) => operation.amount?.toFixed(2) ?? null);
/** Operations without an amount that no open field covers: an open direction, «row-amount» or the fee must. */
export function uncovered({ reading, direction, open }: SearchResult): number[] {
  const asked = open.some((field) => field.field === "direction");
  const listed = new Set(open.flatMap((field) => (field.field === "row-amount" ? field.records : [])));
  const fee = open.some((field) => field.field === "fee");
  return (reading?.operations ?? []).flatMap((operation, i) =>
    operation.amount !== null ||
    listed.has(operation.record) ||
    (fee && (operation.fee !== null || operation.marks.includes("fee-unchecked"))) ||
    (asked && direction!.rows[i]!.magnitude)
      ? []
      : [operation.record],
  );
}

export const openFields = (result: SearchResult): string[] => result.open.map((field) => field.field);
