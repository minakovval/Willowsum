import { Decimal, type Money } from "@willowsum/domain-kernel";
import { decideIncoming, MATCH_WINDOW_DAYS, type ExistingTransaction } from "./matching.ts";

/**
 * The plan of an import batch against the account's transactions (IMP-04@PoC FR 1–6; wave 2 row 43), pure: what each
 * row of a statement file becomes when the batch is applied. Nothing here writes; the apply step does what the plan
 * says (and stores its result once per batch, FR 7).
 *
 * In order, for one account:
 * 1. FR 3 — the same file (by content) as one of an applied batch: every row «дубль — уже імпортовано», nothing created.
 * 1a. IMP-18@import FR 4 — the bank's operation identifier, when the format has a stable one (`operationKey`): the pair
 *    «account + identifier». A row whose identifier a transaction of the account holds, with the same amount and
 *    currency, is its duplicate whatever its date or description; with another amount it is written and stored as a
 *    doubtful pair with it (nothing is dropped on the identifier alone; a pair of two currencies is named by the plan,
 *    the store keeps none). Two sides with different identifiers are two
 *    operations: the key of step 2 never pairs them. A side without an identifier is judged by the key.
 * 2. FR 1, FR 4 — the duplicate key: account, primary date, amount, currency, normalized description, and the balance
 *    after the operation when both sides have one — its value first, then (a credit card only) its size: either basis
 *    of a card's balance (#654, #655). If the account has k transactions with a key and the file n rows,
 *    max(0, n − k) rows are imported and the first min(n, k) of them (in file order) are duplicates of those k. An
 *    existing «в обробці» (pending) one is a key match only for a pending row: a posted row replaces it (FR 6). A key
 *    match with a manual one not matched yet keeps the row merged into it as its link (`merge`, FR 5; #637 item 6); a
 *    transaction merged into another (`merged`) is a key match of its own row and nothing else. A row the key does not
 *    match is then tried with its legacy description (`legacyDescription`, #696) by the same rules.
 * 2a. IMP-05@main-flows FR 12 (#2485) — a row whose amount was filled from a column the person chose (`filled`) and no
 *    key matched is the duplicate of a transaction an earlier batch with such a choice wrote (`PlanInput.filledBefore`):
 *    the same date and description, another amount or currency. One to one.
 * 3. FR 2 — rows with the same key in the file (the balance left out) are all kept; the second and later get «повтор у
 *    файлі» and their occurrence number (`occurrence`, from 1 in file order, the duplicates of step 2 counted).
 * 4. FR 6 — a posted row replaces a pending one of a previous import on the account: the same currency and sign,
 *    amounts at most min(0.25, 10 % of the posted amount) apart in the account's currency (exact decimals), the posted date on the pending date or up to 10 days after it; the closest amount,
 *    then the closest date, then the earlier one.
 * 4a. IMP-01 FR 16 (owner, 2026-12-05) — a row the bank marked «в обробці» is written posted (in the balance at once) and
 *    keeps that origin (`bankStatus`): for the key and FR 6 it is a pending one — a completed row of a later statement
 *    replaces it (never a key match of it), the same «в обробці» row again is its duplicate, and a «Невдала» row of a
 *    later statement (`PlanInput.failed`) with its key (balance aside) reverses it (`revert`), so its amount leaves the
 *    balance. Done first, so the exact key wins over the FR 6 tolerance.
 * 5. FR 5 — the rule `decideIncoming` against the shown transactions of the account (not merged, not a side of a
 *    transfer, imported ones of other batches): a single manual one not matched yet — merged; any other match
 *    («Можливий дубль», also a pair of imported ones from different batches) — the row is imported to «До розбору»
 *    with the mark, nothing merged or hidden. When several rows would merge with one manual transaction, the row with
 *    the closest date merges and the others are «Можливий дубль» of it; a tie in the date — none merges, all are.
 */

export const REPLACE_WINDOW_DAYS = 10;
/**
 * FR 6: the tolerance's cap, in units of the account's currency. The tolerance is min(0.25, 10 % of the posted amount)
 * (Рішення власника (2026-11-20), п. 8), exact decimals, never rounded.
 */
export const REPLACE_TOLERANCE = "0.25";
/** FR 6: the tolerance's share of the posted row's amount (its absolute value). */
export const REPLACE_TOLERANCE_SHARE = "0.1";

/** FR 6: how far apart a pending amount and a posted one may be: min(0.25, 10 % of |posted|). */
export function replaceTolerance(posted: Decimal): Decimal {
  return Decimal.min(new Decimal(REPLACE_TOLERANCE), posted.abs().times(REPLACE_TOLERANCE_SHARE));
}

/** FR 6: whether the posted row `posted` may complete the pending one `pending` (bank amounts and dates). */
export function completes(
  posted: { readonly amount: Money; readonly date: string },
  pending: { readonly amount: Money; readonly date: string },
): boolean {
  const days = dayNumber(posted.date) - dayNumber(pending.date);
  return (
    posted.amount.currency === pending.amount.currency &&
    days >= 0 &&
    days <= REPLACE_WINDOW_DAYS &&
    posted.amount.amount.isNegative() === pending.amount.amount.isNegative() &&
    pending.amount.amount.minus(posted.amount.amount).abs().lte(replaceTolerance(posted.amount.amount))
  );
}
/**
 * The most transactions the FR 5 and FR 6 steps of one plan may look at (every row counts each transaction of its
 * window). Dense windows (thousands of pending ones or of one amount within days) make the plan rows × transactions;
 * past this bound the plan is refused, nothing planned, so one file never blocks the process for long.
 */
