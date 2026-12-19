import { z } from "zod";

/**
 * Saved views of a list (DAT-01@accounts FR 7) and the columns of a list (FR 9): pure rules, no I/O.
 *
 * A saved view is a named state of one list — its filters, its sorting, its columns with their widths and its display
 * mode «Картки / Таблиця» — that belongs to the user who saved it (in the space it was saved in). The columns of a list
 * and their widths are the user's own as well (FR 9): another user of the space never sees or changes them.
 *
 * The server keeps the state as the list's client sends it and checks only its shape and its bounds: which filter,
 * column or sort keys a list has is the list's own schema (DAT-01 FR 1), and a key that no longer exists there is
 * switched off by the client with a warning (DAT-01 edge case 2). Values are strings, never numbers: an amount in a
 * filter is a decimal string (AGENTS.md «Money»).
 */

/** The lists of DAT-01 FR 1 that keep views: one key per list. */
export const LIST_KEYS = [
  "transactions",
  "accounts",
  "assets",
  "liabilities",
  "documents",
  "contacts",
  "policies",
] as const;
export type ListKey = (typeof LIST_KEYS)[number];

/** «Картки» (the default) and «Таблиця» (DAT-01 FR 2): a saved view keeps this mode too (FR 7). */
export const VIEW_MODES = ["cards", "table"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;

/** The name of a view, in characters (code points) after trimming. */
export const NAME_MAX = 60;
/** Columns of one list (the list's schema has fewer; a bound against abuse, not a plan limit). */
export const COLUMNS_MAX = 40;
/** A column's width in CSS pixels. */
export const WIDTH_MIN = 40;
export const WIDTH_MAX = 1200;
/** Values in one multi-value filter and characters in one value. */
export const FILTER_VALUES_MAX = 100;
export const FILTER_VALUE_CHARS = 200;
/**
 * Filters of one view: the platform's bound of filters in one list request (NFR-15 FR 17,
 * `TECHNICAL_LIMITS.filtersPerRequest`), so a saved view never holds more than a list request may send.
 */
export const FILTERS_MAX = 50;
/**
 * A view's state as compact JSON, in UTF-8 bytes. PostgreSQL's jsonb text (the table's 64 KiB check) adds one space
 * after every comma and colon, at most a third more: 48 KiB here keeps every accepted state under that check.
 */
export const STATE_BYTES_MAX = 48 * 1024;

/** A filter, sort or column key of the list's schema, an attribute of a type included («attr.vintage»). */
const key = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/)
  .meta({ description: "A key of the list's schema" });
const text = z.string().max(FILTER_VALUE_CHARS);

/**
 * One filter's value (DAT-01 FR 4): one value, several values ticked, a range «від — до», empty / not empty,
 * before / after a date, «містить». Amounts and dates are strings.
 */
export const filterValue = z.union([
  text,
  z.boolean(),
  z.array(text).max(FILTER_VALUES_MAX),
  z
    .object({
      from: text.nullable().optional(),
      to: text.nullable().optional(),
      empty: z.boolean().optional(),
      contains: text.optional(),
      before: text.optional(),
      after: text.optional(),
    })
    .strict(),
]);

export const sortSchema = z.object({ key, direction: z.enum(SORT_DIRECTIONS) }).strict();

export const columnSchema = z
  .object({
    key,
    /** null: the column's own width. */
    width: z.number().int().min(WIDTH_MIN).max(WIDTH_MAX).nullable(),
  })
  .strict();

export const columnsSchema = z
  .array(columnSchema)
  .max(COLUMNS_MAX)
  .refine((cols) => new Set(cols.map((c) => c.key)).size === cols.length, {
    message: "every column once",
  });

export const filtersSchema = z
  .record(key, filterValue)
  .refine((f) => Object.keys(f).length <= FILTERS_MAX, { message: `at most ${FILTERS_MAX} filters` });

/** What a view keeps (FR 7): filters, sorting, columns and the display mode. */
export const viewStateSchema = z
  .object({
    filters: filtersSchema,
    /** null: the list's default order. */
    sort: sortSchema.nullable(),
    columns: columnsSchema,
    mode: z.enum(VIEW_MODES),
  })
  .strict()
  .refine((s) => new TextEncoder().encode(JSON.stringify(s)).length <= STATE_BYTES_MAX, {
    message: `at most ${STATE_BYTES_MAX} bytes`,
  });

export type ViewState = z.infer<typeof viewStateSchema>;
export type Column = z.infer<typeof columnSchema>;

export type NameCheck = { kind: "ok"; name: string } | { kind: "invalid"; issue: "empty" | "too_long" };

/** The view's name (FR 7, AC1 «Вина до продажу»): trimmed, 1–60 characters, no control characters. */
export function checkName(raw: string): NameCheck {
  // Control characters (a line break pasted with the name) become spaces; runs of spaces become one.
  const name = raw
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .normalize("NFC");
  if (name.length === 0) return { kind: "invalid", issue: "empty" };
  if ([...name].length > NAME_MAX) return { kind: "invalid", issue: "too_long" };
  return { kind: "ok", name };
}

/** Two names are the same view's name regardless of case: «Вина до продажу» and «вина до продажу» (FR 7 menu). */
export function nameKey(name: string): string {
  return name.toLocaleLowerCase("uk");
}
