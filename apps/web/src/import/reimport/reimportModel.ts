import type {
  BooksTransaction,
  ComparedRow,
  Comparison,
  Field,
  SheetDecision,
  SheetRowInput,
  Take,
} from "./reimportApi.ts";

/**
 * IMP-04@main-flows FR 3, FR 4 (G19 part 2): the groups of the comparison, the default decision of each row and the
 * decisions the apply takes. What counts as changed, new, missing, and the default of «Взяти», is the server's; this
 * only arranges the answer for the screen.
 */
export type Group = "changed" | "new" | "missing" | "unchanged";
export type Pill = "all" | Group;
/** «Як у таблиці» / «Як у Willowsum» (`sheet` / `as-is` or `bank`) of a changed row; «Лишити» / «Прибрати» of a missing one. */
export type Choice = Take | "keep" | "remove";

export interface ShownRow {
  readonly id: string;
  readonly group: Group;
  readonly row?: number;
  readonly sheet?: SheetRowInput;
  /** The record in Willowsum: a changed row's `of`, a missing row's transaction. */
  readonly transactionId?: string;
  readonly field?: Field;
  readonly take?: Take;
  readonly yourChange?: boolean;
  readonly fingerprint?: string;
}

/** The rows of the comparison in the order the file has them, then the missing ones in the server's order. */
export function shownRows(plan: Comparison, rows: readonly SheetRowInput[]): readonly ShownRow[] {
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const compared = [...plan.rows]
    .sort((a, b) => a.row - b.row)
    .map((r: ComparedRow): ShownRow => {
      const sheet = byRow.get(r.row);
      return {
        id: `row:${r.row}`,
        group: r.kind,
        row: r.row,
        ...(sheet ? { sheet } : {}),
        ...(r.of ? { transactionId: r.of } : {}),
        ...(r.field ? { field: r.field } : {}),
        ...(r.take ? { take: r.take } : {}),
        ...(r.yourChange !== undefined ? { yourChange: r.yourChange } : {}),
        fingerprint: r.fingerprint,
      };
    });
  const missing = plan.missing.map((m): ShownRow => ({
    id: `missing:${m.transactionId}`,
    group: "missing",
    transactionId: m.transactionId,
  }));
  // What asks for a decision comes first (the sort is stable: the file's order is kept inside a group).
  return [...compared, ...missing].sort((a, b) => ORDER[a.group] - ORDER[b.group]);
}

const ORDER: Readonly<Record<Group, number>> = { changed: 0, missing: 1, new: 2, unchanged: 3 };

/** The rows whose record in Willowsum is shown: the first `limit` changed and the first `limit` missing ones. */
export const rowsWithBooks = (shown: readonly ShownRow[], limit: number): readonly ShownRow[] => [
  ...shown.filter((r) => r.group === "changed").slice(0, limit),
  ...shown.filter((r) => r.group === "missing").slice(0, limit),
];

/**
 * FR 4: a changed row starts with the server's default (the order of preference of the values); a missing row with
 * «Лишити». A changed category starts with the server's default when the table's category id is known (IMP-04 AC6),
 * else, and always when the user changed it by hand, with the value of Willowsum.
 */
export function defaultChoices(shown: readonly ShownRow[]): ReadonlyMap<string, Choice> {
  const out = new Map<string, Choice>();
  for (const r of shown) {
    if (r.group === "changed")
      out.set(r.id, r.field === "category" && !canTakeCategory(r) ? keepOf(r) : (r.take ?? "sheet"));
    if (r.group === "missing") out.set(r.id, "keep");
  }
  return out;
}

/**
 * «Як у таблиці» for a changed category needs the id of the table's category, or of every part of its split (IMP-04 AC6,
 * #1702); without them only Willowsum's value.
 */
export const canTakeCategory = (r: ShownRow): boolean =>
  !!r.sheet?.categoryId || (!!r.sheet?.parts?.length && r.sheet.parts.every((p) => !!p.categoryId));

type TakeDecision = Extract<SheetDecision, { kind: "take" }>;

/**
 * The table's split for «Взяти» (#1702): the parts as `categories`, or `null` — the table's row is whole (it is sent, so
 * a split Willowsum has is removed, never dropped silently). A part whose category has no id cannot be sent: then no
 * `split` is sent and Willowsum's split stays.
 */
