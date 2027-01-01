/**
 * ENG-05@engine AC 15: a file's name without the full account or card number it may carry. One rule for the server
 * (a name is shortened before it is stored) and the screen. Pure.
 */
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// A full date (with its time when written together) or a month of a year, not glued to other digits.
const DATE =
  /(?<!\d)(?:\d{4}([-._ ])\d{2}\1\d{2}|\d{2}([-._ ])\d{2}\2\d{4}|(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[ _T-]?(?:[01]\d|2[0-3])[0-5]\d[0-5]\d)?|(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])20\d\d|(?:19|20)\d\d[-._](?:0[1-9]|1[0-2])|(?:0[1-9]|1[0-2])[-._](?:19|20)\d\d|(?:19|20)\d\d(?:0[1-9]|1[0-2]))(?!\d)/g;
// A browser's copy suffix « (1)»: it ends a number only when no more of it follows — a last year or date may.
const COPY = String.raw`[^\p{L}\p{Nd}]{0,2}\(\p{Nd}{1,2}\)`;
const LAST = String.raw`(?:(?:19|20)\d\d(?!\d)|${DATE.source})(?![^\p{L}\p{Nd}]{0,3}\p{Nd})`;
const MORE = String.raw`[^\p{L}\p{Nd}]{0,3}(?!${LAST})\p{Nd}`;
// Digits in one group or several, as a number is written.
const NUMBER = new RegExp(String.raw`\p{Nd}(?:(?!${COPY}(?!${MORE}))[^\p{L}\p{Nd}]{0,3}\p{Nd})*`, "gu");
const YEARS = /^(?:(?:19|20)\d\d(?!\d)[^\p{L}\p{Nd}]*)+|(?:[^\p{L}\p{Nd}]*(?<!\d)(?:19|20)\d\d)+$/gu;
const digits = (text: string): string => text.replace(/\P{Nd}/gu, "");

/**
 * A part of a run without the years around it. A card's groups can read as years: they are years only beside one
 * unbroken number, or in a run too short to be more than a number and a year.
 */
function withoutYears(part: string): string {
  const rest = part.replace(YEARS, "");
  const single = /^\p{Nd}+$/u.test(rest) && (rest.length > 4 || digits(part).length <= 8);
  return rest === "" || single ? rest : part;
}

/** Of one run of digits: dates and the years around stay; 8 digits or more of the rest keep their last 4. */
function shortNumber(run: string): string {
  const rest = run
    .split(new RegExp(DATE.source))
    .filter((_, i, all) => i % (all.length > 1 ? 3 : 1) === 0)
    .map((part) => withoutYears(part.replace(/^[^\p{L}\p{Nd}]+|[^\p{L}\p{Nd}]+$/gu, "")))
    .filter((part) => part !== "");
  if (digits(rest.join("")).length < 8) return run;
  // Dates or years between parts of a number: nothing of the run but its end is kept.
  return rest.length === 1
    ? run.replace(rest[0]!, `…${digits(rest[0]!).slice(-4)}`)
    : `…${digits(run).slice(-4)}`;
}

// What is left as it is: a UUID, and a number already shortened («…1234») — unless more digits that are not a year
// follow it, so a second reading changes nothing.
const KEPT = new RegExp(
  `(${UUID.source}|…\\p{Nd}{4}(?!\\p{Nd}|[^\\p{L}\\p{Nd}…]{1,3}(?!(?:19|20)\\d\\d(?!\\d))\\p{Nd}))`,
  "iu",
);

const shortened = (stem: string): string =>
  stem
    .split(KEPT)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(NUMBER, shortNumber)))
    .join("");

/**
 * ENG-05 AC 15: a name taken from a file's name holds an account or card number by its last 4 digits only. Read until
 * nothing changes, so a name shortened again is the same (a change only ever takes digits away).
 */
export function nameFromStem(stem: string): string {
  let name = stem;
  for (let next = shortened(name); next !== name; next = shortened(name)) name = next;
  return name;
}

// An extension holds a letter and is short: «.csv», «.xlsx», «.gz» — never a number.
const EXTENSION = /\.(?=[A-Za-z0-9]{0,4}[A-Za-z])[A-Za-z0-9]{1,5}$/;

/** ENG-05 AC 15: a file's name as it is kept and shown — its numbers shortened, its extension as it was. */
export function shortFileName(name: string): string {
  const extension = EXTENSION.exec(name)?.[0] ?? "";
  return nameFromStem(name.slice(0, name.length - extension.length)) + extension;
}
