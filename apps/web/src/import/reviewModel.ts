import { formatDate, formatMoney, formatNumber, type Locale } from "@willowsum/i18n";
import type { BatchDetail, FileParse, Readiness } from "./api.ts";
import type { DecisionInput, Duplicate, FileRow, FileReview, ReviewFilter, ReviewRow } from "./reviewApi.ts";

/**
 * IMP-08@PoC b) (wave 2, row 137): the pure part of the step «Перевірка розпізнавання». Which files are reviewed, the
 * banners of a file (IMP-08 FR 9: control-sum mismatch, card sign, formulas, hidden sheets, unchecked balance, no
 * transactions; the order of day and month; the gap in the history), the two lists of the panel and how a row is shown.
 * No money is computed: an amount, a difference and a balance are the API's decimal texts, formatted for display only.
 */
export interface ReviewFile {
  readonly fileId: string;
  readonly name: string;
  readonly rowCount: number | null;
  /** The statement's currency (the parse's checks), for the differences and balances the banners name. */
  readonly currency: string | null;
  /** The statement's closing balance and its end date (the parse's checks), for the choice about the balance. */
  readonly bounds?: {
    readonly start?: string | null;
    readonly end: string | null;
    readonly opening?: string | null;
    readonly closing: string | null;
    readonly currency: string | null;
  };
  /** The file's recipe was found but the format changed (IMP-08 FR 3, «Граничні випадки»). */
  readonly recipeChanged: boolean;
  /** IMP-14@import FR 5: the file is a corrected error file — its balance is not reconciled by design. */
  readonly corrected: boolean;
  /** IMP-15@main-flows FR 7: several accounts in columns, so a row of the file holds several rows of the review. */
  readonly wide?: boolean;
  readonly flags: NonNullable<NonNullable<FileParse["checks"]>["flags"]>;
  /** Of a file read by the new engine (ENG-08@engine FR 8): the open fields that change what is written. */
  readonly engine?: readonly { readonly field: string; readonly table: number | null }[];
}

/** The files with no account of their own that «Рахунки» decided not to import (IMP-08@main-flows FR 7). */
export function ownSkipped(decisions: readonly DecisionInput[]): ReadonlySet<string> {
  return new Set(
    decisions.flatMap((d) =>
      d.kind === "file-account" && d.account === "own" && d.action === "skip" ? [d.fileId] : [],
    ),
  );
}

/**
 * The files a user reviews: accepted, parsed and not skipped. IMP-08@main-flows FR 3, FR 8: «Файли» binds no account, so a
 * file with no account of its own — one with several accounts, or a table not yet decided on «Рахунки» — is reviewed like
 * any other: leaving it out showed «Питань немає» over rows nobody had looked at.
 */
export function reviewFiles(
  batch: BatchDetail,
  parse: ReadonlyMap<string, FileParse>,
  skipped: ReadonlySet<string> = new Set(),
): ReviewFile[] {
  return batch.fileList.flatMap((f) => {
    const p = parse.get(f.id);
    if (f.status !== "accepted" || !p || p.state !== "parsed" || skipped.has(f.id)) return [];
    // The contract leaves `checks` open: `engine` is there only for a file the new engine read.
    const engine = p.checks?.engine as { open?: NonNullable<ReviewFile["engine"]> } | undefined;
    return [
      {
        fileId: f.id,
        name: f.fileName,
        rowCount: p.rowCount,
        currency: p.checks?.currency ?? null,
        ...(p.checks?.bounds !== undefined && {
          bounds: p.checks.bounds as NonNullable<ReviewFile["bounds"]>,
        }),
        recipeChanged: p.recipe?.format === "changed",
        corrected: p.correction !== undefined,
        wide: (p.checks?.accounts as { source?: string } | undefined)?.source === "wide",
        flags: p.checks?.flags ?? [],
        ...(engine && { engine: engine.open ?? [] }),
      },
    ];
  });
}

export type FlagCode = ReviewFile["flags"][number]["code"];
export type HistoryStatus = NonNullable<Readiness["files"][number]["history"]>;

export interface FlagBanner {
  readonly kind: "flag";
  readonly code: FlagCode;
  readonly severity: "block" | "review";
  /** Still waits for the person's decision (readiness lists it); a confirmed one stays as a note. */
  readonly open: boolean;
  readonly difference: string | null;
  readonly positive: number | null;
  readonly negative: number | null;
  readonly choices: readonly ("update" | "keep")[];
}
export interface DateOrderBanner {
  readonly kind: "date-order";
}
export interface HistoryBanner {
  readonly kind: "history";
  readonly history: HistoryStatus;
}
export type Banner = FlagBanner | DateOrderBanner | HistoryBanner;

