/**
 * Rules of a space (ACC-01@PoC FR 7, ACC-08@PoC FR 1, 5 and its edge case; ADR-0010).
 */

/** The roles of a space (00-general «Ролі і права»); PoC has one user per space, its Owner. */
export const SPACE_ROLES = ["owner", "admin", "editor", "viewer", "advisor"] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

/** A space name is 1–60 characters (ACC-08 FR 5). */
export const SPACE_NAME_MAX = 60;
export const SPACE_NAME_PREFIX = "Родина ";
/** The technical ceiling of spaces one account owns (ACC-08@accounts FR 4); not a plan limit. */
export const SPACES_OWNED_MAX = 10;

/**
 * The name of a user's first space: «Родина <Прізвище>» (ACC-01 FR 7). The sign-up form has one field «Ім'я»,
 * so the surname is its last word; a one-word name gives «Родина <Ім'я>» (ACC-08 edge case). Characters are
 * counted as Unicode code points and the name is cut to 60 (ACC-08 FR 5) without splitting a surrogate pair.
 */
export function firstSpaceName(displayName: string): string {
  const words = displayName.normalize("NFC").trim().split(/\s+/u).filter(Boolean);
  const surname = words.at(-1) ?? "";
  const name = `${SPACE_NAME_PREFIX}${surname}`.trim();
  return [...name].slice(0, SPACE_NAME_MAX).join("");
}

/** Control characters, line and paragraph separators, bidi marks, embedding/override/isolate controls and tag characters (#200). */
const FORBIDDEN_IN_NAME =
  /[\p{Cc}\p{Zl}\p{Zp}\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/u;
/**
 * Whitespace, format characters (zero-width space, joiners, word joiner), combining marks and variation selectors, and the
 * blank letters Hangul filler U+3164 and Braille blank U+2800: not visible on their own (#200).
 */
const INVISIBLE = /[\s\p{Cf}\p{M}\u3164\u2800\u115F\u1160]/u;

/**
 * A new name of a space (ACC-08@PoC FR 5, AC5): NFC, without leading or trailing whitespace, 1–60 characters
 * counted as code points, one line (no control, separator or bidi characters), not only invisible characters; uniqueness is not required. Null — not saved.
 */
export function spaceName(input: string): string | null {
  const name = input.normalize("NFC").trim();
  const chars = [...name];
  if (chars.length < 1 || chars.length > SPACE_NAME_MAX) return null;
  if (chars.some((c) => FORBIDDEN_IN_NAME.test(c))) return null;
  if (!chars.some((c) => !INVISIBLE.test(c))) return null;
  return name;
}

/**
 * The reporting currency of a space (ACC-06@PoC FR 1, FR 2): an attribute of the space, in this release EUR for every
 * space and any locale, with no choice. Budgets, limits and goals are kept in it; amounts stay in their own currency.
 */
export const SPACE_REPORTING_CURRENCY = "EUR";

/** The time zone of a space that has none given: UTC (ACC-08@PoC business rules: no valid IANA name from the browser). */
export const SPACE_DEFAULT_TIME_ZONE = "UTC";

/** `Area/Location` of the IANA database (`Europe/Madrid`, `America/Argentina/Buenos_Aires`) or `UTC`. */
const TIME_ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)+$/;

/**
 * A time zone of a space (ACC-08@PoC business rules, AC6, AC7, AC9): the name from the IANA database — `Europe/Madrid`,
 * or `UTC` — and nothing else: no offset (`+02:00`), no abbreviation, no empty or free text. The runtime's copy of the
 * database decides whether the name exists. Null — not a zone.
 */
export function spaceTimeZone(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  if (input !== "UTC" && !TIME_ZONE_SHAPE.test(input)) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: input });
  } catch {
    return null;
  }
  return canonicalZoneName(input);
}

let zoneNames: Map<string, string> | undefined;

/**
 * The IANA spelling of a name `Intl` accepted in any letter case (`europe/madrid` → `Europe/Madrid`): one zone, one
 * stored name. Matched against the runtime's own list, not through `resolvedOptions()`, because that replaces a
 * current name by its old alias in some ICU versions (`Europe/Kyiv` → `Europe/Kiev`). A name the list does not
 * contain (`UTC`, a newer alias) is kept as given.
 */
function canonicalZoneName(input: string): string {
  zoneNames ??= new Map(Intl.supportedValuesOf("timeZone").map((name) => [name.toLowerCase(), name]));
  return zoneNames.get(input.toLowerCase()) ?? input;
}

/**
 * «Сьогодні» of a space (ACC-08@PoC AC8): the calendar date at `instant` in the space's time zone, `YYYY-MM-DD`. A
 * change of the zone moves it forward only: dates without a time (transactions, payments) are never shifted.
 */
export function spaceToday(timeZone: string, instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The first moment (to the second) at which `today(space)` is later than `date` (YYYY-MM-DD) in this time zone: the
 * moment a value computed for `date` becomes yesterday's (ARC-03 FR 7). Searched with `spaceToday`, so the clock
 * changes of the zone are its own.
 */
export function nextDayStart(timeZone: string, date: string): Date {
  // At 00:00Z of `date` every zone's date is `date` or the day before; two days later every zone's is past it.
  let low = Date.parse(`${date}T00:00:00Z`);
  let high = low + 2 * DAY_MS;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (spaceToday(timeZone, new Date(middle)) > date) high = middle;
    else low = middle;
  }
  return new Date(high);
}

/**
 * «Сьогодні» of a space that kept the default time zone (`SPACE_DEFAULT_TIME_ZONE`, UTC): what the API counts as today
 * for such a space. The end-to-end world takes its dates from here, so a test never disagrees with the API about the day.
 */
export function spaceDefaultToday(instant: Date = new Date()): string {
  return spaceToday(SPACE_DEFAULT_TIME_ZONE, instant);
}

/** The bounds of a space's web session idle timeout, in minutes (ACC-04@accounts FR 7). */
export const SPACE_IDLE_MINUTES_MIN = 5;
export const SPACE_IDLE_MINUTES_MAX = 60;
/** A new space's idle timeout: the column's default (migration 0007; ACC-04@accounts FR 7). */
export const SPACE_IDLE_MINUTES_DEFAULT = 15;

/** A whole number of minutes within the bounds, else null. */
export function spaceIdleMinutes(minutes: number): number | null {
  return Number.isInteger(minutes) && minutes >= SPACE_IDLE_MINUTES_MIN && minutes <= SPACE_IDLE_MINUTES_MAX
    ? minutes
    : null;
}
