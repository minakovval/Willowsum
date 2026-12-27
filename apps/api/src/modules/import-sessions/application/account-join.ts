import { Decimal } from "@willowsum/domain-kernel";
import { historyGap } from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 21: several statement files of one batch that are one account over different periods. Pure: no
 * clock, no I/O. «proven» — the balances agree at every border and the files may be one row without asking; «offered» —
 * they look like one account, but the proof is missing or contradicts, so the person is asked.
 */
export const JOIN_REASONS = [
  "bank-unknown",
  "bank-mismatch",
  "currency-unknown",
  "currency-mismatch",
  "number-mismatch",
  "period-unknown",
  "overlap",
  "balance-unknown",
  "balance-mismatch",
  "zero-balance",
] as const;
export type JoinReason = (typeof JOIN_REASONS)[number];

export interface JoinGroup {
  /** In the order of their periods. */
  readonly fileIds: readonly string[];
  readonly status: "proven" | "offered";
  /** Why the group is only offered; empty — proven. */
  readonly reasons: readonly JoinReason[];
  /** The days between two periods which no file of the group covers. */
  readonly gaps: readonly { readonly from: string; readonly to: string }[];
  /** Operations proven to be in two files of the group, on the borders where the later one repeats a day. */
  readonly repeatedRows: number;
}

/** A control which failed makes the file's balances prove nothing. */
const BALANCE_CONTROLS: ReadonlySet<string> = new Set([
  "balance-chain",
  "balance-equation",
  "opening-balance",
  "closing-balance",
]);

interface Candidate {
  readonly fileId: string;
  readonly bank: string | null;
  readonly currency: string | null;
  readonly mask: string | null;
  /** Every number the file prints, as one text; null — it prints none (or its checks are older than the field). */
  readonly numbers: string | null;
  readonly start: string | null;
  readonly end: string | null;
  readonly opening: string | null;
  readonly closing: string | null;
  readonly beforeLastDay: string | null;
  readonly firstDayAmounts: readonly string[] | null;
  readonly lastDayAmounts: readonly string[] | null;
}

/**
 * Ids of the files a decision of this batch already speaks of: they are never regrouped. A default the screen saved
 * (`byDefault`) is no answer of the person and speaks of none.
 */
function decidedFiles(decisions: readonly Decided[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const { decision: d } of decisions) {
    if (d.kind !== "file-account" || d.account !== OWN_ACCOUNT || d.byDefault) continue;
    ids.add(d.fileId);
    if (d.intoFile !== undefined) ids.add(d.intoFile);
  }
  return ids;
}

function candidateOf(f: FileReview): Candidate {
  const { checks } = f;
  const known = !(checks.controls ?? []).some((c) => c.status === "mismatch" && BALANCE_CONTROLS.has(c.kind));
  const { bounds } = checks;
  // Operations outside the printed period, or a period printed backwards: its dates prove no order of the files.
  const dated =
    !(checks.controls ?? []).some((c) => c.kind === "period" && c.status === "mismatch") &&
    !(bounds.start && bounds.end && bounds.start > bounds.end);
  return {
    fileId: f.batchFileId,
    bank: checks.detected?.bank ?? null,
    currency: checks.currency,
    mask: checks.detected?.mask ?? null,
    numbers: checks.detected?.numbers?.join("|") ?? checks.detected?.mask ?? null,
    start: dated ? bounds.start : null,
    end: dated ? bounds.end : null,
    opening: known ? bounds.opening : null,
    // ENG-07@engine FR 12: a typed figure orders no files.
    closing: known && !bounds.closingEntered ? bounds.closing : null,
    beforeLastDay: known ? (bounds.beforeLastDay ?? null) : null,
    firstDayAmounts: bounds.firstDayAmounts ?? null,
    lastDayAmounts: bounds.lastDayAmounts ?? null,
  };
}

/** Splits files that name two different values of `of`; a file that names none then belongs to neither. */
function splitBy(files: Candidate[], of: (c: Candidate) => string | null): Candidate[][] {
  const byValue = new Map<string, Candidate[]>();
  for (const f of files) {
    const value = of(f);
    if (value === null) continue;
    const list = byValue.get(value);
    if (list) list.push(f);
    else byValue.set(value, [f]);
  }
  return byValue.size > 1 ? [...byValue.values()] : [files];
}

const order = (a: Candidate, b: Candidate): number => {
  const key = (c: Candidate) => `${c.start ?? "~"}|${c.end ?? "~"}|${c.fileId}`;
  return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
};