export const PLAN_WORK_MAX = 500_000;

/** The account's window is too large for one plan; nothing planned (the file is split into several). */
export class PlanTooLargeError extends Error {
  constructor() {
    super("The account has too many transactions in the window of the batch");
    this.name = "PlanTooLargeError";
  }
}

/** A row of a statement file as the parse gives it, for one account. */
export interface IncomingRow {
  /** The row of the file, from 1. */
  readonly row: number;
  /** The primary date (YYYY-MM-DD). */
  readonly date: string;
  /** Signed, in the account's currency (of its wallet). */
  readonly amount: Money;
  readonly description: string | null;
  /**
   * #696 (IMP-04 FR 1, IMP-02 FR 4): the description as the parse gave it before several description columns were
   * joined — the first description column's text alone. A row the key with `description` does not match is matched by
   * the key with this one too (a statement imported before the joined text keeps finding its transactions). Absent or
   * null — none (the same as `description`).
   */
  readonly legacyDescription?: string | null;
  /**
   * IMP-04 FR 1: `description` and `legacyDescription` as the mask of earlier imports stored them (it left some forms of
   * a number whole). Further keys, tried like the legacy one, so a file imported then adds no duplicate now; a number of
   * the row never reaches the books. Absent — the same.
   */
  readonly oldMaskDescription?: string;
  readonly oldMaskLegacyDescription?: string;
  /** IMP-04@main-flows FR 3: the table row's fingerprint over the text of the earlier mask. Absent — the same. */
  readonly oldSheetFingerprint?: string;
  /**
   * IMP-18@main-flows FR 1: the row is a row of the user's own table, written with this fingerprint (`fingerprintRows`).
   * Absent or null — a statement row.
   */
  readonly sheetFingerprint?: string | null;
  /**
   * IMP-18@import FR 4: the stable identifier of the operation the format gives, as a fixed-length digest
   * (`operationKey` of the application layer). Absent or null — the format has none: the row is judged by the key.
   */
  readonly operationKey?: string | null;
  /**
   * IMP-05@main-flows FR 9: the row's date, amount and description as the file gave them, when the person typed over one
   * of them. The duplicate rules compare these, as the transaction keeps them beside the typed values; the rules about
   * the person's own records (FR 5) take the row's values. Absent — the same.
   */
  readonly asRead?: { readonly date: string; readonly amount: Money; readonly description: string | null };
  /** The balance after the operation as printed; null — the file has none. */
  readonly balance: Money | null;
  readonly status: "posted" | "pending";
  /**
   * IMP-01 FR 16: the bank marked the row «в обробці» — written posted (owner, 2026-12-05) with this origin, so a later
   * statement's completed or «Невдала» row of the operation replaces or reverses it. Absent or null — none.
   */
  readonly bankStatus?: "processing" | null;
  /**
   * IMP-05@main-flows FR 12 (#2485): the amount came from the column the person chose, and the person did not say
   * «імпортувати все одно». Absent — an amount of the file or typed.
   */
  readonly filled?: true;
  /**
   * IMP-05@main-flows FR 12 (#2485): a filled row the person said «імпортувати все одно» of — written though the same
   * file was applied before. Absent — not so.
   */
  readonly consented?: true;
}

/** IMP-05@main-flows FR 12 (#2485): an applied batch with a column chosen for empty amounts, in this currency. */
export interface FilledBatch {
  readonly batchId: string;
  readonly currency: string;
}

/** A transaction of the account (transactions' `ImportCandidate`). */
/** IMP-04@main-flows FR 7: why a statement row and a transaction of the account are a doubtful pair (`bank-merge.ts`). */
export type DoubtReason = "date" | "amount" | "ambiguous" | "refund" | "transfer";

export interface KnownTransaction {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  /** FR 6: the amount the bank printed, when the person corrected `amount`; absent — `amount`. */
  readonly bankAmount?: Money;
  readonly date: string;
  readonly description: string | null;
  readonly balanceAfter: Money | null;
  readonly status: "posted" | "pending";
  /**
   * IMP-01 FR 16: the origin of an imported one — `processing`: the bank marked its row «в обробці» (posted, replaceable
   * by the completed row, reversed by a «Невдала» one); `failed`: the record of a «Невдала» row that reversed one
   * (hidden, no journal event; never matched). Absent or null — none.
   */
  readonly bankStatus?: "processing" | "failed" | null;
  readonly source: "manual" | "imported";
  readonly importBatchId: string | null;
  /** The file and its row it was imported from; absent — a manual one or unknown. */
  readonly importRow?: { readonly fileId: string; readonly row: number };
  readonly hidden: boolean;
  readonly transfer: boolean;
  readonly matched: boolean;
  /**
   * Merged into another transaction (a pending one replaced, FR 6): the same operation as the one it is merged into,
   * so still a key match of its own row; never merged, replaced or offered again. Absent — not merged.
   */
  readonly merged?: boolean;
  /**
   * IMP-04@main-flows FR 5 (G5): the transaction comes from the user's own table only (no statement source). A statement
   * row never matches it by the key and never takes it as «Можливий дубль»: the pair is judged by the merge of a statement
   * with a table (`pairSides`), in any import order. Absent — not so.
   */
  readonly sheet?: boolean;
  /** The table row's fingerprint (transactions `ImportCandidate`); with `statementSource` false it makes the row `sheet`. */
  readonly sheetFingerprint?: string | null;
  /** An imported one with a statement source; false with a fingerprint — a table row no statement is merged into. */
  readonly statementSource?: boolean;
  /** IMP-18@import FR 4: the digest of the bank's identifier the transaction was imported with; absent — none. */
  readonly operationKey?: string | null;
  /** IMP-18@main-flows FR 3: when the transaction was recorded (ISO instant); absent — unknown. */
  readonly createdAt?: string;
}

