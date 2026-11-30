import type { Account } from "./api.ts";

/** The filters of the accounts list (FIN-12@PoC AC18): one value per row, `""` — any. */
export interface AccountFilters {
  readonly kind: string;
  readonly currency: string;
  readonly source: string;
}

export const NO_FILTERS: AccountFilters = { kind: "", currency: "", source: "" };
export type AccountFilterField = keyof AccountFilters;
export const FILTER_FIELDS: readonly AccountFilterField[] = ["kind", "currency", "source"];

export const activeCount = (f: AccountFilters): number => FILTER_FIELDS.filter((k) => f[k] !== "").length;

/** An account stays when it matches every set row (a multi-currency account matches any of its currencies). */
export function matches(a: Account, f: AccountFilters): boolean {
  return (
    (f.kind === "" || a.kind === f.kind) &&
    (f.source === "" || a.source === f.source) &&
    (f.currency === "" || a.currencies.some((c) => c.currency === f.currency))
  );
}

export type SortDirection = "asc" | "desc";

/**
 * Compares two decimal strings («-1200.00») exactly, without floating point: the integer parts as BigInt, then the
 * fraction padded to the same length.
 */
export function compareDecimal(a: string, b: string): number {
  const parse = (s: string) => {
    const neg = s.startsWith("-");
    const [int = "0", frac = ""] = s.replace(/^[-+]/, "").split(".");
    return { neg, int, frac };
  };
  const x = parse(a);
  const y = parse(b);
  const width = Math.max(x.frac.length, y.frac.length);
  const scale = (p: ReturnType<typeof parse>) => {
    const v = BigInt(p.int + p.frac.padEnd(width, "0"));
    return p.neg ? -v : v;
  };
  const dx = scale(x);
  const dy = scale(y);
  return dx < dy ? -1 : dx > dy ? 1 : 0;
}

/** Sorts by the balance in the profile currency; an account with no converted balance goes last either way. */
export function sortByBalance(accounts: readonly Account[], direction: SortDirection): Account[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...accounts].sort((a, b) => {
    const x = a.inProfileCurrency.total?.amount;
    const y = b.inProfileCurrency.total?.amount;
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
    return sign * compareDecimal(x, y);
  });
}
