// Which descriptions fit a table, and what they say about its columns. A description fits only a table with exactly its
// headers, in any order: a near match could be another format of the same bank.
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
  readonly widest: number;
}

const keyOf = (names: readonly string[]): string => JSON.stringify([...names].sort());

const INDEXES = new WeakMap<readonly Profile[], Index>();

/** Built once per list: a search looks its table up and does not walk the descriptions. */
function indexOf(profiles: readonly Profile[]): Index {
  let index = INDEXES.get(profiles);
  if (index) return index;
  const byHeaders = new Map<string, Entry[]>();
  let widest = 0;
  for (const profile of profiles) {
    const names = profile.headers.map(normalizeHeader);
    widest = Math.max(widest, names.length);
    const key = keyOf(names);
    const same = byHeaders.get(key);
    if (same) same.push({ profile, names });
    else byHeaders.set(key, [{ profile, names }]);
  }
  INDEXES.set(profiles, (index = { byHeaders, widest }));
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

/** What is said about a table with these headers; null: no description fits it. */
export function claimsFor(headers: readonly string[], profiles: readonly Profile[]): Claims | null {
  if (profiles.length === 0) return null;
  const { byHeaders, widest } = indexOf(profiles);
  if (headers.length > widest || headers.some((header) => header.length > MAX_HEADER_LENGTH)) return null;
  const names = headers.map(normalizeHeader);
  if (names.filter((name) => name !== "").length < MIN_HEADERS) return null;
  const [first, ...rest] = (byHeaders.get(keyOf(names)) ?? []).map((entry) => claimsOf(entry, names));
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