/** IMP-04@main-flows FR 5: from the user's table only — judged by the merge of a statement with a table, not the key. */
export const isSheetOnly = (t: Pick<KnownTransaction, "sheet" | "sheetFingerprint" | "statementSource">) =>
  t.sheet === true || (t.sheetFingerprint != null && t.statementSource === false);

export const ROW_OUTCOMES = [
  "import",
  "repeat",
  "duplicate",
  "already-imported",
  "merge",
  "possible-duplicate",
  "replace",
  "revert",
] as const;
export type RowOutcomeKind = (typeof ROW_OUTCOMES)[number];

interface Common {
  readonly row: number;
  /** FR 2: the row's occurrence among the rows of the file with its key, from 1; 2 and more — «повтор у файлі». */
  readonly occurrence: number;
  /**
   * IMP-04@main-flows FR 7, AC12 (`withDoubts`): a row written as a new transaction (`import`, `repeat`,
   * `possible-duplicate`) is a doubtful pair with these transactions of the account — both stay, the pair waits for a
   * decision. Absent — none.
   */
  readonly doubtful?: readonly { readonly with: string; readonly reason: DoubtReason }[];
}

export type RowOutcome = Common &
  (
    | /** A new transaction. */ { readonly kind: "import" }
    | /** FR 2: a new transaction marked «повтор у файлі» with `occurrence`. */ { readonly kind: "repeat" }
    | /** FR 1, FR 4: nothing created; it is this transaction of the account. */ {
        readonly kind: "duplicate";
        readonly of: string;
        /**
         * FR 5 (#637 item 6): `of` is a manual transaction not matched yet — the row is written and the manual one is
         * merged into it (the bank's identifier, text and date; the manual one's category and notes), still one
         * operation in the balance. Absent — nothing written.
         */
        readonly merge?: true;
      }
    | /** FR 3: nothing created; the same file was applied in this batch. */ {
        readonly kind: "already-imported";
        readonly batchId: string;
      }
    | /** FR 5: merged with this manual transaction (the row takes its category and notes; the bank's date and text stay). */ {
        readonly kind: "merge";
        readonly with: string;
      }
    | /** FR 5: a new transaction to «До розбору» with «Можливий дубль» of these. */ {
        readonly kind: "possible-duplicate";
        readonly candidates: readonly string[];
      }
    | /** FR 6: a new posted transaction in place of this pending one («замінено»). */ {
        readonly kind: "replace";
        readonly replaces: string;
      }
    | /**
       * IMP-01 FR 16: a «Невдала» row (of `PlanInput.failed`) of the operation this «в обробці» one was written for — it
       * is reversed (leaves the balance); nothing else is written.
       */ {
        readonly kind: "revert";
        readonly reverts: string;
      }
  );

export interface PlanInput {
  readonly batchId: string;
  readonly accountId: string;
  readonly rows: readonly IncomingRow[];
  /** FR 3: the applied batch whose file has the same content; null — none. */
  readonly sameFileAppliedIn: string | null;
  /** The account's transactions in `planWindow(rows)`. */
  readonly existing: readonly KnownTransaction[];
  /**
   * IMP-01 FR 16: the rows the bank marked «Невдала» (no transaction of their own); each one whose key (the balance
   * aside) is a «в обробці» transaction gets `revert`, the others no outcome. Absent — none.
   */
  readonly failed?: readonly IncomingRow[];
  /**
   * FR 4 (#655): the account is a credit card (accounts' kind «credit-card»): a balance that matches by neither value
   * also matches by its size (its statements may be stored in the debt basis or as printed, IMP-05 FR 6). Otherwise —
   * by value only.
   */
  readonly creditCard?: boolean;
  /**
   * IMP-05@main-flows FR 12 (#2485): the space's other applied batches that filled empty amounts from a column, one
   * entry for each currency chosen; read only for a file with a `filled` row. Absent — none.
   */
  readonly filledBefore?: readonly FilledBatch[];
  /**
   * IMP-05@main-flows FR 12 (#2545): planning consented rows of a file applied before — that batch and its file (or
   * files) of the same content. A consented row holds the transaction recorded from its own row there. Absent — none.
   */
  readonly ownFiles?: OwnFiles;
}

export interface OwnFiles {
  readonly batchId: string;
  readonly fileIds: readonly string[];
}

