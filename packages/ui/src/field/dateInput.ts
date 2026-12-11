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
