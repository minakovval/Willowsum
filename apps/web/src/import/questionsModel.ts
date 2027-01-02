import type { Readiness } from "./api.ts";
import type { Reading } from "./engine/readingApi.ts";
import type { Duplicate, DecisionInput, FileReview, ReviewRow } from "./reviewApi.ts";
import type { ReviewFile } from "./reviewModel.ts";

/**
 * IMP-08@main-flows FR 12 (G16): the pure part of the step «Перевірка» — which questions a batch asks and what is
 * chosen in each. A question exists only when the answer changes the data that will be written; a row with no doubt
 * is not here. Nothing is computed from money: counts and texts come from the API's answers.
 */
export type DateOrder = "dmy" | "mdy";
export type Decimal = "," | ".";
export type SignAction = "accept" | "flip-sign";
export type BalanceChoice = "update" | "keep";

interface Base {
  readonly id: string;
  readonly fileId: string;
  /** The row «Відкрити файл» shows the original at (FR 12); `null` — the start of the file. */
  readonly row: number | null;
  /** Without an answer «Застосувати» waits (the foreign account, the control-sum mismatch). */
  readonly blocking: boolean;
}
export interface AccountQuestion extends Base {
  readonly kind: "account";
  readonly answered: boolean;
  readonly reasons: readonly { kind: "iban" | "card" | "currency"; file: string; account: string }[];
}
export interface DateOrderQuestion extends Base {
  readonly kind: "date-order";
  readonly selected: DateOrder;
  /** The order the engine chose by itself (the variant marked «вибір системи»). */
  readonly system: DateOrder;
  /** The cell as the file prints it and its two readings (ISO dates), the ground and how many dates the answer covers. */
  readonly example: { readonly cell: string; readonly dmy: string; readonly mdy: string };
  readonly dates: number | null;
}
export interface NumberQuestion extends Base {
  readonly kind: "number";
  readonly selected: Decimal | null;
  readonly system: Decimal | null;
  readonly sample: {
    readonly cell: string;
    readonly readings: readonly { decimal: Decimal; value: string }[];
  };
  readonly rows: number;
  /** The sample row the file-wide answer is sent with. */
  readonly sampleRow: number;
}
export interface SignQuestion extends Base {
  readonly kind: "sign";
  readonly selected: SignAction;
  readonly rows: number;
  /** The first rows asked about. */
  readonly sample: FileData["signRows"];
}
export interface DuplicatesQuestion extends Base {
  readonly kind: "duplicates";
  readonly pairs: number;
  readonly doubtful: number;
  /** The rows the apply keeps once («Залишити по одній»): the sure matches. */
  readonly kept: number;
  readonly repeats: number;
}
/** Why a row cannot be imported, as far as the review tells; `unknown` — a code this screen does not know. */
export type ErrorReason =
  | "unreadable"
  | "no-date"
  | "no-amount"
  | "no-date-amount"
  | "currency"
  | "currency-unfit"
  | "currency-conflict"
  | "fee"
  | "fee-basis"
  | "fee-other"
  | "too-precise"
  | "account"
  | "text"
  | "unknown";

type ReasonRow = Pick<ReviewRow, "issue" | "issueDetail" | "unread" | "flags" | "currencyMark">;

/**
 * IMP-02 FR 10 (#2411): the currency of the row and the one its column's name writes disagree — both, to be named. The
 * API marks it with a code as `text` among `candidates`; a sign several currencies print is no code.
 */
export function currencyConflict(
  row: Pick<ReviewRow, "flags" | "currencyMark">,
): { readonly named: string; readonly own: string } | null {
  const mark = row.currencyMark;
  if (!mark || !row.flags.includes("currency-ambiguous") || !/^[A-Z]{3}$/.test(mark.text)) return null;
  const named = mark.candidates.filter((code) => code !== mark.text);
  return named.length > 0 && mark.candidates.includes(mark.text)
    ? { named: named.join(", "), own: mark.text }
    : null;
}

