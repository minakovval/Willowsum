import { shopKey } from "./known-shop-key.ts";
import { countriesOfCurrency, MONEY_MOVED, PAYING_COUNTRIES } from "./places.ts";

/**
 * BUD-14@main-flows FR 11: where an expense was made, as the texts of the statement say — the city the row names, else
 * the cities of the account's other expenses around it. The answer only narrows the look-up in the base of places: it
 * is never stored, logged or shown. Pure.
 */

export interface City {
  readonly country: string;
  /** The 0.1° cell of its centre, row * 3600 + column (tools/places). */
  readonly cell: number;
  /** In thousands. */
  readonly population: number;
}

/** The cities of a folded name (`shopKey`); none — no city is called so. */
export type Gazetteer = (name: string) => readonly City[];

export interface PlaceRow {
  readonly date: string;
  readonly amount: string;
  /** The account's. */
  readonly currency: string;
  /** The currency of the operation when the statement names it. */
  readonly originalCurrency?: string | null;
  readonly counterparty: string | null;
  readonly bankDescription?: string | null;
  readonly mcc?: string | null;
}

const ALPHA3 = new Map(
  `AUT:AT BEL:BE BGR:BG CYP:CY DEU:DE EST:EE ESP:ES FIN:FI FRA:FR GRC:GR HRV:HR IRL:IE ITA:IT LTU:LT LUX:LU LVA:LV MLT:MT
NLD:NL PRT:PT SVN:SI SVK:SK AND:AD MCO:MC MNE:ME UKR:UA POL:PL CZE:CZ HUN:HU ROU:RO MDA:MD GBR:GB CHE:CH LIE:LI DNK:DK
NOR:NO SWE:SE ISL:IS USA:US GEO:GE ARM:AM AZE:AZ ALB:AL BIH:BA MKD:MK SRB:RS TUR:TR ISR:IL JOR:JO ARE:AE SAU:SA QAT:QA
EGY:EG MAR:MA TUN:TN ZAF:ZA CAN:CA MEX:MX BRA:BR ARG:AR CHL:CL COL:CO PER:PE DOM:DO AUS:AU NZL:NZ JPN:JP CHN:CN HKG:HK
TWN:TW KOR:KR SGP:SG MYS:MY THA:TH VNM:VN IDN:ID PHL:PH IND:IN LKA:LK KAZ:KZ UZB:UZ`
    .split(/\s+/u)
    .map((pair) => pair.split(":") as [string, string]),
);

/** Countries with cities whose currency the list of places does not know. */
const OTHERS = new Set(
  (
    "AF AO AW BB BI BM BS BW BY BZ CD CV CW DJ ER ET FJ FK GI GM GN GS GY HN HT IQ IR KM KP KY LB LR LY MG MM MR " +
    "MW MZ NI PG RU RW SB SC SD SH SL SO SR SS ST SX SY TM TO TT VE VU WS YE ZM ZW"
  ).split(" "),
);

/** A country code printed in capitals. */
const countryOfWord = (word: string): string | undefined => {
  if (word === "UK") return "GB";
  return PAYING_COUNTRIES.has(word) || OTHERS.has(word) ? word : ALPHA3.get(word);
};

/** Internet purchases: a domain in the text, or the MCC of digital goods and direct marketing. */
const DOMAIN =
  /\bwww\.|[\p{L}\p{N}-]\.(?:com|net|org|io|co|es|ua|pl|de|fr|it|uk|eu|nl|app|shop|store|online|info|biz|me|tv)(?![\p{L}\p{N}])/iu;
const ONLINE_MCC = /^(?:4816|4899|581[5-8]|596[0-9])$/u;

/** Whether a row can say where its owner was: an expense in a place, not money moved nor an internet purchase. */
function provesPlace(row: PlaceRow): boolean {
  return (
    /^-.*[1-9]/u.test(row.amount.trim()) &&
    !MONEY_MOVED.has(row.mcc ?? "") &&
    !ONLINE_MCC.test(row.mcc ?? "") &&
    !DOMAIN.test(`${row.counterparty ?? ""} ${row.bankDescription ?? ""}`)
  );
}

/** A word with no letter, or the bare «м.» before a city. */
const isBare = (word: string) => !/\p{L}/u.test(word) || /^[мmг]\.$/iu.test(word);

/** After a city, a word with a digit in it is a terminal's or a payment's number too; in a name it stays. */
const isNoise = (word: string) => /\p{N}/u.test(word) || isBare(word);

/** The words before a city as a name: only bare words leave its end, a country code may be a word of it. */
function nameOf(words: readonly string[]): string {
  let end = words.length;
  while (end > 0 && isBare(words[end - 1]!)) end--;
  return words.slice(0, end).join(" ");
}

const wordsOf = (text: string) => text.split(/[\s,;]+/u).filter(Boolean);

/** The words without the country codes, postcodes and numbers at their end; the last code printed. */
function trimEnd(words: readonly string[]): { words: readonly string[]; code: string | undefined } {
  let end = words.length;
  let code: string | undefined;
  for (; end > 0; end--) {
    const country = countryOfWord(words[end - 1]!);
    if (country !== undefined) code ??= country;
    else if (!isNoise(words[end - 1]!)) break;
  }
  return { words: words.slice(0, end), code };
}

/** The most words of a city's name looked for at the end of a text, and the most segments of a text looked at. */
const CITY_WORDS = 4;
const LAST_SEGMENTS = 8;

