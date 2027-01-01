import { EVENT_LIMITS } from "../../file-parsers/index.ts";

/** IMP-05 business rule: an IBAN or a card or account number in a bank's text shows only its last 4 characters. */
export function maskNumbers(text: string | null): string | null {
  if (text === null) return null;
  const last4 = (run: string) => `…${run.replace(/[\s.-]/g, "").slice(-4)}`;
  // Groups are printed with a space of any kind (a no-break one too), a hyphen or (an IBAN) a dot, one or two of them; a number
  // glued to a label («IBANUA…», «N4111…», «PAY_UA…») is a number all the same; full-width forms count as their ASCII.
  return text
    .replace(
      /[A-Zａ-ｚＡ-Ｚ]{2}[\d０-９]{2}(?:[\s.-]{0,2}[A-Z0-9ａ-ｚＡ-Ｚ０-９]){11,30}(?![A-Z0-9])/gi,
      last4,
    )
    .replace(/(?<![\d０-９])[\d０-９](?:[\s-]{0,2}[\d０-９*Xx•]){11,22}(?![\d０-９])/g, last4);
}

// A cell that is one group of a card number or an IBAN written over several cells.
const GROUP = /^\s*[\d０-９]{4}\s*$/;
const IBAN_HEAD = /^\s*[A-Z]{2}\d{2}\s*$/i;
// An IBAN (as in `maskNumbers`), else 24 to 34 digits — an account without its country code, which `maskNumbers` leaves
// (its texts are stored by the apply and compared with earlier imports, so it stays as it is).
const LONG_NUMBER =
  /[A-Zａ-ｚＡ-Ｚ]{2}[\d０-９]{2}(?:[\s.-]{0,2}[A-Z0-9ａ-ｚＡ-Ｚ０-９]){11,30}(?![A-Z0-9])|(?<![\d０-９])[\d０-９](?:[\s-]{0,2}[\d０-９]){23,33}(?![\d０-９])/gi;
// A card number whose groups of 4 are parted by any other sign («4111.2222…», «4111/2222…», a dash of any kind).
const PARTED_CARD = /(?<![\p{L}\d])\d{4}(?:[^\p{L}\d]{1,3}\d{4}){3}(?![\p{L}\d])/gu;
// The same for an IBAN or a long account: a head of 2 digits, then groups of 4 parted by one and the same sign. Without
// the country's letters only the first group may be a bank's letters: «24 Hour Shop Kyiv» is a name, not a number.
const PARTED_ACCOUNT =
  /(?<![\p{L}\d])(?:[A-Z]{2}\d{2}([^\p{L}\d]{1,3})[A-Z\d]{4}(?:\1[A-Z\d]{4}){2,7}(?:\1[A-Z\d]{1,3})?|\d{2}([^\p{L}\d]{1,3})[A-Z\d]{4}(?:\2\d{4}){2,7}(?:\2\d{1,3})?)(?![\p{L}\d])/giu;