/** The account's own flag (`foreign-account`) is decided on the previous step (IMP-05 FR 4), so it is not shown here. */
export function bannersOf(file: ReviewFile, readiness: Readiness): Banner[] {
  const plan = readiness.files.find((f) => f.fileId === file.fileId);
  // Blocking: the refusal's flags (the control-sum mismatch). IMP-05@main-flows FR 6: the others wait with the system's
  // variant (`openFlags`), they never block the apply.
  const open = [
    ...readiness.refusals.flatMap((r) =>
      r.code === "flags" ? r.files.filter((f) => f.fileId === file.fileId).flatMap((f) => f.flags) : [],
    ),
    ...(plan?.openFlags ?? []).map((code) => ({ code, choices: undefined })),
  ];
  const flags: Banner[] = file.flags
    .filter((f) => f.code !== "foreign-account")
    .map((f) => {
      const waiting = open.find((o) => o.code === f.code);
      return {
        kind: "flag",
        code: f.code,
        severity: f.severity,
        open: waiting !== undefined,
        difference: f.difference ?? null,
        positive: f.positive ?? null,
        negative: f.negative ?? null,
        choices: waiting?.choices ?? [],
      };
    });
  const dateOrder =
    (plan?.system?.["date-order"] ?? 0) > 0 ||
    readiness.refusals.some(
      (r) => r.code === "clarifications" && r.files.some((f) => f.fileId === file.fileId && f.dateOrder),
    );
  const history = readiness.files.find((f) => f.fileId === file.fileId)?.history;
  return [
    ...(dateOrder ? [{ kind: "date-order" as const }] : []),
    ...flags,
    ...(history && (history.status === "gap" || history.status === "overlap")
      ? [{ kind: "history" as const, history }]
      : []),
  ];
}

/** The question tab lists these states, in this order (the API filters by one state); the other tab lists all rows. */
export const QUESTION_FILTERS: readonly ReviewFilter[] = ["needs-clarification", "needs-review", "error"];

/**
 * IMP-19@main-flows AC1: a file with more rows than this shows only the rows with a question; the server refuses
 * the other lists (`REVIEW_QUESTIONS_ONLY_ROWS`), the screen does not offer them.
 */
export const QUESTIONS_ONLY_ROWS = 20_000;

export const isLargeFile = (review: FileReview): boolean => review.counts.rows > QUESTIONS_ONLY_ROWS;

export function questionCount(review: FileReview): number {
  const s = review.counts.states;
  return s["needs-clarification"] + s["needs-review"] + s.error;
}

export type Tab = "questions" | "all";

/** What a row of the list shows: its values (when read), its state and its marks. */
export interface RowView {
  readonly row: ReviewRow;
  readonly date: string | null;
  readonly text: string | null;
  readonly amount: string | null;
  readonly duplicate: Duplicate | null;
}

export function dateText(locale: Locale, iso: string | null): string | null {
  if (iso === null) return null;
  try {
    return formatDate(locale, iso);
  } catch {
    return iso;
  }
}

/** The first leg is the row's amount; its currency is the leg's, else the row's. */
export function amountText(locale: Locale, v: FileRow | undefined): string | null {
  const leg = v?.legs[0];
  if (!v || !leg) return null;
  const currency = leg.currency ?? v.currency;
  return currency ? formatMoney(locale, leg.amount, currency) : formatNumber(locale, leg.amount);
}

export function rowViews(
  locale: Locale,
  rows: readonly ReviewRow[],
  values: ReadonlyMap<number, FileRow>,
  duplicates: ReadonlyMap<number, Duplicate>,
): RowView[] {
  return rows.map((row) => {
    const v = values.get(row.row);
    return {
      row,
      date: dateText(locale, v?.date ?? null),
      text: v?.counterparty ?? v?.description ?? null,
      amount: amountText(locale, v),
      duplicate: duplicates.get(row.row) ?? null,
    };
  });
}

/** IMP-04: how many rows of each kind the apply would not write as new ones. */
export function duplicateCounts(items: readonly Duplicate[]): ReadonlyMap<Duplicate["kind"], number> {
  const out = new Map<Duplicate["kind"], number>();
  for (const d of items) out.set(d.kind, (out.get(d.kind) ?? 0) + 1);
  return out;
}
