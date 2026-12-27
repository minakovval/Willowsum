// Which descriptions fit a table, and what they say about its columns. A description fits only a table with exactly its
// headers, in any order: a near match could be another format of the same bank. Only empty headers at the end over
// empty columns do not count (a trailing delimiter).
import type { DateOrder } from "../dates/parse.ts";
import type { DecimalMark } from "../numbers/parse.ts";
import type { AmountColumns, ColumnIndex } from "../search/enumerate.ts";
import { normalizeHeader } from "../words/roles.ts";
import type { Profile, ProfileDirection } from "./table.ts";

/** What the fitting descriptions say; columns are those of the table. An absent field: nothing is said. */
export interface Claims {
  readonly primaryDate?: number;
  readonly amount?: AmountColumns;
  readonly balance?: ColumnIndex;
  readonly dateOrder?: DateOrder;
  readonly number?: DecimalMark;
  readonly direction?: ProfileDirection;
}

/** Fewer named columns than this are too common to tell a format. */
const MIN_HEADERS = 3;
/** No description has a longer one; checked first, `normalizeHeader` is quadratic on a long run of marks. */
const MAX_HEADER_LENGTH = 1_000;

interface Entry {
  readonly profile: Profile;
  readonly names: readonly string[];
}

interface Index {
  readonly byHeaders: ReadonlyMap<string, readonly Entry[]>;
  /** The same without the empty names at the end. */
  readonly byTrimmed: ReadonlyMap<string, readonly Entry[]>;
  readonly widest: number;
}

const keyOf = (names: readonly string[]): string => JSON.stringify([...names].sort());

const trimmed = (names: readonly string[]): readonly string[] => {
  let end = names.length;
  while (end > 0 && names[end - 1] === "") end--;
  return names.slice(0, end);
};

function add(map: Map<string, Entry[]>, entry: Entry): void {
  const key = keyOf(entry.names);
  const same = map.get(key);
  if (same) same.push(entry);
  else map.set(key, [entry]);
}

const INDEXES = new WeakMap<readonly Profile[], Index>();

/** Built once per list: a search looks its table up and does not walk the descriptions. */
function indexOf(profiles: readonly Profile[]): Index {
  let index = INDEXES.get(profiles);
  if (index) return index;
  const byHeaders = new Map<string, Entry[]>();
  const byTrimmed = new Map<string, Entry[]>();
  let widest = 0;
  for (const profile of profiles) {
    const names = profile.headers.map(normalizeHeader);
    widest = Math.max(widest, names.length);
    add(byHeaders, { profile, names });
    add(byTrimmed, { profile, names: trimmed(names) });
  }
  INDEXES.set(profiles, (index = { byHeaders, byTrimmed, widest }));
  return index;
}

function claimsOf({ profile, names }: Entry, table: readonly string[]): Claims {
  const sameOrder = names.every((name, i) => name === table[i]);
  // A name that repeats or is empty does not say which column is meant once the columns have moved.
  const column = (at: number): number | undefined => {
    const name = names[at]!;
    if (name !== "" && names.indexOf(name) === names.lastIndexOf(name)) return table.indexOf(name);
    return sameOrder ? at : undefined;
  };
  const { amount, primaryDate, balance, dateOrder, number, direction } = profile;
  let money: AmountColumns | undefined;
  if (typeof amount === "number") money = column(amount);
  else if (amount) {
    const [out, into] = [column(amount.out), column(amount.in)];
    if (out !== undefined && into !== undefined) money = { out, in: into };
  }
  return said({
    primaryDate: primaryDate === null ? undefined : column(primaryDate),
    amount: money,
    balance: balance === null ? undefined : column(balance),
    dateOrder: dateOrder ?? undefined,
    number: number ?? undefined,
    // To name the two sides of a pair is to say which way they go: the search asks that as a direction.
    direction: typeof money === "object" ? "as-marked" : (direction ?? undefined),
  });
}

/** Without the fields that say nothing. */
const said = (claims: { [K in keyof Claims]: Claims[K] | undefined }): Claims =>
  Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== undefined)) as Claims;

/**
 * What is said about a table with these headers; null: no description fits it. `holds` tells whether a column of the
 * table has data below its header; an empty header over such a column counts.
 */
export function claimsFor(
  headers: readonly string[],
  profiles: readonly Profile[],
  holds: (column: number) => boolean = () => true,
): Claims | null {
  if (profiles.length === 0) return null;
  const { byHeaders, byTrimmed, widest } = indexOf(profiles);
  let end = headers.length;
  while (end > 0 && headers[end - 1]!.trim() === "" && !holds(end - 1)) end--;
  if (end > widest || headers.slice(0, end).some((header) => header.length > MAX_HEADER_LENGTH)) return null;
  const all = headers.slice(0, headers.length > widest ? end : headers.length).map(normalizeHeader);
  if (all.filter((name) => name !== "").length < MIN_HEADERS) return null;
  let names: readonly string[] = all;
  let entries = byHeaders.get(keyOf(names));
  if (!entries) {
    names = all.slice(0, end);
    entries = byTrimmed.get(keyOf(names));
  }
  const [first, ...rest] = (entries ?? []).map((entry) => claimsOf(entry, names));
  if (!first) return null;
  // Of several descriptions of one header line only what they all say alike acts.
  const agreed = Object.fromEntries(
    Object.entries(first).filter(([field, value]) =>
      rest.every((other) => JSON.stringify(other[field as keyof Claims]) === JSON.stringify(value)),
    ),
  ) as Claims;
  // Which way a pair goes is said of its two columns: without the pair it says nothing.
  const pairLost = !agreed.amount && [first, ...rest].some(({ amount }) => typeof amount === "object");
  if (!pairLost) return agreed;
  return Object.fromEntries(Object.entries(agreed).filter(([field]) => field !== "direction")) as Claims;
}
