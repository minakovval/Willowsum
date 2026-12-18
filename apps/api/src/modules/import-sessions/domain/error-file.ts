/**
 * The error file of an import (IMP-14@PoC FR 1, FR 2): a CSV of the rows of one file that did not become a transaction
 * because of an error, to correct and import again. Pure: the rows come in, the bytes go out.
 *
 * UTF-8 with a BOM, comma, CRLF (FR 2). Columns: the row number in the original, the field with the error, the reason's
 * code and its text in the interface language, then date, amount, currency, description, balance, account, category, note and tags as the
 * parse holds them (IMP-14@main-flows FR 1), and the batch's id. Every cell is escaped against spreadsheet formula injection (NFR-15@PoC item 19): a cell
 * that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe, and a cell with a comma, a
 * quote or a line break is quoted with its quotes doubled. Nothing here logs or throws a value of a row.
 */

export const ERROR_FILE_LOCALES = ["uk", "en"] as const;
export type ErrorFileLocale = (typeof ERROR_FILE_LOCALES)[number];

/** A file never has more rows than one apply writes (APPLY_ROWS_MAX); a file with more error rows is refused whole. */
export const ERROR_FILE_ROWS_MAX = 100_000;

export const ERROR_FIELDS = ["date", "amount", "currency", "fee", "account", "description"] as const;
export type ErrorField = (typeof ERROR_FIELDS)[number];

/** The reasons a row cannot be written (the apply's `RowIssue`), with the field each concerns. */
export const ERROR_REASONS = {
  unreadable: { field: "amount", text: { uk: "сума не є числом", en: "the amount is not a number" } },
  "date-unreadable": {
    field: "date",
    text: { uk: "дату не вдалося прочитати", en: "the date could not be read" },
  },
  currency: { field: "currency", text: { uk: "валюту не визначено", en: "the currency is not settled" } },
  "too-precise": {
    field: "amount",
    text: { uk: "знаків після коми більше, ніж має валюта", en: "more decimals than the currency has" },
  },
  fee: { field: "fee", text: { uk: "комісію не вдалося прочитати", en: "the fee could not be read" } },
  account: { field: "account", text: { uk: "рахунок не визначено", en: "the account is not settled" } },
  text: {
    field: "description",
    text: { uk: "опис не вдалося прочитати", en: "the description could not be read" },
  },
} as const;

export type ErrorReason = keyof typeof ERROR_REASONS;

export interface ErrorRow {
  readonly row: number;
  readonly reason: ErrorReason;
  readonly date: string | null;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly description: string | null;
  readonly balance: string | null;
  /** IMP-14@main-flows FR 1: the row's account, category, note and tags as read; null — the file has none for the row. */
  readonly account: string | null;
  readonly category: string | null;
  readonly note: string | null;
  readonly tags: string | null;
}

export class ErrorFileTooLarge extends Error {
  constructor() {
    super("The file has more error rows than one error file holds");
    this.name = "ErrorFileTooLarge";
  }
}

export const ERROR_FILE_HEADER: Readonly<Record<ErrorFileLocale, readonly string[]>> = {
  uk: [
    "Номер рядка",
    "Поле",
    "Код причини",
    "Причина",
    "Дата",
    "Сума",
    "Валюта",
    "Опис",
    "Залишок",
    "Рахунок",
    "Категорія",
    "Нотатка",
    "Теги",
    "Ідентифікатор партії",
  ],
  en: [
    "Row",
    "Field",
    "Reason code",
    "Reason",
    "Date",
    "Amount",
    "Currency",
    "Description",
    "Balance",
    "Account",
    "Category",
    "Note",
    "Tags",
    "Batch id",
  ],
};

const DANGEROUS_START = /^[\t\r]|^\s*[=+\-@]/;

/** One CSV cell: formula-safe (NFR-15 item 19), then quoted when it holds a comma, a quote or a line break. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  if (DANGEROUS_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The file's bytes; `max` is injectable for a test. */
export function errorFileCsv(
  rows: readonly ErrorRow[],
  options: { readonly locale: ErrorFileLocale; readonly batchId: string; readonly max?: number },
): Buffer {
  if (rows.length > (options.max ?? ERROR_FILE_ROWS_MAX)) throw new ErrorFileTooLarge();
  const lines = [ERROR_FILE_HEADER[options.locale].map(csvCell).join(",")];
  for (const r of [...rows].sort((a, b) => a.row - b.row)) {
    const reason = ERROR_REASONS[r.reason];
    lines.push(
      [
        r.row,
        reason.field,
        r.reason,
        reason.text[options.locale],
        r.date,
        r.amount,
        r.currency,
        r.description,
        r.balance,
        r.account,
        r.category,
        r.note,
        r.tags,
        options.batchId,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join("\r\n") + "\r\n", "utf8")]);
}