interface Read {
  /** What is left of the text before the city. */
  readonly name: string;
  readonly cities: readonly City[];
  readonly code: string | undefined;
}

function readCity(text: string, gazetteer: Gazetteer): Read | null {
  const spaced = text.replace(/(?<=^|[\s,;])([мm]\.)(?=\p{L})/giu, "$1 ");
  const whole = trimEnd(wordsOf(spaced));
  const found = (
    city: readonly string[],
    before: () => readonly string[],
    code: string | undefined,
  ): Read | null => {
    const cities = city.length === 0 ? [] : gazetteer(shopKey(city.join(" ")));
    if (cities.length === 0) return null;
    const name = nameOf(before());
    return /\p{L}/u.test(name) ? { name, cities, code: code ?? whole.code } : null;
  };
  // A segment of its own first: a street at the end may carry another city's name.
  const segments = spaced.split(/[,;\t]| {2,}/u).map(wordsOf);
  for (let i = segments.length - 1; i > 0 && i >= segments.length - LAST_SEGMENTS; i--) {
    const { words, code } = trimEnd(segments[i]!);
    const start = words.findIndex((word) => !isNoise(word));
    const read = start < 0 ? null : found(words.slice(start), () => segments.slice(0, i).flat(), code);
    if (read) return read;
  }
  for (let n = Math.min(CITY_WORDS, whole.words.length - 1); n > 0; n--) {
    const read = found(whole.words.slice(-n), () => whole.words.slice(0, -n), whole.code);
    if (read) return read;
  }
  return null;
}

/** How many times more people the largest city of a name has than the next, to be the one meant. */
const FAR_LARGER = 5;

/** Which of the cities of one name a row means, or null. */
function meant(
  cities: readonly City[],
  code: string | undefined,
  row: Pick<PlaceRow, "currency" | "originalCurrency">,
): City | null {
  const paying = (currency: string) => {
    const countries = countriesOfCurrency(currency);
    return (city: City) => countries.includes(city.country);
  };
  const printed = row.originalCurrency;
  let among = printed ? cities.filter(paying(printed)) : cities;
  if (code !== undefined) {
    const coded = among.filter((city) => city.country === code);
    // The printed currency is surer than two capitals at the end of a text.
    if (!printed || coded.length > 0) among = coded;
  }
  // Two words of a person's or a shop's name are often a city abroad: with no other sign, the account's currency only.
  else if (!printed) among = among.filter(paying(row.currency));
  const [first, second] = [...among].sort((a, b) => b.population - a.population);
  if (!first || (second && first.population < FAR_LARGER * second.population)) return null;
  return first;
}

/** The city a row names itself (its counterparty, else the bank's text) and the name without it, or null. */
export function cityOfRow(row: PlaceRow, gazetteer: Gazetteer): { city: City; name: string } | null {
  if (!provesPlace(row)) return null;
  for (const text of [row.counterparty, row.bankDescription]) {
    const read = text ? readCity(text, gazetteer) : null;
    if (!read) continue;
    const city = meant(read.cities, read.code, row);
    return city && { city, name: read.name };
  }
  return null;
}

/** Days around a row whose cities say where its owner was then, and where he usually is. */
const NEARBY_DAYS = 3;
export const USUAL_DAYS = 45;
const USUAL_LEAST = 3;

/**
 * For a row that names no city: the cities of `others` (other expenses of the same account) within 3 days, all of
 * them; else the city of over half of those within 45 days that have one, three at least. A city of a country that
 * does not pay in the printed currency is dropped.
 */
export function placeOfPurchase(
  row: PlaceRow,
  others: readonly PlaceRow[],
  gazetteer: Gazetteer,
  /** `cityOfRow`, or a memo of it for a neighbour of many rows. */
  cityNamed: (other: PlaceRow) => City | undefined = (other) => cityOfRow(other, gazetteer)?.city,
): readonly City[] {
  if (!provesPlace(row)) return [];
  const day = (date: string) => Date.parse(date) / 86_400_000;
  const found = others.flatMap((other) => {
    const days = Math.abs(day(other.date) - day(row.date));
    const city = days <= USUAL_DAYS ? cityNamed(other) : undefined;
    return city ? [{ days, city, id: `${city.country} ${city.cell}` }] : [];
  });
  const countries = row.originalCurrency ? countriesOfCurrency(row.originalCurrency) : null;
  const pays = (city: City) => countries === null || countries.includes(city.country);

  const nearby = new Map(
    found.filter((f) => f.days <= NEARBY_DAYS && pays(f.city)).map((f) => [f.id, f.city]),
  );
  if (nearby.size > 0) return [...nearby.values()];

  const counts = new Map<string, number>();
  for (const { id } of found) counts.set(id, (counts.get(id) ?? 0) + 1);
  const usual = found.find((f) => {
    const count = counts.get(f.id)!;
    return count >= USUAL_LEAST && count * 2 > found.length;
  });
  return usual && pays(usual.city) ? [usual.city] : [];
}

/** The cell of a city and the eight around it. */
export function cellsAround(cell: number): ReadonlySet<number> {
  const row = Math.floor(cell / 3600);
  const column = cell % 3600;
  const cells = new Set<number>();
  for (let r = Math.max(0, row - 1); r <= Math.min(1799, row + 1); r++)
    for (const step of [-1, 0, 1]) cells.add(r * 3600 + ((column + step + 3600) % 3600));
  return cells;
}
