/** The earliest year the date field takes from the keyboard (the 1900 floor of the product); «0019» never gets in. */
export const DATE_MIN_YEAR = 1900;

/** How many digits each part of «ДД.ММ.РРРР» takes. */
const PART = [2, 2, 4] as const;

/**
 * CMP-02@PoC «Тип «дата»»: the keyboard text «ДД.ММ.РРРР». The dots are put by the field: after a full day or month
 * while typing forward (`growing`), not when the user deletes backwards. A dot, hyphen, slash or space typed after one
 * digit closes the day or the month, so «4.3.2026» needs no zero (UX guide 19.1).
 */
export function maskDate(raw: string, growing: boolean): string {
  const parts = [""];
  for (const ch of raw) {
    let last = parts.length - 1;
    if (/\d/.test(ch)) {
      if (parts[last]!.length === PART[last]) {
        if (last === 2) continue;
        last = parts.push("") - 1;
      }
      parts[last] += ch;
    } else if (/[./\- ]/.test(ch) && last < 2 && parts[last] !== "") parts.push("");
  }
  const text = parts.join(".");
  return growing && parts.length < 3 && parts.at(-1)!.length === 2 ? `${text}.` : text;
}

/** Why a typed text gives no date. */
export type DateProblem = "incomplete" | "impossible" | "early";

/** A complete «Д.М.РРРР» read as `YYYY-MM-DD`, or what is wrong with it; `date` is the refused one, «ДД.ММ.РРРР». */
export function readTypedDate(
  text: string,
): { iso: string } | { problem: "incomplete" } | { problem: "impossible" | "early"; date: string } {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  if (!m) return { problem: "incomplete" };
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = `${m[1]!.padStart(2, "0")}.${m[2]!.padStart(2, "0")}.${m[3]}`;
  if (year < DATE_MIN_YEAR) return { problem: "early", date };
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day)
    return { problem: "impossible", date };
  return { iso: `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` };
}

/** `YYYY-MM-DD` of a complete, real date «ДД.ММ.РРРР»; `null` while it is incomplete or does not exist. */
export function parseTypedDate(text: string): string | null {
  const read = readTypedDate(text);
  return "iso" in read ? read.iso : null;
}