function splitOf(sheet: SheetRowInput): TakeDecision["split"] | undefined {
  const parts = sheet.parts;
  if (!parts || parts.length === 0) return null;
  if (parts.some((p) => !p.categoryId)) return undefined;
  return {
    mode: "categories",
    parts: parts.map((p) => ({ categoryId: p.categoryId!, amount: p.amount.amount })),
  };
}

/** The value Willowsum has: `bank` (marked «з банку») when it came from the bank, else `as-is`. */
export const keepOf = (r: ShownRow): Take => (r.take === "bank" ? "bank" : "as-is");

export const countOf = (shown: readonly ShownRow[], group: Group) =>
  shown.filter((r) => r.group === group).length;

/** The records of Willowsum a changed or a missing row shows. */
export type Books = ReadonlyMap<string, BooksTransaction>;

/**
 * The apply's decisions: every changed row (the fingerprint is renewed whatever is chosen, so the same change is not
 * shown next time), except a category-only change whose category id is unknown and that is not «ваша зміна» (no
 * decision, so the table's category can still be taken later; IMP-04@main-flows AC6), and every missing row the user
 * chose «Прибрати» for. «Як у таблиці» carries the table's value of the one
 * field; no choice is sent twice.
 */
export function decisionsOf(
  shown: readonly ShownRow[],
  choices: ReadonlyMap<string, Choice>,
): readonly SheetDecision[] {
  const out: SheetDecision[] = [];
  for (const r of shown) {
    const choice = choices.get(r.id);
    if (r.group === "missing" && choice === "remove" && r.transactionId)
      out.push({ kind: "remove", transactionId: r.transactionId });
    if (r.group !== "changed" || !r.transactionId || !r.fingerprint) continue;
    // IMP-04@main-flows AC6: a category the table changed whose id is unknown cannot be taken yet. Its fingerprint is
    // not renewed, so the row stays «Змінені» and the table's category can still be taken once its id is known. A
    // category the person set by hand (AC5, «ваша зміна») is kept and renewed as before.
    if (r.field === "category" && !canTakeCategory(r) && !r.yourChange) continue;
    const take: Take = choice === "sheet" || choice === "bank" ? choice : "as-is";
    const sheet = r.sheet;
    // The category and the split are one field of the comparison (the fingerprint's category part): only a changed
    // category carries them. A changed date, amount or description has the table's split of before, and sending it would
    // overwrite a split the person made in Willowsum (BR 1: an updated table never overwrites a change by hand).
    const takeCategory = take === "sheet" && sheet !== undefined && r.field === "category";
    const split = takeCategory ? splitOf(sheet) : undefined;
    out.push({
      kind: "take",
      transactionId: r.transactionId,
      fingerprint: r.fingerprint,
      take,
      ...(take === "sheet" && sheet && r.field === "date" ? { date: sheet.date } : {}),
      ...(take === "sheet" && sheet && r.field === "amount" ? { amount: { ...sheet.amount } } : {}),
      ...(take === "sheet" && sheet && r.field === "description" ? { description: sheet.description } : {}),
      ...(takeCategory && sheet.categoryId ? { categoryId: sheet.categoryId } : {}),
      ...(split !== undefined ? { split } : {}),
    });
  }
  return out;
}

export interface Status {
  readonly add: number;
  readonly merge: number;
  readonly update: number;
  readonly same: number;
}

/**
 * «Додамо N · зіллємо з випискою N · оновимо N · N без змін пропустимо»: the new rows less those that merge with the
 * bank's, the merges, the changed rows taken from the table, the unchanged ones.
 */
export function statusOf(
  shown: readonly ShownRow[],
  choices: ReadonlyMap<string, Choice>,
  merged: number,
): Status {
  const fresh = countOf(shown, "new");
  const merge = Math.min(merged, fresh);
  return {
    add: fresh - merge,
    merge,
    update: shown.filter((r) => r.group === "changed" && choices.get(r.id) === "sheet").length,
    same: countOf(shown, "unchanged"),
  };
}

export const pillRows = (shown: readonly ShownRow[], pill: Pill): readonly ShownRow[] =>
  pill === "all" ? shown : shown.filter((r) => r.group === pill);