// A number of 5 digits or more in an account's column, its groups parted or not, full-width digits too.
const ACCOUNT_NUMBER = /[\d０-９](?:[^\p{L}\d０-９]{0,3}[\d０-９]){4,}/gu;
// A number of 8 digits or more that the text itself calls an account or a card.
const NAMED_NUMBER =
  /((?:(?:рахун|сч[её]т|карт|account|acct|konto|rachun|card)\p{L}*|(?<!\p{L})(?:[рp]\/[рp]|a\/c|рах\.))[\s№#:.]{0,4})([\d０-９]{8,})/giu;
const ACCOUNT_HEADER =
  /account|acct|iban|\bcard|\bkart[ae]|tarjeta|\bcarte\b|konto|rachun|cuenta|compte|conto|účt|рахун|сч[её]т|карт|(?<!\p{L})(?:рах\.|(?:[рp]\s?\/\s?[рp]|a\/c)(?!\p{L}))/iu;
// A sum written with its two decimals: «Списано з рахунку», «Amount in account currency» name an account, hold sums.
const WRITTEN_SUM =
  /^\s*[-+−]?\s?(?:\d{1,9}|\d{1,3}(?:[\s'’]\d{3}){1,3}|\d{1,3}(?:,\d{3}){1,3}(?=\.)|\d{1,3}(?:\.\d{3}){1,3}(?=,))[.,]\d{2}\s*$/u;
// Columns whose digits, named by the header or a recipe, are figures, never a number to hide.
const FIGURES: ReadonlySet<string> = new Set([
  "date",
  "value-date",
  "amount",
  "debit",
  "credit",
  "currency",
  "balance",
  "fee",
  "original-amount",
  "original-currency",
  "exchange-rate",
  "mcc",
]);

/** What the reading knows of a column (`column` from 1). */
export interface MaskColumn {
  readonly column: number;
  readonly role: string;
  readonly header: string | null;
  /** The header or a recipe names the role; a role guessed from the cells alone may be a part of a number. */
  readonly named: boolean;
}

const isAccountColumn = (role: string, header: string | null, named: boolean): boolean =>
  role === "account" || (!(named && FIGURES.has(role)) && ACCOUNT_HEADER.test(header ?? ""));

/**
 * The columns (from 0) whose cells are account or card numbers: the one the reading took for the account, and each
 * whose header names one (a statement of one account has no such role), a column of dates or sums never.
 */
export function accountColumns(
  columns: readonly {
    readonly column: number;
    readonly header: string | null;
    readonly role: { readonly chosen: { readonly value: string } };
  }[],
): ReadonlySet<number> {
  return new Set(
    columns.filter((c) => isAccountColumn(c.role.chosen.value, c.header, true)).map((c) => c.column - 1),
  );
}

// A date and at most its time, nothing after them: a number beside the date is masked as in any account column.
const WRITTEN_DATE =
  /^\s*(?:\d{1,2}([./-])\d{1,2}\1\d{4}|\d{4}([./-])\d{1,2}\2\d{1,2})(?:(?:T|,?\s)\s?\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?\s*$/;
const digitsOf = (cell: string) => cell.replace(/[\s-]/g, "");
const DATE_LIKE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
/** A card number's parts in adjacent cells: two halves of 8, or 4-6-5. */
const PARTS: readonly (readonly number[])[] = [
  [8, 8],
  [4, 6, 5],
];

/**
 * ENG-07@engine FR 6: a row's source cells, each masked (`maskNumbers`, IBANs and runs of 24 digits or more, parted
 * card numbers, numbers the text calls an account). A number in a column of accounts or cards shows its last 4 from 5
 * digits on, and a cell of 8 digits or more where the column has no header. A number written over several cells (three
 * or more groups of 4 digits, empty cells between them or not, an IBAN's head before them and a shorter tail after; two
 * halves of 8; 4-6-5) shows its last 4 only — never from a column named a date, a figure or the MCC.
 */
export function maskCells(
  cells: readonly string[],
  columns: readonly MaskColumn[] | ReadonlySet<number> = [],
): string[] {
  const listed: readonly MaskColumn[] = Array.isArray(columns) ? columns : [];
  const of = new Map(listed.map((c) => [c.column - 1, c]));
  const marked = Array.isArray(columns) ? new Set<number>() : (columns as ReadonlySet<number>);
  const figure = (i: number) => of.get(i)?.named === true && FIGURES.has(of.get(i)!.role);
  const last4 = (run: string) => `…${run.replace(/[^A-Z\dａ-ｚＡ-Ｚ０-９]/gi, "").slice(-4)}`;
  const out = cells.map((cell, i) => {
    const long = cell.replace(PARTED_ACCOUNT, last4).replace(LONG_NUMBER, last4);
    const masked = (maskNumbers(long) ?? long)
      .replace(PARTED_CARD, last4)
      .replace(NAMED_NUMBER, (_, word: string, run: string) => word + last4(run));
    const c = of.get(i);
    // «Дата списання з картки»: a column read as dates keeps a written date though its header names a card.
    if (c?.role.endsWith("date") && WRITTEN_DATE.test(cell)) return masked;
    // Only the header names an account here (the reading took the column for something else): a written sum stays.
    if (c && c.role !== "account" && WRITTEN_SUM.test(cell)) return masked;
    if (marked.has(i) || (c && isAccountColumn(c.role, c.header, c.named)))
      return masked.replace(ACCOUNT_NUMBER, last4);
    const headless = c && c.header === null && !figure(i) && !c.role.endsWith("date");
    return headless && /^[\d０-９]{8,}$/.test(digitsOf(cell)) && !DATE_LIKE.test(digitsOf(cell))
      ? last4(cell)
      : masked;
  });
  for (let from = 0; from < cells.length; from++) {
    for (const sizes of PARTS) {
      const parts = sizes.map((_, k) => (figure(from + k) ? "" : (cells[from + k] ?? "").trim()));
      if (!parts.every((p, k) => /^\d+$/.test(p) && p.length === sizes[k] && !DATE_LIKE.test(p))) continue;
      sizes.forEach((_, k) => {
        out[from + k] = k === sizes.length - 1 ? last4(parts[k]!) : "…";
      });
    }
  }
  const group = (i: number) => i < cells.length && !figure(i) && GROUP.test(cells[i]!);
  const gap = (i: number) => !figure(i) && cells[i]?.trim() === "" && group(i + 1);
  for (let from = 0; from < cells.length; from++) {
    const head = !figure(from) && IBAN_HEAD.test(cells[from]!) ? 1 : 0;
    let to = from + head;
    let groups = 0;
    while (group(to) || (groups > 0 && gap(to))) if (cells[to++]!.trim() !== "") groups++;
    if (groups < 3) continue;
    if (to < cells.length && !figure(to) && /^\s*\d{1,3}\s*$/.test(cells[to]!)) to++;
    let kept = 0;
    for (let i = to - 1; i >= from; i--) {
      const digits = cells[i]!.trim();
      if (digits === "") continue;
      if (kept >= 4) out[i] = "…";
      else if (kept + digits.length > 4) out[i] = `…${digits.slice(kept - 4)}`;
      kept += digits.length;
    }
    from = to - 1;
  }
  return out;
}

const JOIN = EVENT_LIMITS.descriptionJoin;

/**
 * IMP-05 business rule, ENG-05@engine FR 6: a text of the file as the books store it and a screen shows it — the parts
 * of a joined description as cells (a number split over several columns), then the whole of it (`maskCells`: any
 * separators, a number the text calls an account). Masked once more it stays the same.
 */
export function maskText(text: string): string;
export function maskText(text: string | null): string | null;
export function maskText(text: string | null): string | null {
  return text === null ? null : maskCells([maskCells(text.split(JOIN)).join(JOIN)])[0]!;
}

// A label is a short cell of words; a label of a sum names an account too («Залишок на рахунку»).
const LABEL_MAX = 40;
const SUM_LABEL = /залиш|остат|balance|сума|сумма|amount|total|всього|итог|разом|оборот/iu;
const LABELLED_NUMBER = /^[\d０-９](?:[\s.-]{0,2}[\d０-９]){4,}$/u;

/**
 * ENG-05@engine AC 15: the preamble above a table has no columns — a number in the cell after a label that names an
 * account or a card («Рахунок | 26001234567», empty cells between) shows its last 4. `cells` — as printed, `masked` —
 * after `maskCells`. A date or a written sum stays.
 */
export function maskLabelled(cells: readonly string[], masked: readonly string[]): string[] {
  const out = [...masked];
  cells.forEach((cell, i) => {
    const label = cell.trim();
    if (label.length > LABEL_MAX || /\d/.test(label) || !ACCOUNT_HEADER.test(label) || SUM_LABEL.test(label))
      return;
    const j = cells.findIndex((c, k) => k > i && c.trim() !== "");
    const value = cells[j]?.trim() ?? "";
    if (!LABELLED_NUMBER.test(value) || WRITTEN_DATE.test(value) || WRITTEN_SUM.test(value)) return;
    out[j] = `…${value.replace(/[\s.-]/g, "").slice(-4)}`;
  });
  return out;
}