/** «ДД.ММ.РРРР» of `YYYY-MM-DD`. */
export function toTypedDate(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

/** The months as Ukrainian and English write them, in full («грудня», «December») and short («груд», «Dec»). */
function monthNames(): Map<string, number> {
  const names = new Map<string, number>();
  for (const locale of ["uk", "en-GB", "en-US"]) {
    for (const month of ["long", "short"] as const) {
      // With a day beside it (the genitive «грудня») and alone («грудень»).
      for (const day of ["numeric", undefined] as const) {
        const format = new Intl.DateTimeFormat(locale, { day, month, timeZone: "UTC" });
        for (let m = 0; m < 12; m++) {
          const part = format.formatToParts(new Date(Date.UTC(2026, m, 1))).find((p) => p.type === "month");
          names.set((part?.value ?? "").toLowerCase().replace(/\.$/, ""), m + 1);
        }
      }
    }
  }
  return names;
}

export type PastedDate =
  { kind: "taken"; iso: string } | { kind: "none" } | { kind: "impossible" | "early"; date: string };

/** A day of a month as a person writes it, also with an ending: «15», «15-го», «15th». */
const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const ORDINAL = "-?(?:го|ге|те|ше|му|е|st|nd|rd|th)(?!\\p{L})";
/** Not the number of a document («№ 12»), nor a piece of a longer number or a time. */
const ALONE = "(?<![№#]\\s*|[\\d.,:])";
const DASH = "[-\\u2010-\\u2015\\u2212]";
/** What joins two days: a dash, a comma, a slash, «по», «та», «and»… */
const JOIN = `(?:${DASH}|[,/&+…]|\\.\\.|(?:по|до|та|і|й|и|або|чи|to|till|until|and|or)(?!\\p{L}))`;
/** Money or a rate, not a day: «12.10 €», «1.10 %». */
const MONEY = "\\s?(?:%|€|\\$|₴|грн|EUR|UAH|USD)";

/**
 * Whether the text around the full dates («¤» stands for each) may hold another one, in any notation: «dd.mm», «20th
 * of December», «20-12-2026», a list («1 та 15 грудня») or a span («з 1 по 15», «10.12.2026 по 15»). The same day
 * again is not another one. In doubt it is: the person then types the date.
 */
function hasAnotherDate(
  rest: string,
  word: string,
  months: Map<string, number>,
  iso: string | undefined,
): boolean {
  const all = (pattern: string) => [...rest.matchAll(new RegExp(pattern, "giu"))];
  const isDay = (n: string | undefined) => Number(n) >= 1 && Number(n) <= 31;
  const isMonth = (n: string | undefined) => Number(n) >= 1 && Number(n) <= 12;
  const other = (day: string | undefined, month: number | undefined, year?: string) =>
    isDay(day) &&
    (Number(day) !== Number(iso?.slice(8)) ||
      month !== Number(iso?.slice(5, 7)) ||
      (year !== undefined && year !== iso?.slice(2, 4)));
  const otherDay = (day: string | undefined) => isDay(day) && Number(day) !== Number(iso?.slice(8));
  const monthOf = (name = "") => months.get(name.toLowerCase());
  const gap = "[\\s.\\-\"'«»“”’]{0,3}";
  const sep = `\\s?(?:${DASH}|[./\\s])\\s?`;
  const year = "(?:\\s*(?:р|року|г|года)(?!\\p{L})\\.?)?";
  return (
    // A whole date in a way the field does not read, also with the month in another language or in Roman digits.
    all(
      `(?<!\\d)(?:\\d{1,2}${sep}\\d{1,2}${sep}(?:19|20)\\d{2}|(?:19|20)\\d{2}${sep}\\d{1,2}${sep}\\d{1,2})(?!\\d)`,
    ).length > 0 ||
    all(`${ALONE}${DAY}(?:${ORDINAL})?[\\s./-]{1,3}\\p{L}+[\\s./,-]{1,3}(?:19|20)\\d{2}(?!\\d)`).length > 0 ||
    all(`${ALONE}(\\d{2})(\\d{2})(?:19|20)\\d{2}(?!\\d)`).some((m) => isDay(m[1]) && isMonth(m[2])) ||
    all(`${ALONE}(?:19|20)\\d{2}(\\d{2})(\\d{2})(?!\\d)`).some((m) => isMonth(m[1]) && isDay(m[2])) ||
    all(`(?<![№#]\\s*|[\\d.,:/-])(\\d{1,2})-(\\d{1,2})-(\\d{2})(?![\\d-])`).some(
      (m) => isDay(m[1]) && isDay(m[2]) && (isMonth(m[1]) || isMonth(m[2])),
    ) ||
    // The day and the month in digits: «20.12», «20/12/26», «12/20», «20-12».
    all(`(?<![№#]\\s*|[\\d.,:/])(\\d{1,2})([./])(\\d{1,2})(?:\\2(\\d{2}))?(?![./]?\\d)(?!${MONEY})`).some(
      (m) =>
        (isMonth(m[3]) && other(m[1], Number(m[3]), m[4])) ||
        (m[2] === "/" && isMonth(m[1]) && !isMonth(m[3]) && isDay(m[3])),
    ) ||
    all(`(?<![№#]\\s*|[\\d.,:/-])(\\d{1,2})-(0[1-9]|1[0-2])(?![\\d-])(?!${MONEY})`).some((m) =>
      other(m[1], Number(m[2])),
    ) ||
    // The day with the name of its month, before or after it.
    all(`(?<!\\d)(\\d{1,2})(?:${ORDINAL})?(?: of)?${gap}${word}`).some((m) => other(m[1], monthOf(m[2]))) ||
    all(`(?<!\\p{L})${word}${gap}(\\d{1,2})(?!\\d)`).some((m) => other(m[2], monthOf(m[1]))) ||
    // The day alone: «до 20-го», «the 20th», «до 20 числа».
    all(`${ALONE}(\\d{1,2})(?:${ORDINAL}|\\s?числа)`).some((m) => otherDay(m[1])) ||
    // A day joined to the date, before or after it; after it not a time, a sum or a rate.
    all(`${ALONE}${DAY}(?:${ORDINAL})?(?:\\.?\\s*${JOIN}\\s*|\\.)¤`).length > 0 ||
    all(`¤${year}\\s*(?!,)${JOIN}\\s*(?:${DAY}|(?:19|20)\\d{2})(?![\\d:]|[.,]\\d|\\s?год(?!\\p{L})|${MONEY})`)
      .length > 0 ||
    all(`¤${year}\\s*,\\s*${DAY}\\s*(?:$|[,;])`).length > 0
  );
}

/**
 * CMP-02@ds FR 16: the one date of a pasted text — «2026-12-10», «10.12.2026», «10/12/2026» (the day first, as the
 * field writes it), «10 грудня 2026». Two different dates or none: nothing is guessed. Null: plain digits, which the
 * field's mask reads itself. Read here, in the browser, and nowhere else.
 */
export function findDateInPaste(pasted: string): PastedDate | null {
  const text = pasted.replace(/\s+/g, " ").trim();
  if (/^[\d.]*$/.test(text) && !/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(text)) return null;
  const months = monthNames();
  const word = `(${[...months.keys()].sort((a, b) => b.length - a.length).join("|")})(?!\\p{L})\\.?`;
  // A real date by `YYYY-MM-DD`, a refused one by its «ДД.ММ.РРРР».
  const found = new Map<string, PastedDate>();
  const add = (year = "", month: number | string | undefined, day = "") => {
    const typed = `${day.padStart(2, "0")}.${String(month).padStart(2, "0")}.${year}`;
    const read = readTypedDate(typed);
    if ("iso" in read) found.set(read.iso, { kind: "taken", iso: read.iso });
    else if (read.problem !== "incomplete") found.set(read.date, { kind: read.problem, date: read.date });
  };
  let rest = text;
  /** Reads every match of one way to write a date and takes it out of the rest. */
  const read = (pattern: RegExp, take: (m: RegExpMatchArray) => void) => {
    for (const m of rest.matchAll(pattern)) take(m);
    rest = rest.replace(pattern, "¤");
  };
  read(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (m) => add(m[1], m[2], m[3]));
  read(/(?<!\d|\d[./])(\d{1,2})([./])(\d{1,2})\2(\d{4})(?!\d)/g, (m) => add(m[4], m[3], m[1]));
  read(new RegExp(`(?<!\\d)(\\d{1,2}) ${word},? (\\d{4})(?!\\d)`, "giu"), (m) =>
    add(m[3], months.get((m[2] ?? "").toLowerCase()), m[1]),
  );
  read(new RegExp(`(?<!\\p{L})${word} (\\d{1,2}),? (\\d{4})(?!\\d)`, "giu"), (m) =>
    add(m[3], months.get((m[1] ?? "").toLowerCase()), m[2]),
  );
  const [one] = found.values();
  const iso = one?.kind === "taken" ? one.iso : undefined;
  if (found.size !== 1 || !one || hasAnotherDate(rest, word, months, iso)) return { kind: "none" };
  return one;
}