export function reasonOf(row: ReasonRow): ErrorReason {
  const detail: string | null = row.issueDetail;
  switch (row.issue as string | null) {
    case "unreadable":
      return row.unread ?? (detail === null ? "unreadable" : "unknown");
    case "currency":
      if (currencyConflict(row)) return "currency-conflict";
      // A currency that is there but does not suit the account is not «немає валюти».
      return row.flags.includes("currency-missing") ? "currency" : "currency-unfit";
    case "fee":
      if (detail === "fee-basis") return "fee-basis";
      return row.flags.includes("fee-unreadable") ? "fee" : "fee-other";
    case "too-precise":
      return "too-precise";
    case "account":
      return "account";
    case "text":
      return "text";
    default:
      return "unknown";
  }
}

const reasonsOf = (rows: readonly ReviewRow[]): ErrorsQuestion["reasons"] => {
  const counts = new Map<ErrorReason, number>();
  for (const r of rows) counts.set(reasonOf(r), (counts.get(reasonOf(r)) ?? 0) + 1);
  return [...counts].map(([reason, count]) => ({ reason, count }));
};

export interface ErrorsQuestion extends Base {
  readonly kind: "errors";
  readonly rows: number;
  readonly excluded: boolean;
  /** IMP-01@PoC FR 11: the rows with an error (none once they are skipped) and how many have each reason. */
  readonly errors: readonly ReviewRow[];
  readonly reasons: readonly { readonly reason: ErrorReason; readonly count: number }[];
}
export interface ChecksumQuestion extends Base {
  readonly kind: "checksum";
  readonly selected: BalanceChoice | null;
  readonly difference: string | null;
  readonly choices: readonly BalanceChoice[];
  /** IMP-17@engine: nothing is asked — the server says what the account's balance gets; null: the person chooses. */
  readonly auto: NonNullable<Readiness["files"][number]["balanceAuto"]> | null;
}
/** The rows of a file read by the new engine that the person is asked to look at. */
export interface LookedQuestion extends Base {
  readonly kind: "looked";
}
export interface FlagQuestion extends Base {
  readonly kind: "flag";
  readonly code: ReviewFile["flags"][number]["code"];
  readonly confirmed: boolean;
  readonly difference: string | null;
  readonly positive: number | null;
  readonly negative: number | null;
}
export interface HistoryQuestion extends Base {
  readonly kind: "history";
  readonly history: NonNullable<Readiness["files"][number]["history"]>;
}
export type Question =
  | AccountQuestion
  | DateOrderQuestion
  | NumberQuestion
  | SignQuestion
  | DuplicatesQuestion
  | ErrorsQuestion
  | ChecksumQuestion
  | FlagQuestion
  | HistoryQuestion
  | LookedQuestion;

/** What the step reads about one file besides the batch's readiness. */
export interface FileData {
  readonly review: FileReview;
  /** The new engine's reading of a file with an open field (ENG-08@engine FR 2). */
  readonly reading?: Reading | null;
  readonly duplicates: readonly Duplicate[];
  /** The server's count of the rows of the file the apply would write, by account; null or absent — not known. */
  readonly toWrite?: readonly { readonly accountId: string; readonly rows: number }[] | null | undefined;
  /** The first rows with a clarification (a page), for the number question's sample. */
  readonly clarifying: readonly ReviewRow[];
  /** The first row with an error (the first skipped one once they are skipped), for «Відкрити файл». */
  readonly firstError: { readonly row: number } | null;
  /** All the rows with an error that «Пропустити» may leave out. */
  readonly errorRows: readonly ReviewRow[];
  /** The file's row the date question's example stands in, if found. */
  readonly dateRow: number | null;
  readonly firstSign: number | null;
  /** The rows with an unconfirmed sign (a page), shown in the question. */
  readonly signRows: readonly Pick<ReviewRow, "row" | "fileRow">[];
  readonly decisions: readonly DecisionInput[];
}