/** Every operation of the earlier file's last day is among the later file's first day; null — a day is not known. */
function repeats(previous: Candidate, next: Candidate): boolean | null {
  if (previous.lastDayAmounts === null || next.firstDayAmounts === null) return null;
  const left = next.firstDayAmounts.map((v) => new Decimal(v));
  return previous.lastDayAmounts.every((v) => {
    const at = left.findIndex((x) => x.eq(v));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

interface Border {
  /** Why the balance does not prove the two statements one account; null — it does. */
  readonly reason: JoinReason | null;
  /** The operations of a day both files hold, proven by the balance before it; 0 — none proven. */
  readonly repeatedRows: number;
}

/** The border of two statements, the earlier one first. */
function atBorder(previous: Candidate, next: Candidate): Border {
  const unproven = (reason: JoinReason): Border => ({ reason, repeatedRows: 0 });
  if (!previous.end || !next.start) return unproven("period-unknown");
  if (next.start < previous.end) return unproven("overlap");
  // The later file may repeat the earlier one's last day: its opening is then the balance before that day.
  const repeated = next.start === previous.end && repeats(previous, next);
  const earlier = repeated ? previous.beforeLastDay : previous.closing;
  if (next.opening === null || earlier === null) return unproven("balance-unknown");
  const opening = new Decimal(next.opening);
  if (!opening.eq(earlier)) return unproven("balance-mismatch");
  // The day may be repeated, its operations are not known: the closing balance may already have them.
  if (repeated === null) return unproven("balance-unknown");
  return {
    // Two cards both at 0.00 agree by chance: nothing moved between them that could tell them apart.
    reason: opening.isZero() ? "zero-balance" : null,
    repeatedRows: repeated ? previous.lastDayAmounts!.length : 0,
  };
}

const differ = (files: readonly Candidate[], of: (c: Candidate) => string | null): boolean =>
  new Set(files.map(of).filter((v) => v !== null)).size > 1;

function judge(files: Candidate[]): JoinGroup {
  const sorted = [...files].sort(order);
  const reasons = new Set<JoinReason>();
  const gaps: { from: string; to: string }[] = [];
  if (sorted.some((f) => f.bank === null)) reasons.add("bank-unknown");
  if (sorted.some((f) => f.currency === null)) reasons.add("currency-unknown");
  // `joinFiles` never puts two banks, currencies or single numbers together; the person may (`judgeFiles`). Files which
  // print several numbers, or a card in full, get here too.
  if (differ(sorted, (f) => f.bank)) reasons.add("bank-mismatch");
  if (differ(sorted, (f) => f.currency)) reasons.add("currency-mismatch");
  if (differ(sorted, (f) => f.numbers)) reasons.add("number-mismatch");
  if (sorted.some((f) => !f.start || !f.end)) reasons.add("period-unknown");
  // The file covering the latest day so far: the one the next file has to follow.
  let last = sorted[0]!;
  let repeatedRows = 0;
  for (const next of sorted.slice(1)) {
    const border = atBorder(last, next);
    if (border.reason) reasons.add(border.reason);
    repeatedRows += border.repeatedRows;
    const gap = historyGap(last, next);
    if (gap.status === "gap" && gap.range) gaps.push(gap.range);
    if (next.end && (!last.end || next.end >= last.end)) last = next;
  }
  return {
    fileIds: sorted.map((f) => f.fileId),
    status: reasons.size === 0 ? "proven" : "offered",
    reasons: JOIN_REASONS.filter((r) => reasons.has(r)),
    gaps,
    repeatedRows,
  };
}

/** One account each of these files, told by their checks alone — what joins a group the person already decided. */
export const judgeFiles = (files: readonly FileReview[]): JoinGroup => judge(files.map(candidateOf));

/**
 * The groups among the files still undecided: one account each, not bound to a space account, and of the same bank and
 * the same file form (`forms`: the form by batch file id; absent — not known, the file is in no group).
 */
export function joinFiles(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  forms: ReadonlyMap<string, string>,
): readonly JoinGroup[] {
  const decided = decidedFiles(decisions);
  const buckets = new Map<string, Candidate[]>();
  for (const f of reviews) {
    const form = forms.get(f.batchFileId);
    if (form === undefined || f.checks.accounts || f.accountId !== null || decided.has(f.batchFileId))
      continue;
    if ((f.checks.currencies?.length ?? 0) > 1) continue;
    const c = candidateOf(f);
    const key = JSON.stringify([c.bank, form]);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(c);
    else buckets.set(key, [c]);
  }
  return [...buckets.values()]
    .flatMap((b) => splitBy(b, (c) => c.currency))
    .flatMap((b) => splitBy(b, (c) => c.mask))
    .filter((b) => b.length > 1)
    .map(judge);
}

/** The form of a file: what its columns are, as its parse recorded them (the labels of its head may differ). */
export function formKey(format: { readonly columns: unknown; readonly header: readonly string[] }): string {
  return JSON.stringify([format.columns, format.header]);
}

/** What of a file's parse tells its form. */
export interface FormedParse {
  readonly batchFileId: string;
  readonly fileFormat?: Parameters<typeof formKey>[0] | null;
}

/** The forms {@link joinFiles} groups by, from the batch's parses: the step and the apply read the same ones. */
export function formsOf(parses: readonly FormedParse[]): ReadonlyMap<string, string> {
  return new Map(
    parses.flatMap((p) => (p.fileFormat ? [[p.batchFileId, formKey(p.fileFormat)] as const] : [])),
  );
}

/**
 * The files whose saved default (`byDefault`) no longer stands: each is proven one account with others now (`groups`),
 * and kept, the defaults would make an account per file. One rule for the step's rows and for the readiness.
 */
export function overtakenDefaults(
  decisions: readonly Decided[],
  groups: readonly JoinGroup[],
): ReadonlySet<string> {
  const proven = new Set(groups.flatMap((g) => (g.status === "proven" ? g.fileIds : [])));
  return new Set(
    decisions.flatMap(({ decision: d }) =>
      d.kind === "file-account" && d.byDefault && proven.has(d.fileId) ? [d.fileId] : [],
    ),
  );
}