/** FR 1: the description as compared — Unicode NFKC, lower case, inner whitespace as one space, trimmed. */
export function normalizeDescription(text: string | null): string {
  return (text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

const bankAmount = (t: KnownTransaction) => t.bankAmount ?? t.amount;
/** The row as the bank gave it. */
const bankSide = (r: IncomingRow) => r.asRead ?? r;
const amountText = (m: Money) => `${m.currency} ${m.amount.toString()}`;
/**
 * FR 1, FR 4 (#654): the balance after the operation as the key compares it — its value first, then only its size. A
 * credit card's statement stored in the debt basis (IMP-05 FR 6, «inverted») and an overlapping one stored as printed
 * (its «знак картки» confirmed) print the same balances with opposite signs; their shared rows are the same operations.
 * The value goes first so that, in an account whose balance crosses zero, a row with +X never takes the transaction of
 * the row with −X of the same day, amount and description; the size only for a credit card (#655: on any other account
 * +X and −X are two operations).
 */
const balanceText = (m: Money) => `${m.currency} ${m.amount.toString()}`;
const balanceSize = (m: Money) => `|${m.currency} ${m.amount.abs().toString()}`;

/** FR 1 without the balance: account, primary date, amount, currency, normalized description. */
export function duplicateKey(
  accountId: string,
  side: { readonly date: string; readonly amount: Money; readonly description: string | null },
): string {
  return JSON.stringify([
    accountId,
    side.date,
    amountText(side.amount),
    normalizeDescription(side.description),
  ]);
}

/**
 * The row's further descriptions a stored transaction may hold, in the order they are tried: the earlier mask's text (the
 * most exact), the row's own, the earlier mask's legacy text, the legacy one; each text once.
 */
function textsOf(r: IncomingRow): readonly (string | null)[] {
  const further = [r.oldMaskLegacyDescription, r.legacyDescription].map((t) => t ?? undefined);
  const texts = [r.oldMaskDescription, bankSide(r).description, ...further];
  const seen = new Set<string>();
  return texts.map((text) => {
    if (text === undefined) return null;
    const normalized = normalizeDescription(text);
    if (seen.has(normalized)) return null;
    seen.add(normalized);
    return text;
  });
}

/** FR 1: every duplicate key of a row — by its text and by the texts earlier imports stored for it. */
export function duplicateKeys(accountId: string, r: IncomingRow): readonly string[] {
  return textsOf(r).flatMap((description) =>
    description === null ? [] : [duplicateKey(accountId, { ...bankSide(r), description })],
  );
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const LAST_DAY = "9999-12-31";
/** Never past the last day the books take: a year of five digits is no date for the candidates' read. */
const shiftDays = (date: string, days: number) =>
  new Date(Math.min(dayNumber(date) + days, dayNumber(LAST_DAY)) * 86_400_000).toISOString().slice(0, 10);

/** The dates the plan needs of the account: the rows' dates widened by the replacement window (it is the widest). */
export function planWindow(
  rows: readonly Pick<IncomingRow, "date" | "asRead">[],
): { readonly from: string; readonly to: string } | null {
  if (rows.length === 0) return null;
  // IMP-05@main-flows FR 9: a typed date never hides the transaction the file's own date is kept with.
  const dates = rows.flatMap((r) => (r.asRead ? [r.date, r.asRead.date] : [r.date])).sort();
  return {
    from: shiftDays(dates[0]!, -REPLACE_WINDOW_DAYS),
    to: shiftDays(dates[dates.length - 1]!, REPLACE_WINDOW_DAYS),
  };
}

const byDateThenId = (a: KnownTransaction, b: KnownTransaction) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.transactionId < b.transactionId ? -1 : 1;

export function planBatch(input: PlanInput): readonly RowOutcome[] {
  const ordered = [...input.rows].sort((a, b) => a.row - b.row);
  const keyOf = (r: IncomingRow) => duplicateKey(input.accountId, bankSide(r));
  // FR 2: the occurrence of each row among the file's rows with the same key (without the balance: two coffees of a
  // day are «повтор у файлі» even when the file prints a balance after each).
  const occurrence = new Map<number, number>();
  const seen = new Map<string, number>();
  for (const r of ordered) {
    const n = (seen.get(keyOf(r)) ?? 0) + 1;
    seen.set(keyOf(r), n);
    occurrence.set(r.row, n);
  }
  const occ = (r: IncomingRow) => occurrence.get(r.row)!;

  if (input.sameFileAppliedIn !== null) {
    const batchId = input.sameFileAppliedIn;
    return ordered.map((r) => ({ row: r.row, occurrence: occ(r), kind: "already-imported", batchId }));
  }

  // IMP-01 FR 16: the record of a «Невдала» row that reversed one is never matched (it is no operation).
  const existing = input.existing
    .filter((t) => t.accountId === input.accountId && t.bankStatus !== "failed" && !isSheetOnly(t))
    .sort(byDateThenId);
  // IMP-01 FR 16: a «в обробці» one (posted, owner 2026-12-05) is pending for the key and FR 6.
  const pendingLike = (t: {
    readonly status: "posted" | "pending";
    readonly bankStatus?: string | null | undefined;
  }) => t.status === "pending" || t.bankStatus === "processing";
  const classOf = (t: KnownTransaction) => (pendingLike(t) ? "pending" : "posted");
  // Indexes, so that the plan is linear in rows + transactions (a file has up to 20 000 rows, the window 50 000).
  const push = <K>(map: Map<K, KnownTransaction[]>, k: K, t: KnownTransaction) => {
    const list = map.get(k);
    if (list) list.push(t);
    else map.set(k, [t]);
  };
  const used = new Set<string>();
  // IMP-01 FR 16: a «Невдала» row reverses the «в обробці» one with its key (the balance aside): the first not taken, in
  // the order of (date, id); before the key and FR 6, so the exact key wins over the tolerance.
  const reverts: RowOutcome[] = [];
  if (input.failed && input.failed.length > 0) {
    const processing = new Map<string, KnownTransaction[]>();
    for (const t of existing)
      if (t.bankStatus === "processing" && t.source === "imported" && !t.merged && !t.transfer)
        push(processing, duplicateKey(input.accountId, { ...t, amount: bankAmount(t) }), t);
    for (const r of [...input.failed].sort((a, b) => a.row - b.row)) {
      const match = duplicateKeys(input.accountId, r)
        .flatMap((key) => processing.get(key) ?? [])
        .find(
          (t) =>
            !used.has(t.transactionId) &&
            // IMP-18@import FR 4: two identifiers are two operations.
            (!r.operationKey || !t.operationKey || r.operationKey === t.operationKey),
        );
      if (!match) continue;
      used.add(match.transactionId);
      reverts.push({ row: r.row, occurrence: 1, kind: "revert", reverts: match.transactionId });
    }
  }
  // FR 1, FR 4: by the key, each existing transaction is the duplicate of at most one row.
  const duplicateOf = new Map<number, string>();
  // IMP-05@main-flows FR 12, AC12 (#2545): of the very same file, the transaction a row itself was recorded as is that
  // row, consented or not — held before any other row claims it. The row number counts only in the file of the same
  // content (another file of the batch has rows of the same numbers); the key, so another currency or column is no match.
  if (input.ownFiles) {
    const batch = input.ownFiles.batchId.toLowerCase();
    const files = new Set(input.ownFiles.fileIds.map((id) => id.toLowerCase()));
    const own = new Map<number, KnownTransaction>();
    for (const t of existing)
      if (
        t.importRow &&
        t.importBatchId?.toLowerCase() === batch &&
        files.has(t.importRow.fileId.toLowerCase())
      )
        own.set(t.importRow.row, t);
    for (const r of ordered) {
      const t = r.consented ? own.get(r.row) : undefined;
      if (
        !t ||
        !duplicateKeys(input.accountId, r).includes(
          duplicateKey(input.accountId, { ...t, amount: bankAmount(t) }),
        )
      )
        continue;
      used.add(t.transactionId);
      duplicateOf.set(r.row, t.transactionId);
    }
  }
  // IMP-18@import FR 4: the identifier first, so the key of another row never takes the transaction it names.
  const byOperation = new Map<string, KnownTransaction[]>();
  for (const t of existing) if (t.operationKey) push(byOperation, t.operationKey, t);
  // The rows whose identifier a transaction holds with another amount: written, the pair kept for a decision.
  const otherAmount = new Map<number, string>();
  // Reversed by a «Невдала» row above: no longer an operation a row may be the duplicate of.
  const reversed = new Set(used);
  // IMP-05@main-flows FR 12 (#2545): an ordinary row takes its transaction before a filled one of the same key, consented
  // or not: a filled row never takes the ordinary one's transaction, and a consent never changes the ordinary row.
  const turn = (r: IncomingRow) => (r.consented ? 2 : r.filled ? 1 : 0);
  const claiming = [...ordered].sort((a, b) => turn(a) - turn(b));
  for (const r of claiming) {
    if (!r.operationKey || duplicateOf.has(r.row)) continue;
    const held = (byOperation.get(r.operationKey) ?? []).filter((t) => !reversed.has(t.transactionId));
    // A «в обробці» one is replaced by a posted row (FR 6), never its duplicate. The count k of n (FR 2) is the key's
    // rule: every row of a held identifier is its duplicate, a transaction no other row took first.
    const same = held.filter(
      (t) => bankSide(r).amount.equals(bankAmount(t)) && (pendingLike(r) || !pendingLike(t)),
    );
    const match = same.find((t) => !used.has(t.transactionId)) ?? same[0];
    if (match) {
      used.add(match.transactionId);
      duplicateOf.set(r.row, match.transactionId);
      continue;
    }
    const differs = held.find((t) => !bankSide(r).amount.equals(bankAmount(t)) && !pendingLike(t));
    if (differs) otherAmount.set(r.row, differs.transactionId);
  }
  // FR 1: by key, status and balance («*» — any balance), each in the order of (date, id), read from its head.
  const ANY = "*";
  const NONE = "-";
  const listKey = (key: string, status: string, balance: string) => JSON.stringify([key, status, balance]);
  const byKey = new Map<string, KnownTransaction[]>();
  const heads = new Map<string, number>();
  // IMP-18@import FR 4: a row with an identifier is compared by the key only with transactions without one (`bare`).
  const bare = (k: string) => `bare:${k}`;
  for (const t of existing) {
    const k = duplicateKey(input.accountId, { ...t, amount: bankAmount(t) });
    for (const key of t.operationKey ? [k] : [k, bare(k)]) {
      push(byKey, listKey(key, classOf(t), ANY), t);
      push(byKey, listKey(key, classOf(t), t.balanceAfter ? balanceText(t.balanceAfter) : NONE), t);
      if (t.balanceAfter && input.creditCard)
        push(byKey, listKey(key, classOf(t), balanceSize(t.balanceAfter)), t);
    }
  }
  /** The first transaction of a list not taken yet. */
  const head = (k: string): KnownTransaction | undefined => {
    const list = byKey.get(k);
    if (!list) return undefined;
    let i = heads.get(k) ?? 0;
    while (i < list.length && used.has(list[i]!.transactionId)) i++;
    heads.set(k, i);
    return list[i];
  };

  // FR 1, FR 4: an exact balance match first. A pending transaction is a key match only for a pending row (FR 6
  // otherwise).
  // Text by text (`textsOf`: the earlier mask's, the row's own, the legacy ones of #696), each over the rows still
  // without a match, the same balance passes.
  const textKeys = [0, 1, 2, 3].map((i) => (r: IncomingRow) => {
    const description = textsOf(r)[i] ?? null;
    return description === null && i !== 1
      ? null
      : duplicateKey(input.accountId, { ...bankSide(r), description });
  });
  const balancePasses = input.creditCard
    ? (["value", "size", "none"] as const)
    : (["value", "none"] as const);
  for (const [keyFor, pass] of textKeys.flatMap((keyFor) => balancePasses.map((p) => [keyFor, p] as const)))
    for (const r of claiming) {
      if (duplicateOf.has(r.row)) continue;
      const rowKey = keyFor(r);
      if (rowKey === null) continue;
      if (pass !== "none" && r.balance === null) continue;
      const balance =
        pass === "value"
          ? balanceText(r.balance!)
          : pass === "size"
            ? balanceSize(r.balance!)
            : r.balance === null
              ? ANY
              : NONE;
      const match = (pendingLike(r) ? ["posted", "pending"] : ["posted"])
        .map((status) => head(listKey(r.operationKey ? bare(rowKey) : rowKey, status, balance)))
        .filter((t): t is KnownTransaction => t !== undefined)
        .sort(byDateThenId)[0];
      if (!match) continue;
      used.add(match.transactionId);
      duplicateOf.set(r.row, match.transactionId);
    }

  let work = 0;
  const spend = (n: number) => {
    work += n;
    if (work > PLAN_WORK_MAX) throw new PlanTooLargeError();
  };
  // IMP-05@main-flows FR 12 (#2485): a filled row the key did not match may be recorded under another choice. After every
  // key pass, so a key match keeps its transaction. Only a transaction of a batch that chose a column, in the currency it
  // chose, so an ordinary recorded row of another currency is never taken for a filled one.
  const chosen = new Set(
    (input.filledBefore ?? []).map((b) => JSON.stringify([b.batchId.toLowerCase(), b.currency])),
  );
  const recorded = existing.filter(
    (t) =>
      t.source === "imported" &&
      t.importBatchId !== null &&
      chosen.has(JSON.stringify([t.importBatchId.toLowerCase(), bankAmount(t).currency])),
  );
  /**
   * The rows held by one of `pool`, one to one: the bank's identifier first, then the date and description with the
   * printed balance, with the same figure in the other currency, and alone, so that a new operation of the same day and
   * text never takes the transaction of another row. One merged into another holds its own row, as in the key, after
   * those shown.
   */
  const holdRefilled = (rows: readonly IncomingRow[], pool: readonly KnownTransaction[]) => {
    const inOrder = [...pool.filter((t) => !t.merged), ...pool.filter((t) => t.merged)];
    const day = (date: string, description: string | null, extra: string) =>
      JSON.stringify([date, normalizeDescription(description), extra]);
    const figure = (m: Money) => m.amount.toString();
    type Pass = readonly [
      (r: IncomingRow, text: string | null) => string | null,
      (t: KnownTransaction) => string | null,
    ];
    const byText: readonly Pass[] = [
      [
        (r, text) => (r.balance ? day(bankSide(r).date, text, balanceText(r.balance)) : null),
        (t) => (t.balanceAfter ? day(t.date, t.description, balanceText(t.balanceAfter)) : null),
      ],
      [
        (r, text) => day(bankSide(r).date, text, figure(bankSide(r).amount)),
        (t) => day(t.date, t.description, figure(bankAmount(t))),
      ],
      [(r, text) => day(bankSide(r).date, text, ""), (t) => day(t.date, t.description, "")],
    ];
    const free = (r: IncomingRow, t: KnownTransaction) =>
      !used.has(t.transactionId) &&
      // The same amount and currency is the key's question (a balance may tell two operations apart).
      !bankSide(r).amount.equals(bankAmount(t)) &&
      // As in the key: a «в обробці» one a completed row replaced is no match for a completed row.
      !(pendingLike(t) && t.merged && !pendingLike(r));
    const take = (r: IncomingRow, t: KnownTransaction) => {
      used.add(t.transactionId);
      duplicateOf.set(r.row, t.transactionId);
      otherAmount.delete(r.row);
    };
    const matchBy = (
      keyOfRow: (r: IncomingRow) => string | null,
      keyOfKnown: (t: KnownTransaction) => string | null,
    ) => {
      const lists = new Map<string, KnownTransaction[]>();
      for (const t of inOrder) {
        const k = keyOfKnown(t);
        if (k !== null) push(lists, k, t);
      }
      const heads = new Map<string, number>();
      for (const r of rows) {
        const k = duplicateOf.has(r.row) ? null : keyOfRow(r);
        const list = k === null ? undefined : lists.get(k);
        if (k === null || !list) continue;
        let i = heads.get(k) ?? 0;
        while (i < list.length && used.has(list[i]!.transactionId)) i++;
        heads.set(k, i);
        for (; i < list.length; i++) {
          spend(1);
          if (!free(r, list[i]!)) continue;
          take(r, list[i]!);
          break;
        }
      }
    };
    // The bank's identifier. Every candidate is counted: a file that repeats one identifier thousands of times is refused
    // by the work bound.
    const named = new Map<string, KnownTransaction[]>();
    for (const t of inOrder) if (t.operationKey) push(named, t.operationKey, t);
    for (const r of rows)
      for (const t of (r.operationKey && named.get(r.operationKey)) || []) {
        spend(1);
        if (!free(r, t)) continue;
        take(r, t);
        break;
      }
    // IMP-18@import FR 4: two identifiers are two operations — a row with one is compared by the text only with the
    // transactions without one (`bare`), so many rows of one text stay linear.
    const texts = [1, 0, 3, 2].map((i) => (r: IncomingRow) => textsOf(r)[i] ?? (i === 1 ? null : undefined));
    for (const [rowKey, knownKey] of byText)
      for (const textOf of texts)
        for (const withId of [true, false])
          matchBy(
            (r) => {
              const text = textOf(r);
              return text === undefined || !!r.operationKey !== withId ? null : rowKey(r, text);
            },
            (t) => (withId && t.operationKey ? null : knownKey(t)),
          );
  };
  if (recorded.length > 0)
    holdRefilled(
      ordered.filter((r) => r.filled && !duplicateOf.has(r.row)),
      recorded.filter((t) => !pendingLike(t)),
    );

  // FR 6: the pending ones of previous imports by day; FR 5: the shown ones by amount and day.
  const pendingByDay = new Map<number, KnownTransaction[]>();
  const shownByAmountDay = new Map<string, KnownTransaction[]>();
  const amountDay = (amount: Money, day: number) => `${amountText(amount)}|${day}`;
  for (const t of existing) {
    if (pendingLike(t) && t.source === "imported" && !t.merged && t.importBatchId !== input.batchId)
      push(pendingByDay, dayNumber(t.date), t);
    if (!t.hidden && !t.transfer && !t.merged && (t.source === "manual" || t.importBatchId !== input.batchId))
      push(shownByAmountDay, amountDay(t.amount, dayNumber(t.date)), t);
  }
  // IMP-04@main-flows FR 6: a transaction from the user's table only (no statement source) is the partner of a statement
  // row like a manual one — never a key match. Posted, shown, not a side of a transfer, not merged, of another batch.
  const sheetOnly = input.existing.filter(
    (t) =>
      t.accountId === input.accountId &&
      isSheetOnly(t) &&
      t.status === "posted" &&
      !t.hidden &&
      !t.transfer &&
      !t.merged &&
      t.bankStatus !== "failed",
  );
  const sheetIds = new Set(sheetOnly.map((t) => t.transactionId));
  for (const t of sheetOnly) push(shownByAmountDay, amountDay(t.amount, dayNumber(t.date)), t);
  const around = <K>(
    map: Map<K, KnownTransaction[]>,
    before: number,
    after: number,
    keyOfDay: (day: number) => K,
    date: string,
  ) => {
    const found: KnownTransaction[] = [];
    for (let d = dayNumber(date) - before; d <= dayNumber(date) + after; d++) {
      const list = map.get(keyOfDay(d)) ?? [];
      spend(list.length);
      for (const t of list) if (!used.has(t.transactionId)) found.push(t);
    }
    return found;
  };

  const matched = new Set([...existing, ...sheetOnly].filter((t) => t.matched).map((t) => t.transactionId));
  const byId = new Map(existing.map((t) => [t.transactionId, t]));
  /** FR 5 (#637 item 6): a key match merged into the row — a manual one, shown, posted, matched with nothing. */
  const linkable = (t: KnownTransaction | undefined) =>
    t !== undefined &&
    t.source === "manual" &&
    t.status === "posted" &&
    !t.hidden &&
    !t.transfer &&
    !t.merged &&
    !matched.has(t.transactionId);
  const sameOperation = (r: IncomingRow, t: KnownTransaction) =>
    !!r.operationKey && r.operationKey === t.operationKey;
  const outcomes: RowOutcome[] = [];
  // FR 5: the rows that would merge with each manual transaction (their outcome's index and the gap in days).
  const mergeRows = new Map<string, { index: number; days: number }[]>();
  for (const r of ordered) {
    const common = { row: r.row, occurrence: occ(r) };
    const of = duplicateOf.get(r.row);
    if (of !== undefined) {
      outcomes.push({ ...common, kind: "duplicate", of, ...(linkable(byId.get(of)) ? { merge: true } : {}) });
      continue;
    }

    // FR 6: a posted row in place of a pending one of a previous import.
    if (r.status === "posted") {
      const bank = bankSide(r);
      const tolerance = replaceTolerance(bank.amount.amount);
      const pending = around(pendingByDay, REPLACE_WINDOW_DAYS, 0, (d) => d, bank.date)
        .filter(
          (t) =>
            // FR 6 compares the bank's two amounts: a correction by the person never unlinks the operation.
            bankAmount(t).currency === bank.amount.currency &&
            // Posted on the pending date or up to 10 days after it, never before.
            dayNumber(t.date) <= dayNumber(bank.date) &&
            // The same direction: a debit never replaces a credit, whatever the tolerance.
            bankAmount(t).amount.isNegative() === bank.amount.amount.isNegative() &&
            bankAmount(t).amount.minus(bank.amount.amount).abs().lte(tolerance),
        )
        .map((t) => ({
          t,
          gap: bankAmount(t).amount.minus(bank.amount.amount).abs(),
          days: Math.abs(dayNumber(t.date) - dayNumber(bank.date)),
        }))
        // IMP-18@import FR 4: the pending one with the row's identifier before any other.
        .sort(
          (a, b) =>
            Number(sameOperation(r, b.t)) - Number(sameOperation(r, a.t)) ||
            a.gap.comparedTo(b.gap) ||
            a.days - b.days ||
            byDateThenId(a.t, b.t),
        );
      // IMP-18@import FR 4: the same identifier and amount is the same operation, whatever the days between the two.
      const named = (r.operationKey ? (byOperation.get(r.operationKey) ?? []) : []).find(
        (t) =>
          pendingLike(t) &&
          t.source === "imported" &&
          !t.merged &&
          t.importBatchId !== input.batchId &&
          !used.has(t.transactionId) &&
          bankAmount(t).equals(bank.amount),
      );
      const best = named ?? pending[0]?.t;
      if (best) {
        used.add(best.transactionId);
        outcomes.push({ ...common, kind: "replace", replaces: best.transactionId });
        continue;
      }
    }

    // FR 5: the rule of the manual merge and «Можливий дубль».
    const candidates: ExistingTransaction[] = around(
      shownByAmountDay,
      MATCH_WINDOW_DAYS,
      MATCH_WINDOW_DAYS,
      (d) => amountDay(r.amount, d),
      r.date,
    ).map((t) => ({
      transactionId: t.transactionId,
      accountId: t.accountId,
      amount: t.amount,
      date: t.date,
      // A table-only transaction pairs like a manual one (FR 6).
      source: sheetIds.has(t.transactionId) ? ("manual" as const) : t.source,
      matched: matched.has(t.transactionId),
    }));
    const decision = decideIncoming(
      { transactionId: `row:${r.row}`, accountId: input.accountId, amount: r.amount, date: r.date },
      candidates,
    );
    if (decision.kind === "merge") {
      outcomes.push({ ...common, kind: "merge", with: decision.with.transactionId });
      const rows = mergeRows.get(decision.with.transactionId);
      const entry = {
        index: outcomes.length - 1,
        days: Math.abs(dayNumber(decision.with.date) - dayNumber(r.date)),
      };
      if (rows) rows.push(entry);
      else mergeRows.set(decision.with.transactionId, [entry]);
    } else if (decision.kind === "possible-duplicate") {
      outcomes.push({
        ...common,
        kind: "possible-duplicate",
        candidates: decision.candidates.map((c) => c.transactionId),
      });
    } else outcomes.push({ ...common, kind: common.occurrence > 1 ? "repeat" : "import" });
  }
  // IMP-05@main-flows FR 12 (#2485): a «в обробці» one holds a filled row as well, but only now: a completed row that
  // replaces it (FR 6) goes first. Nothing is written for the row, so it merges with no manual transaction either.
  const waiting = recorded.filter(pendingLike);
  if (waiting.length > 0) {
    const written = ordered.filter(
      (r, i) => r.filled && !duplicateOf.has(r.row) && outcomes[i]!.kind !== "replace",
    );
    holdRefilled(written, waiting);
    const held = new Set(written.filter((r) => duplicateOf.has(r.row)).map((r) => r.row));
    for (const [i, o] of outcomes.entries())
      if (held.has(o.row))
        outcomes[i] = {
          row: o.row,
          occurrence: o.occurrence,
          kind: "duplicate",
          of: duplicateOf.get(o.row)!,
        };
    for (const [transactionId, rows] of mergeRows)
      mergeRows.set(
        transactionId,
        rows.filter((e) => !held.has(outcomes[e.index]!.row)),
      );
  }
  // FR 5: one merge per manual transaction — the closest date; a tie in it leaves every row «Можливий дубль».
  for (const [transactionId, rows] of mergeRows) {
    if (rows.length < 2) continue;
    const closest = rows.reduce((m, e) => Math.min(m, e.days), Infinity);
    const winners = rows.filter((e) => e.days === closest);
    for (const e of rows)
      if (winners.length > 1 || e !== winners[0]) {
        const { row, occurrence } = outcomes[e.index]!;
        outcomes[e.index] = { row, occurrence, kind: "possible-duplicate", candidates: [transactionId] };
      }
  }
  // IMP-18@import FR 4: the same identifier with another amount — the pair waits for a decision (IMP-04@import FR 7).
  for (const [i, o] of outcomes.entries()) {
    const other = otherAmount.get(o.row);
    if (
      other !== undefined &&
      (o.kind === "import" || o.kind === "repeat" || o.kind === "possible-duplicate")
    )
      outcomes[i] = { ...o, doubtful: [{ with: other, reason: "amount" }] };
  }
  return reverts.length === 0 ? outcomes : [...outcomes, ...reverts].sort((a, b) => a.row - b.row);
}

/** How many rows of each outcome (for the stored result of the apply, FR 7). */
export function outcomeCounts(outcomes: readonly RowOutcome[]): Readonly<Record<RowOutcomeKind, number>> {
  const counts = Object.fromEntries(ROW_OUTCOMES.map((k) => [k, 0])) as Record<RowOutcomeKind, number>;
  for (const o of outcomes) counts[o.kind] += 1;
  return counts;
}