const decimalOf = (v: unknown): Decimal | null => {
  const d = typeof v === "object" && v !== null ? (v as Record<string, unknown>)["decimal"] : v;
  return d === "," || d === "." ? d : null;
};

/** The order of day and month the engine only assumed (no date over 12 in the file), with a cell that tells the orders apart. */
export function dateExample(review: FileReview): {
  system: DateOrder;
  cell: string;
  dmy: string;
  mdy: string;
  dates: number | null;
} | null {
  const dates = review.analysis.dates;
  if (!dates?.flags.includes("date-order-assumed")) return null;
  const order = (h: { value: unknown }): string | null => {
    const v = h.value;
    return typeof v === "object" && v !== null ? ((v as Record<string, string>)["order"] ?? null) : null;
  };
  const byOrder = new Map<string, { examples: readonly { cell: string; reads: string | null }[] }>(
    [dates.chosen, ...dates.alternatives].flatMap((h) => {
      const o = order(h);
      return o ? [[o, h] as const] : [];
    }),
  );
  const dmy = byOrder.get("dmy");
  const mdy = byOrder.get("mdy");
  const index = dmy?.examples.findIndex((e, i) => {
    const other = mdy?.examples[i]?.reads;
    return e.reads !== null && other != null && e.reads !== other;
  });
  if (!dmy || !mdy || index === undefined || index < 0) return null;
  return {
    system: order(dates.chosen) === "mdy" ? "mdy" : "dmy",
    cell: dmy.examples[index]!.cell,
    dmy: dmy.examples[index]!.reads!,
    mdy: mdy.examples[index]!.reads!,
    dates: dates.evidence.find((e) => e.code === "no-day-over-12")?.count ?? null,
  };
}

function dateQuestion(file: ReviewFile, review: FileReview, data: FileData): DateOrderQuestion | null {
  const ex = dateExample(review);
  if (!ex) return null;
  const answered = data.decisions.find((d) => d.kind === "date-order" && d.fileId === file.fileId);
  return {
    id: `date-order:${file.fileId}`,
    kind: "date-order",
    fileId: file.fileId,
    row: data.dateRow,
    blocking: false,
    selected: answered?.kind === "date-order" ? answered.order : ex.system,
    system: ex.system,
    example: { cell: ex.cell, dmy: ex.dmy, mdy: ex.mdy },
    dates: ex.dates,
  };
}

/** The decimal separator of the amounts the engine cannot tell: one answer for the whole file (the reading with `applyToFile`). */
function numberQuestion(file: ReviewFile, review: FileReview, data: FileData): NumberQuestion | null {
  const sample = data.clarifying.find((r) => (r.reading?.readings.length ?? 0) === 2);
  if (!sample?.reading) return null;
  const readings = sample.reading.readings.flatMap((r) => {
    const decimal = decimalOf(r);
    return decimal ? [{ decimal, value: r.value }] : [];
  });
  const answered = data.decisions.find(
    (d) => d.kind === "reading" && d.fileId === file.fileId && d.applyToFile,
  );
  const byValue = (value: string | null | undefined) => readings.find((r) => r.value === value)?.decimal;
  const system = byValue(sample.reading.chosen) ?? decimalOf(review.analysis.numbers?.chosen.value);
  return {
    id: `number:${file.fileId}`,
    kind: "number",
    fileId: file.fileId,
    row: sample.row,
    blocking: false,
    selected:
      (answered?.kind === "reading" ? byValue(answered.value) : undefined) ??
      (readings.some((r) => r.decimal === system) ? system : null),
    system: readings.some((r) => r.decimal === system) ? (system ?? null) : null,
    sample: { cell: sample.reading.cell, readings },
    rows: review.counts.states["needs-clarification"],
    sampleRow: sample.row,
  };
}

