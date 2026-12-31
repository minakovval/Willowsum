/** The earliest year the date field takes from the keyboard (the 1900 floor of the product); «0019» never gets in. */
export const DATE_MIN_YEAR = 1900;

/**
 * CMP-02@PoC «Тип «дата»»: the keyboard text «ДД.ММ.РРРР». Only digits count, the dots are put by the field. The dot
 * after a full day or month is added while typing forward (`growing`) and not when the user deletes backwards.
 */
export function maskDate(raw: string, growing: boolean): string {
  const d = raw.replace(/\D/g, "").slice(0, 8);
  const parts = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 8)].filter(Boolean);
  let text = parts.join(".");
  if (growing && (d.length === 2 || d.length === 4)) text += ".";
  return text;
}

/** `YYYY-MM-DD` of a complete, real date «ДД.ММ.РРРР»; `null` while it is incomplete or does not exist. */
export function parseTypedDate(text: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  if (!m) return null;
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < DATE_MIN_YEAR) return null;
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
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

export type PastedDate = { kind: "taken"; iso: string } | { kind: "none" } | { kind: "impossible" };

/**
 * Whether the text around the full dates («¤» stands for each) holds another one: «dd.mm», «dd.mm.yy», a day with a
 * month and no year, or the first day of a span («1-15 грудня», «з 1 по 15»). The same day again is not another one.
 */
function hasAnotherDate(
  rest: string,
  word: string,
  months: Map<string, number>,
  iso: string | undefined,
): boolean {
  const other = (day: string, month: number | undefined, year?: string) =>
    Number(day) >= 1 &&
    Number(day) <= 31 &&
    (`${String(month).padStart(2, "0")}-${day.padStart(2, "0")}` !== iso?.slice(5) ||
      (year !== undefined && year !== iso?.slice(2, 4)));
  // Not «12.10 €» or «1.10 %»: that is money or a rate.
  const short =
    /(?<![\d.,/])(\d{1,2})([./])(0[1-9]|1[0-2])(?:\2(\d{2}))?(?![./]?\d)(?!\s?(?:%|€|\$|₴|грн|EUR|UAH|USD))/gi;
  const dayFirst = new RegExp(`(?<!\\d)(\\d{1,2}) ${word}`, "giu");
  const monthFirst = new RegExp(`(?<!\\p{L})${word} (\\d{1,2})(?!\\d)`, "giu");
  const span =
    /(?<![№#\d.,]\s*)(?<!\d)\d{1,2}(?:-?(?:го|st|nd|rd|th))?\s*(?:[-\u2012-\u2015\u2212…]|\.\.|по(?!\p{L})|to(?!\p{L}))\s*¤/iu;
  const monthOf = (name = "") => months.get(name.toLowerCase());
  return (
    span.test(rest) ||
    [...rest.matchAll(short)].some((m) => other(m[1] ?? "", Number(m[3]), m[4])) ||
    [...rest.matchAll(dayFirst)].some((m) => other(m[1] ?? "", monthOf(m[2]))) ||
    [...rest.matchAll(monthFirst)].some((m) => other(m[2] ?? "", monthOf(m[1])))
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
  const found = new Set<string>();
  const add = (year = "", month: number | string | undefined, day = "") => {
    const typed = `${day.padStart(2, "0")}.${String(month).padStart(2, "0")}.${year}`;
    found.add(parseTypedDate(typed) ?? "?");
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
  const [iso] = found;
  if (found.size !== 1 || iso === undefined || hasAnotherDate(rest, word, months, iso))
    return { kind: "none" };
  return iso === "?" ? { kind: "impossible" } : { kind: "taken", iso };
}