/** The questions of the batch in the order they are asked: the account and the sums first, then what the file's rows ask. */
export function questionsOf(
  files: readonly ReviewFile[],
  data: ReadonlyMap<string, FileData>,
  readiness: Readiness,
): Question[] {
  const out: Question[] = [];
  for (const file of files) {
    const d = data.get(file.fileId);
    if (!d) continue;
    const { review } = d;
    const plan = readiness.files.find((f) => f.fileId === file.fileId);
    const refusal = readiness.refusals.flatMap((r) => (r.code === "confirm-account" ? r.files : []));
    const mismatch = refusal.find((r) => r.fileId === file.fileId && !r.missing);
    if (mismatch || file.flags.some((f) => f.code === "foreign-account"))
      out.push({
        id: `account:${file.fileId}`,
        kind: "account",
        fileId: file.fileId,
        row: null,
        blocking: mismatch !== undefined,
        answered: mismatch === undefined,
        reasons: mismatch?.reasons ?? [],
      });
    const open = readiness.refusals.flatMap((r) =>
      r.code === "flags" ? r.files.filter((f) => f.fileId === file.fileId).flatMap((f) => f.flags) : [],
    );
    const sum = file.flags.find((f) => f.code === "checksum-mismatch");
    if (sum) {
      const waiting = open.find((f) => f.code === "checksum-mismatch");
      const answered = d.decisions.find((x) => x.kind === "balance" && x.fileId === file.fileId);
      out.push({
        id: `checksum:${file.fileId}`,
        kind: "checksum",
        fileId: file.fileId,
        row: null,
        blocking: waiting !== undefined,
        selected: answered?.kind === "balance" ? answered.choice : (plan?.balance ?? null),
        difference: sum.difference ?? null,
        // «keep» is the one choice every mismatch takes.
        choices: plan?.balanceChoices ?? waiting?.choices ?? ["keep"],
        auto: plan?.balanceAuto ?? null,
      });
    }
    // ENG-07@engine FR 14: the rows of a settled reading wait to be looked at; with a sum that does not add up the
    // same card asks both.
    // Of a file read the old way the same refusal speaks of its error rows.
    const unlooked =
      file.engine?.length === 0 &&
      readiness.refusals.some(
        (r) => r.code === "review-rows" && r.files.some((f) => f.fileId === file.fileId),
      );
    if (unlooked && !sum)
      out.push({
        id: `looked:${file.fileId}`,
        kind: "looked",
        fileId: file.fileId,
        row: null,
        blocking: true,
      });
    // IMP-08@engine FR 3: of a file read by the new engine the date order, the number and the sign are asked by its
    // confirmation card alone.
    const date = file.engine ? null : dateQuestion(file, review, d);
    if (date) out.push(date);
    const number = file.engine ? null : numberQuestion(file, review, d);
    if (number) out.push(number);
    if (!file.engine && review.signGroup.rows > 0)
      out.push({
        id: `sign:${file.fileId}`,
        kind: "sign",
        fileId: file.fileId,
        row: d.firstSign,
        blocking: false,
        selected: review.signGroup.action === "flip-sign" ? "flip-sign" : "accept",
        rows: review.signGroup.rows,
        sample: d.signRows,
      });
    const kept = d.duplicates.filter((x) => x.kind !== "repeat");
    if (kept.length > 0) {
      const doubtful = kept.filter((x) => x.kind === "possible-duplicate");
      out.push({
        id: `duplicates:${file.fileId}`,
        kind: "duplicates",
        fileId: file.fileId,
        row: (doubtful[0] ?? kept[0])!.row,
        blocking: false,
        pairs: kept.length,
        doubtful: doubtful.length,
        kept: kept.length - doubtful.length,
        repeats: d.duplicates.length - kept.length,
      });
    }
    const errors = review.counts.states.error;
    // The answer is «пропустимо»: one exclusion per row; the question stays, answered, once no row is left to ask about.
    const skipped = d.decisions.filter(
      (x) => x.kind === "row" && x.fileId === file.fileId && x.action === "exclude",
    ).length;
    // While the card waits, no row is read yet: rows that wait for the answer are not rows that cannot be imported.
    if (!file.engine?.length && (errors > 0 || (skipped > 0 && d.firstError)))
      out.push({
        id: `errors:${file.fileId}`,
        kind: "errors",
        fileId: file.fileId,
        row: d.firstError?.row ?? null,
        blocking: errors > 0,
        rows: errors > 0 ? errors : skipped,
        excluded: errors === 0,
        errors: d.errorRows,
        reasons: reasonsOf(d.errorRows),
      });
    const stillOpen = new Set([...open.map((f) => f.code), ...(plan?.openFlags ?? [])]);
    for (const f of file.flags) {
      if (f.code === "foreign-account" || f.code === "checksum-mismatch") continue;
      // IMP-05@main-flows FR 4: these marks are facts on the file card on «Файли», not questions.
      if (CARD_FACTS.includes(f.code)) continue;
      out.push({
        id: `flag:${file.fileId}:${f.code}`,
        kind: "flag",
        fileId: file.fileId,
        row: null,
        blocking: false,
        code: f.code,
        confirmed: !stillOpen.has(f.code),
        difference: f.difference ?? null,
        positive: f.positive ?? null,
        negative: f.negative ?? null,
      });
    }
    const history = plan?.history;
    if (history && (history.status === "gap" || history.status === "overlap"))
      out.push({
        id: `history:${file.fileId}`,
        kind: "history",
        fileId: file.fileId,
        row: null,
        blocking: false,
        history,
      });
  }
  return out;
}

/** Flags that the file card states as facts (IMP-05@main-flows FR 4). */
export const CARD_FACTS: readonly string[] = ["formula-cells", "hidden-sheets", "balance-not-checked"];

/** Rows read without a doubt: the file's rows less those a question names (the summary under the heading). */
export function clearRows(files: readonly ReviewFile[], data: ReadonlyMap<string, FileData>): number {
  let rows = 0;
  for (const f of files) {
    const c = data.get(f.fileId)?.review.counts;
    if (c) rows += c.states.ok;
  }
  return rows;
}

/**
 * IMP-08@main-flows FR 6: how many transactions «Застосувати» will add and to how many accounts, by the server's count for
 * every file; null — a file has no count, or nothing would be added: then no number is shown.
 */
export function toBeWritten(
  files: readonly Pick<ReviewFile, "fileId">[],
  data: ReadonlyMap<string, Pick<FileData, "toWrite">>,
): { readonly rows: number; readonly accounts: number } | null {
  let rows = 0;
  const accounts = new Set<string>();
  for (const f of files) {
    const written = data.get(f.fileId)?.toWrite;
    if (!written) return null;
    for (const w of written) {
      rows += w.rows;
      if (w.rows > 0) accounts.add(w.accountId.toLowerCase());
    }
  }
  return rows > 0 ? { rows, accounts: accounts.size } : null;
}

/** Rows the account already has, which «Застосувати» will not add (the API's «held»: a merge and a repeat inside the file are written). */
export function heldRows(data: ReadonlyMap<string, FileData>): number {
  let rows = 0;
  for (const d of data.values())
    rows += d.duplicates.filter(
      (x) => x.kind === "already-imported" || (x.kind === "duplicate" && !x.merge),
    ).length;
  return rows;
}

/** The answers to the questions of a file, as the decisions the API takes (the account, the balance, the sign, the order…). */
export const decisionOf = {
  account: (fileId: string): DecisionInput => ({ kind: "account", fileId }),
  dateOrder: (fileId: string, order: DateOrder): DecisionInput => ({ kind: "date-order", fileId, order }),
  number: (fileId: string, row: number, value: string): DecisionInput => ({
    kind: "reading",
    fileId,
    row,
    value,
    applyToFile: true,
  }),
  sign: (fileId: string, action: SignAction): DecisionInput => ({
    kind: "group",
    fileId,
    group: "review",
    action,
  }),
  balance: (fileId: string, choice: BalanceChoice): DecisionInput => ({ kind: "balance", fileId, choice }),
  flag: (fileId: string, code: FlagQuestion["code"]): DecisionInput => ({ kind: "flag", fileId, code }),
};
