import { Decimal } from "@willowsum/domain-kernel";
import { filesToReadAgain, READ_AGAIN } from "./read-again.ts";
import { sameFill, underFill } from "./fill-amount.ts";
import { carryReread, lostChanges, removedByKind } from "./reread-decisions.ts";
import { formsOf, joinFiles, judgeFiles, overtakenDefaults, type FormedParse } from "./account-join.ts";
import {
  ACCOUNT_SOURCES,
  accountDisplayName,
  bankName,
  ENCODINGS,
  USER_ANALYSIS_ROLES,
  type FileAccount,
  type FileAccounts,
  type FileCard,
  type StatementBounds,
  type StatementChecks,
  type StatementEvent,
  type UserAnalysisColumn,
} from "../../file-parsers/index.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type BatchesDeps,
  type BatchesTx,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";
import {
  ADD_CURRENCIES_MAX,
  checkDecision,
  type EventRows,
  DecisionRefused,
  historyOf,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
  type Readiness,
  type StoredDecision,
  type AccountBalanceStates,
} from "./review.ts";
import {
  balanceCurrency,
  existingAccountOf,
  sameAsAccount,
  severalOf,
  suggestedBalanceOf,
} from "./account-currency.ts";
import { ACCOUNT_MATCHES, REISSUED_MAX, type BatchState } from "../domain/index.ts";
import type { AccountIbanTails } from "../domain/iban-tail.ts";
import { accountBalancesOf, type FileChecks } from "./account-balances.ts";
import { maskedEngine } from "./engine-checks.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { accountEvidenceOf, type StatementEnd } from "./account-evidence-of.ts";
import { previousAccountsOf } from "./previous-accounts-of.ts";
import { MAX_FILE_ACCOUNTS, TooManyFileAccounts } from "../domain/parse.ts";

/**
 * IMP-05@PoC part 2 (wave 2 row 42): a file's checks are recorded while its batch is «в обробці» (the parse step); the
 * person's decisions are taken while it is «розібрано» or «потребує перегляду» — until it is applied (FR 10); the
 * readiness is read in the same states (FR 11). Every change enqueues its audit hand-off (ADR-0015): kinds and counts
 * only, never a value of the file.
 */
const DECIDING: ReadonlySet<BatchState> = new Set(["parsed", "needs-review"]);

/** At most this many decisions in one request. */
export const DECISIONS_PER_REQUEST = 200;

/** The ports the review adds to the batch's transaction. */
export interface ReviewTx {
  /** Replaces the file's review (a re-parse records it again). */
  upsertReview(review: FileReview): Promise<void>;
  reviews(batchId: string): Promise<FileReview[]>;
  /**
   * FR 3: the last applied statement of the account in this space (the latest end of period, then the batch's latest
   * action), outside `batchId`; null — none.
   */
  previousStatement(
    accountId: string,
    batchId: string,
  ): Promise<{ readonly fileId: string; readonly bounds: StatementBounds } | null>;
  /**
   * IMP-08@main-flows FR 7: the end of each of these accounts' last applied statement in this space (as
   * `previousStatement` picks it, the accounts the apply created included), outside `batchId`.
   */
  statementEnds(accountIds: readonly string[], batchId: string): Promise<readonly StatementEnd[]>;
  /** All the batch's decisions (the readiness); `page` — at most `limit` after the slot `after`, by slot. */
  decisions(
    batchId: string,
    page?: { readonly limit: number; readonly after?: string; readonly slots?: readonly string[] },
  ): Promise<Decided[]>;
  upsertDecision(batchId: string, decided: Decided): Promise<void>;
  /** The batch files whose parse was refused: they have no checks and take no decision (the parse step). */
  failedParses(batchId: string): Promise<readonly string[]>;
  /** The decisions of one file and the batch's own: a new parse of the file makes them stale. */
  dropDecisions(batchId: string, fileId: string): Promise<void>;
}

export type ReviewBatchesTx = BatchesTx & ReviewTx;

async function enqueue(
  tx: BatchesTx,
  deps: BatchesDeps,
  h: Omit<BatchHandOff, "changeId">,
): Promise<BatchHandOff> {
  const full = { ...h, changeId: deps.newId() };
  await tx.enqueueHandOff(full);
  return full;
}

export interface RecordInput {
  readonly actorId: string | null;
  readonly batchId: string;
  readonly batchFileId: string;
  readonly account: { readonly id: string | null; readonly currency: string | null };
  readonly suggestedAccountId?: string | null;
  readonly checks: StatementChecks;
  /**
   * Given by the parse job, which carries the decisions over here: the operations of a reading by the new engine, which
   * numbers the records of a file alike each time; empty for the old one. Absent — the caller carries and audits them.
   */
  readonly engineEvents?: readonly StatementEvent[];
}

/**
 * Records one accepted file's checks (FR 1–9) with its history gap against the last applied statement of the same
 * account in the space (FR 3, AC2). The batch must be «в обробці». A new record replaces the old one and drops the
 * decisions it made stale (the file's and the batch's own).
 */
export async function recordChecks(
  deps: BatchesDeps,
  tx: ReviewBatchesTx,
  input: RecordInput,
): Promise<Handed<FileReview>> {
  const batch = await tx.lockBatch(input.batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "processing") throw new BatchStateErrorFor(batch.state);
  const file = (await tx.files(input.batchId)).find((f) => f.id === input.batchFileId);
  if (!file?.fileId) throw new BatchNotFoundError();
  const checks = maskedChecks(input.checks);
  const previous =
    input.account.id === null ? null : await tx.previousStatement(input.account.id, input.batchId);
  // IMP-08@main-flows FR 7: the file read again for the account «Рахунки» bound it to keeps that decision; read again
  // for none (the choice is a current account, «Створити рахунок» or «Пропустити» after a card or a loan) it keeps the
  // decision the same way, with the currency of that choice (FR 8): «Створити рахунок» — its own, «Це мій наявний» —
  // the one `decide` gave the record before. The currency the person chose for that account stays with it (AC47): the
  // file read again is the same file, and a choice dropped here would be written in another currency unasked.
  const slots = [`file-account:${file.id}:${OWN_ACCOUNT}`, `account-currency:${file.id}:${OWN_ACCOUNT}`];
  const unbound = input.account.id === null;
  const stored =
    unbound && (checks as FileChecks).accounts !== undefined
      ? []
      : await tx.decisions(input.batchId, { limit: slots.length, slots });
  const kept = stored.filter(
    (d) =>
      d.decision.kind === "file-account" &&
      (unbound ||
        (d.decision.action === "existing" &&
          d.decision.accountId?.toLowerCase() === input.account.id!.toLowerCase())),
  );
  const own = kept[0]?.decision;
  const chosen =
    (unbound || own !== undefined) && (checks as FileChecks).accounts === undefined
      ? stored.filter((d) => d.decision.kind === "account-currency")
      : [];
  const prior =
    unbound && own?.kind === "file-account"
      ? (await tx.reviews(input.batchId)).find((r) => r.batchFileId === file.id)
      : undefined;
  const currency =
    !unbound || own?.kind !== "file-account"
      ? input.account.currency
      : own.action === "create"
        ? (own.currency ?? null)
        : // «Це мій наявний», or put into another file (FR 21): as `decide` gave the record before.
          own.action === "existing" || own.intoFile !== undefined
          ? (prior?.accountCurrency ?? null)
          : null;
  const review: FileReview = {
    batchFileId: file.id,
    batchId: input.batchId,
    accountId: input.account.id,
    accountCurrency: currency,
    suggestedAccountId: input.suggestedAccountId ?? null,
    checks,
    history: historyOf(previous?.bounds ?? null, checks),
    previousFileId: previous?.fileId ?? null,
    recordedAt: deps.now(),
  };
  // ENG-05@engine FR 10: what of the file's other decisions the new review keeps and loses against the one before.
  const reviews = input.engineEvents ? await tx.reviews(input.batchId) : [];
  const before = reviews.find((r) => r.batchFileId === file.id);
  const held = new Set([...kept, ...chosen].map((d) => d.slot));
  const was = before && (before.checks.engine || checks.engine) ? await tx.decisions(input.batchId) : [];
  const carried = was.length
    ? carryReread(before!, review, reviews, was, input.engineEvents!, held).carried
    : [];
  await tx.upsertReview(review);
  await tx.dropDecisions(input.batchId, file.id);
  for (const d of [...kept, ...chosen, ...carried]) await tx.upsertDecision(input.batchId, d);
  // ENG-05@engine FR 10: every decision this record removes is told, also one that is never carried (the look).
  const lost = removedByKind(
    was.filter((d) => d.fileId === null || d.fileId === file.id),
    [...kept, ...chosen, ...carried],
  );
  await tx.updateBatch(input.batchId, batch.state, deps.now());
  const h = await enqueue(tx, deps, {
    entityId: input.batchId,
    actorAccountId: input.actorId,
    action: "update",
    changes: [
      { field: "files.checked", before: null, after: String(file.position) },
      { field: "files.flags", before: null, after: String(checks.flags.length) },
      { field: "files.history", before: null, after: review.history.status },
      ...lostChanges(lost),
    ],
  });
  return { result: review, handOffs: [h] };
}

/** IMP-08@main-flows FR 7: the re-issue offers as kept — at most {@link REISSUED_MAX} ids; anything else the worker or a stored check holds is dropped. */
export function reissuedOf(value: unknown): { reissuedAccountIds?: string[] } {
  const ids = Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v))
        .slice(0, REISSUED_MAX)
    : [];
  return ids.length > 0 ? { reissuedAccountIds: ids.map((v) => v.toLowerCase()) } : {};
}

/**
 * IMP-05 FR 4 and its business rule, #637 item 3: the account evidence is kept masked whatever the parse step gave —
 * an IBAN or a card as «…» and at most its last 4 characters, a currency only as a code (or a list of codes). The boundary checks it again
 * instead of trusting the parse.
 */
export function maskedChecks(checks: StatementChecks): StatementChecks {
  const masked = (value: string) =>
    /^…[^…]{0,4}$/u.test(value) ? value : `…${[...value.replace(/^…+/u, "")].slice(-4).join("")}`;
  // EC3: a file in several currencies the account does not hold names them all («EUR, USD»), up to 8 codes. Codes are
  // letters only (every code in the kernel's registry is), so no run of digits from a card or an IBAN passes.
  const code = (value: string) => (/^[A-Z]{3,10}(?:, [A-Z]{3,10}){0,7}$/.test(value) ? value : masked(value));
  const bank = checks.detected?.bank !== undefined ? bankName(checks.detected.bank) : null;
  const { userColumns, accounts, sheets, accountBalances, previousAccounts, currencies, card, ...found } =
    checks as FileChecks;
  const { accountEvidence, engine, ...rest } = found;
  const own = fileAccountsOf(accounts);
  return {
    ...rest,
    // ENG-08@engine FR 8: absent — the file was read the old way, and its rules stand.
    ...(engine !== undefined ? { engine: maskedEngine(engine) } : {}),
    ...currenciesOf(currencies),
    // IMP-15 FR 4: each account's reconciliation, for the accounts the file really has.
    ...(own.accounts
      ? accountBalancesOf(accountBalances, new Set(own.accounts.accounts.map((a) => a.key)))
      : {}),
    // IMP-04@main-flows FR 3: the earlier account of each of the file's accounts, for those it really has.
    // A table without an account column has its one account (`own`).
    ...previousAccountsOf(
      previousAccounts,
      new Set(own.accounts ? own.accounts.accounts.map((a) => a.key) : [OWN_ACCOUNT]),
    ),
    // IMP-08@main-flows FR 7: ids, kinds, counts and dates only, for the accounts the file really has.
    ...accountEvidenceOf(
      accountEvidence,
      new Set(own.accounts ? own.accounts.accounts.map((a) => a.key) : [OWN_ACCOUNT]),
    ),
    account: {
      ...checks.account,
      reasons: checks.account.reasons.map((r) =>
        r.kind === "currency"
          ? { kind: r.kind, file: code(r.file), account: code(r.account) }
          : { kind: r.kind, file: masked(r.file), account: masked(r.account) },
      ),
    },
    // IMP-08 FR 2 (row 230): the detected number is stored as «…» and its last 4 characters, the currency as a code.
    ...(checks.detected
      ? {
          detected: {
            // A directory name or the name the file prints (row 230b), checked again with the worker's own `bankName`:
            // at most 100 characters and 4 digits («БАНК 3/4»); a value with more digits (a card, an IBAN) is not kept.
            ...(bank !== null
              ? {
                  bank,
                  ...(typeof checks.detected.bankInDirectory === "boolean"
                    ? { bankInDirectory: checks.detected.bankInDirectory }
                    : {}),
                }
              : {}),
            ...(checks.detected.currency !== undefined && /^[A-Z]{3,10}$/.test(checks.detected.currency)
              ? { currency: checks.detected.currency }
              : {}),
            ...(checks.detected.mask !== undefined ? { mask: masked(checks.detected.mask) } : {}),
            ...numbersOf(checks.detected.numbers, masked),
            ...(checks.detected.accountMatch !== undefined &&
            (ACCOUNT_MATCHES as readonly string[]).includes(checks.detected.accountMatch)
              ? { accountMatch: checks.detected.accountMatch }
              : {}),
            ...reissuedOf(checks.detected.reissuedAccountIds),
          },
        }
      : {}),
    // BUD-21 FR 2 (row 243): the worker's answer is not trusted — column numbers and roles only, at most one per column.
    ...userColumnsOf(userColumns),
    // IMP-15 FR 1, FR 2: the same for the accounts the worker found in a file.
    ...own,
    // IMP-15 FR 8: the same for the notes on skipped sheets.
    ...sheetNotesOf(sheets),
    // FLW-10 AC1, IMP-08 FR 4, AC27: the card's facts, each checked again.
    ...cardOf(card),
  };
}

/** IMP-08@main-flows FR 21: the worker's numbers of the file, masked again and at most 8; anything else — none. */
function numbersOf(
  given: unknown,
  masked: (value: string) => string,
): { readonly numbers: readonly string[] } | Record<string, never> {
  if (!Array.isArray(given)) return {};
  const numbers = given
    .filter((n): n is string => typeof n === "string")
    .slice(0, 8)
    .map(masked);
  return numbers.length > 0 ? { numbers } : {};
}

const CARD_DELIMITERS: readonly string[] = [",", ";", "\t", "|"];

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27: the worker's card facts as the boundary keeps them — a known
 * encoding and delimiter, ISO dates, whole counts (parsed never above inTable); anything else — no card.
 */
function cardOf(given: unknown): { readonly card: FileCard } | Record<string, never> {
  if (typeof given !== "object" || given === null) return {};
  const c = given as Record<string, unknown>;
  const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
  const iso = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const rows = c.rows as { parsed?: unknown; inTable?: unknown } | null | undefined;
  const parsed = count(rows?.parsed);
  const inTable = count(rows?.inTable);
  if (
    (c.kind !== "statement" && c.kind !== "table") ||
    parsed === null ||
    inTable === null ||
    parsed > inTable
  ) {
    return {};
  }
  const period = c.period as { from?: unknown; to?: unknown } | null | undefined;
  const from = iso(period?.from);
  const to = iso(period?.to);
  return {
    card: {
      kind: c.kind,
      encoding: (ENCODINGS as readonly unknown[]).includes(c.encoding) ? (c.encoding as string) : null,
      delimiter: CARD_DELIMITERS.includes(c.delimiter as string) ? (c.delimiter as string) : null,
      period: from !== null && to !== null && from <= to ? { from, to } : null,
      rows: { parsed, inTable },
      categoryQuestion: c.categoryQuestion === true,
    },
  };
}

/**
 * IMP-02@main-flows FR 1 (G14): the file's currencies as the boundary keeps them — known-shaped codes only, each once,
 * sorted, at most {@link ADD_CURRENCIES_MAX}; nothing — no key (the worker's answer is not trusted).
 */
function currenciesOf(given: unknown): { readonly currencies: readonly string[] } | Record<string, never> {
  if (!Array.isArray(given)) return {};
  const codes = [
    ...new Set(given.filter((c): c is string => typeof c === "string" && /^[A-Z]{3,10}$/.test(c))),
  ]
    .sort()
    .slice(0, ADD_CURRENCIES_MAX);
  return codes.length > 0 ? { currencies: codes } : {};
}

/** The accounts a file has, as far as the boundary trusts the worker: more than one, the keys it made, names masked; over {@link MAX_FILE_ACCOUNTS} throws {@link TooManyFileAccounts}. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fileAccountsOf(given: unknown): { readonly accounts: FileAccounts } | Record<string, never> {
  const found = given as Partial<FileAccounts> | undefined;
  if (
    !found ||
    !Array.isArray(found.accounts) ||
    !(ACCOUNT_SOURCES as readonly unknown[]).includes(found.source)
  )
    return {};
  // IMP-15@main-flows FR 4: the refusal comes before any of them is read, so no account is silently dropped.
  if (found.accounts.length > MAX_FILE_ACCOUNTS) throw new TooManyFileAccounts(found.accounts.length);
  const keys = new Set<string>();
  const accounts: FileAccount[] = [];
  for (const a of found.accounts as Partial<FileAccount>[]) {
    if (typeof a?.key !== "string" || !/^a\d{1,3}$/.test(a.key) || keys.has(a.key)) continue;
    if (!(ACCOUNT_SOURCES as readonly unknown[]).includes(a.source) || typeof a.name !== "string") continue;
    keys.add(a.key);
    const p = a.period;
    accounts.push({
      key: a.key,
      name: accountDisplayName(a.name),
      source: a.source!,
      currency: typeof a.currency === "string" && /^[A-Z]{3,10}$/.test(a.currency) ? a.currency : null,
      ...(a.currencyDerived === true ? { currencyDerived: true as const } : {}),
      period: p && DATE.test(p.from) && DATE.test(p.to) ? { from: p.from, to: p.to } : null,
      ...(Number.isInteger(a.firstRow) ? { firstRow: a.firstRow! } : {}),
      rowCount: Number.isInteger(a.rowCount) && a.rowCount! >= 0 ? a.rowCount! : 0,
    });
  }
  if (accounts.length < 1) return {};
  return {
    accounts: {
      source: found.source!,
      accounts,
      unassigned: Number.isInteger(found.unassigned) && found.unassigned! >= 0 ? found.unassigned! : 0,
    },
  };
}

/** Sheets of one workbook the notes name, at most (file-parsers' `SHEET_NOTES_MAX_SHEETS`). */
const MAX_SHEET_NOTES = 50;

function sheetNotesOf(
  given: unknown,
): { readonly sheets: NonNullable<StatementChecks["sheets"]> } | Record<string, never> {
  if (!Array.isArray(given)) return {};
  const sheets = (given as { sheet?: unknown; reason?: unknown }[])
    .slice(0, MAX_SHEET_NOTES)
    .flatMap((n) =>
      typeof n?.sheet === "string" && (n.reason === "continuation" || n.reason === "no-transactions")
        ? [{ sheet: accountDisplayName(n.sheet), reason: n.reason as "continuation" | "no-transactions" }]
        : [],
    );
  return sheets.length > 0 ? { sheets } : {};
}

/** Above any column a statement's table may have (file-parsers' `TABLE_LIMITS.maxColumns`). */
const MAX_COLUMN = 10_000;

function userColumnsOf(
  given: unknown,
): { readonly userColumns: readonly UserAnalysisColumn[] } | Record<string, never> {
  if (!Array.isArray(given)) return {};
  const seen = new Set<number>();
  const out: UserAnalysisColumn[] = [];
  for (const c of given.slice(0, USER_ANALYSIS_ROLES.length)) {
    const column = (c as { column?: unknown })?.column;
    const role = (c as { role?: unknown })?.role;
    if (!Number.isInteger(column) || (column as number) < 1 || (column as number) > MAX_COLUMN) continue;
    if (!(USER_ANALYSIS_ROLES as readonly unknown[]).includes(role) || seen.has(column as number)) continue;
    seen.add(column as number);
    out.push({ column: column as number, role: role as UserAnalysisColumn["role"] });
  }
  return out.length > 0 ? { userColumns: out } : {};
}

/** The batch is not ready to be reviewed: a file is not checked yet (a file whose parse was refused has no checks). */
async function checkedFiles(tx: ReviewBatchesTx, batchId: string): Promise<FileReview[]> {
  const reviews = await tx.reviews(batchId);
  const checked = new Set(reviews.map((r) => r.batchFileId));
  const failed = new Set(await tx.failedParses(batchId));
  const accepted = (await tx.files(batchId)).filter((f) => f.fileId !== null && !failed.has(f.id));
  if (accepted.some((f) => !checked.has(f.id))) throw new BatchStateErrorFor("processing");
  return reviews;
}

/**
 * IMP-05@main-flows FR 11: another column or currency (or none) gives the rows other amounts, so what the person said of
 * the sign or the repeat of the old one («перевернути знак», «прийняти», «імпортувати все одно») is taken back: it would
 * turn an amount nobody was asked about. «Виключити» stays.
 */
function answersOfOldFill(
  decided: readonly Decided[],
  stored: readonly Decided[],
  eventRows: EventRows | undefined,
): readonly Decided[] {
  const changed = new Set(
    decided.flatMap((d) =>
      d.decision.kind === "fill-amount" && !sameFill(d.decision.fileId, [d], stored)
        ? [d.decision.fileId]
        : [],
    ),
  );
  return stored.flatMap((d) => {
    const { decision } = d;
    if (decision.kind !== "row" || !changed.has(decision.fileId)) return [];
    if (decision.action === "exclude" || decision.action === "include") return [];
    const rows = eventRows?.get(decision.fileId);
    const filled = rows && "get" in rows && (rows.get(decision.row)?.fillers?.length ?? 0) > 0;
    return filled ? [{ ...d, decision: { ...decision, action: "include" as const } }] : [];
  });
}

/** The files' parses as they stand now (`ParseTx.parses`; named here, for `parse.ts` depends on this file). */
interface ParsesNow {
  parses(
    batchId: string,
  ): Promise<readonly { readonly batchFileId: string; readonly parseId: string; readonly state: string }[]>;
}

/**
 * FR 10: the person's decisions on rows, groups, files and the batch, all or none. A decision replaces the one in its
 * slot, so each can be repeated until the batch is applied. AC7: a reading with more decimals than the currency allows
 * is refused (DecisionRefused).
 */
export async function decide(
  deps: BatchesDeps,
  tx: ReviewBatchesTx & ParsesNow,
  actorId: string,
  batchId: string,
  inputs: readonly DecisionInput[],
  tails?: ReadonlyMap<string, AccountIbanTails>,
  currencies?: ReadonlyMap<string, string | null>,
  wallets?: ReadonlyMap<string, readonly string[]>,
  /** The rows of each file's parse (`eventRowsOf`), for the decisions that name a row the checks do not list. */
  eventRows?: EventRows,
  /** ENG-08@engine FR 16: whether the space is on the new engine; absent — off. */
  engineOn?: () => Promise<boolean>,
): Promise<Handed<Decided[]>> {
  const batch = await tx.lockBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (!DECIDING.has(batch.state)) throw new BatchStateErrorFor(batch.state);
  // ENG-08@engine FR 10: the parse the person looked at, compared under the batch's lock that a new reading takes.
  const looked = inputs.flatMap((d) => ("parseId" in d && d.parseId ? [d] : []));
  if (looked.length > 0) {
    const parses = await tx.parses(batchId);
    const now = new Map(parses.map((p) => [p.batchFileId, p.parseId]));
    if (looked.some((d) => now.get(d.fileId) !== d.parseId)) throw new BatchStateErrorFor(batch.state);
  }
  // ENG-08@engine FR 16: nothing more is saved on a reading the space can no longer see; leaving a file out is.
  const stale = await filesToReadAgain(tx, batch, engineOn);
  // The same with the skipped ones: nothing is put into such a file either, and a skipped one is not taken back.
  const unseen = await filesToReadAgain(tx, batch, engineOn, "with-skipped");
  if (unseen.size > 0)
    for (const [i, d] of inputs.entries()) {
      const own = d.kind === "file-account" && d.account === OWN_ACCOUNT ? d : undefined;
      if (own?.action === "skip") continue;
      const fileId = "fileId" in d ? d.fileId : null;
      const refused =
        fileId === null
          ? stale.size > 0
          : stale.has(fileId) ||
            (own !== undefined && unseen.has(fileId)) ||
            (own?.intoFile !== undefined && unseen.has(own.intoFile.toLowerCase()));
      if (refused) throw new DecisionRefused(READ_AGAIN, i);
    }
  const reviews = await checkedFiles(tx, batchId);
  const files = new Map(reviews.map((r) => [r.batchFileId, r]));
  // ENG-08@engine FR 10: of a new reading, a look and a balance choice name the parse they were made on.
  for (const [i, d] of inputs.entries())
    if (
      (d.kind === "balance" || d.kind === "rows-reviewed") &&
      !d.parseId &&
      files.get(d.fileId)?.checks.engine
    )
      throw new DecisionRefused("PARSE_ID_REQUIRED", i);
  const bound = await ownBoundFiles(tx, batchId, reviews);
  const at = deps.now();
  const stored = inputs.some((d) =>
    ["account-currency", "file-account", "row", "fill-amount"].includes(d.kind),
  )
    ? await tx.decisions(batchId)
    : [];
  const several = severalOf([...stored.map((d) => d.decision), ...inputs]);
  // A filled row whose direction is unconfirmed takes «прийняти» and «перевернути знак» as any other, and the chosen
  // currency «+ додати ще валюту»; this request's choice counts before the stored one. Its rows are not known yet:
  // «перевернути знак» of a row it fills is refused in the same request and is sent after it.
  const filled = [...inputs.map((decision) => ({ decision })), ...stored];
  const checked = new Map([...files].map(([id, r]) => [id, underFill(r, filled)]));
  const decided = inputs.map((d, i): Decided => {
    const decision = withHeldCurrency(
      checkDecision(d, checked, i, tails, bound, several, eventRows),
      currencies,
    );
    if (decision.kind === "account-currency") {
      // IMP-08@main-flows FR 7: an existing account's own currency wins — another choice is refused, nothing stored.
      const all = [...stored.map((s) => s.decision), ...(inputs as readonly Decided["decision"][])];
      const id = existingAccountOf(all, files.get(decision.fileId)!, decision.account);
      const held = id === null ? undefined : wallets?.get(id);
      if (held && !sameAsAccount(decision, held)) throw new DecisionRefused("ACCOUNT_CURRENCY_MISMATCH", i);
    }
    // The same choice of a column again keeps its time: the group's decision made after it still answers its rows.
    const kept =
      d.kind === "fill-amount" && sameFill(d.fileId, [{ decision }], stored)
        ? stored.find((s) => s.slot === slotOf(d))?.decidedAt
        : undefined;
    return { slot: slotOf(d), fileId: d.fileId, decision, decidedBy: actorId, decidedAt: kept ?? at };
  });
  // IMP-08@main-flows FR 21: the files' own decisions as they stand after this request.
  const own = inputs.some((d) => d.kind === "file-account" && d.account === OWN_ACCOUNT)
    ? await ownDecisionsAfter(tx, batchId, reviews, decided)
    : new Map<string, StoredDecision>();
  refuseChains(decided, own);
  for (const d of answersOfOldFill(decided, stored, eventRows))
    await tx.upsertDecision(batchId, { ...d, decidedBy: actorId, decidedAt: at });
  for (const d of markRegrouped(decided, stored)) await tx.upsertDecision(batchId, d);
  const unlooked = await dropLooks(tx, batchId, inputs);
  const changed = new Map(ownCurrencies(files, decided, currencies, bound).map((r) => [r.batchFileId, r]));
  for (const r of mergedCurrencies(files, own)) changed.set(r.batchFileId, r);
  for (const review of changed.values()) await tx.upsertReview(review);
  await tx.updateBatch(batchId, batch.state, at);
  const kinds = [...new Set(inputs.map((d) => d.kind))].sort().join(",");
  const h = await enqueue(tx, deps, {
    entityId: batchId,
    actorAccountId: actorId,
    action: "update",
    changes: [
      { field: "decisions", before: null, after: String(inputs.length) },
      { field: "decisions.kinds", before: null, after: kinds },
      ...lostChanges(unlooked),
    ],
  });
  // The answer is this request's decisions as stored (≤ DECISIONS_PER_REQUEST), never the whole batch's.
  const slots = [...new Set(decided.map((d) => d.slot))];
  return { result: await tx.decisions(batchId, { limit: slots.length, slots }), handOffs: [h] };
}

/**
 * IMP-08@main-flows FR 8 (#2379): an account of a file with several that goes to an existing one keeps that account's
 * currency (`currencies`, as `ownCurrencies` takes it for a file's one account; `accountCurrencies` reads it). Kept at
 * the choice, so a wallet added later — by the apply itself too — never changes how the rows are read.
 */
function withHeldCurrency(
  d: Decided["decision"],
  currencies: ReadonlyMap<string, string | null> | undefined,
): Decided["decision"] {
  if (d.kind !== "file-account" || d.action !== "existing" || d.account === OWN_ACCOUNT) return d;
  const held = currencies?.get(d.accountId!.toLowerCase());
  return held === undefined ? d : { ...d, heldCurrency: held };
}

/** The `own` decision of each file of the batch (by file id), this request's over the stored ones. */
async function ownDecisionsAfter(
  tx: Pick<ReviewBatchesTx, "decisions">,
  batchId: string,
  reviews: readonly FileReview[],
  decided: readonly Decided[],
): Promise<ReadonlyMap<string, StoredDecision>> {
  const slots = reviews.map((r) => `file-account:${r.batchFileId}:${OWN_ACCOUNT}`);
  const stored = await tx.decisions(batchId, { limit: slots.length, slots });
  const out = new Map<string, StoredDecision>();
  for (const { decision: d } of [...stored, ...decided])
    if (d.kind === "file-account" && d.account === OWN_ACCOUNT) out.set(d.fileId, d);
  return out;
}

/** The decisions after which the rows are not the ones the person looked at. */
const CHANGES_ROWS: ReadonlySet<DecisionInput["kind"]> = new Set(["row", "row-fields", "fill-amount"]);

/**
 * ENG-07@engine FR 14: a row changed after «Я переглянув рядки» takes the mark of its file back, so the person looks
 * again. A «Я переглянув рядки» sent after the change in the same request stays.
 */
async function dropLooks(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "upsertDecision">,
  batchId: string,
  inputs: readonly DecisionInput[],
): Promise<readonly Decided[]> {
  const taken: Decided[] = [];
  const changes = inputs.flatMap((d, at) =>
    CHANGES_ROWS.has(d.kind) || (d.kind === "group" && d.action !== "accept")
      ? [{ fileId: d.fileId, at }]
      : [],
  );
  if (changes.length === 0) return taken;
  // A group decision of the whole batch (no file) changes the rows of every file looked at.
  const everyFile = changes.some(({ fileId }) => fileId === null)
    ? (await tx.decisions(batchId)).flatMap(({ fileId, decision }) =>
        decision.kind === "rows-reviewed" && fileId !== null ? [fileId] : [],
      )
    : [];
  const lookedAfter = (fileId: string, at: number) =>
    inputs.slice(at + 1).some((x) => x.kind === "rows-reviewed" && x.fileId === fileId);
  const changed = new Set(
    changes.flatMap(({ fileId, at }) =>
      (fileId === null ? everyFile : [fileId]).filter((id) => !lookedAfter(id, at)),
    ),
  );
  for (const fileId of changed) {
    const all = await tx.decisions(batchId);
    const mark = slotOf({ kind: "rows-reviewed", fileId });
    const look = all.find((d) => d.slot === mark);
    if (!look) continue;
    taken.push(look);
    await tx.dropDecisions(batchId, fileId);
    for (const d of all)
      if ((d.fileId === fileId || d.fileId === null) && d.slot !== mark) await tx.upsertDecision(batchId, d);
  }
  return taken;
}

/**
 * ENG-08@engine FR 4: «Розділити» and «Об'єднати» send «Створити рахунок» by themselves. When the request adds or removes
 * a file's `intoFile` against the saved decisions, its creates of those files are not the person's answer of what the
 * account holds (`regrouped`, the server's own).
 */
function markRegrouped(decided: readonly Decided[], stored: readonly Decided[]): readonly Decided[] {
  const ownOf = (all: readonly Decided[]) =>
    new Map(
      all.flatMap(({ fileId, decision: d }) =>
        d.kind === "file-account" && d.account === OWN_ACCOUNT && fileId !== null
          ? [[fileId, d] as const]
          : [],
      ),
    );
  const was = ownOf(stored);
  const moved = new Set<string>();
  for (const [fileId, d] of ownOf(decided)) {
    const before = intoFileOf(was.get(fileId));
    const now = intoFileOf(d);
    if (before === now) continue;
    moved.add(fileId);
    if (before !== undefined) moved.add(before);
    if (now !== undefined) moved.add(now);
  }
  return decided.map((d) =>
    d.decision.kind === "file-account" && d.decision.action === "create" && moved.has(d.fileId!)
      ? { ...d, decision: { ...d.decision, regrouped: true as const } }
      : d,
  );
}

const intoFileOf = (d: StoredDecision | undefined): string | undefined =>
  d?.kind === "file-account" ? d.intoFile : undefined;

/**
 * IMP-08@main-flows FR 21: the files put into another file are asked again. Only `intoFile` goes: the files' other
 * decisions and the batch's own stay (`dropDecisions` takes the batch's own with the file's).
 */
export async function dropIntoFile(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "upsertDecision">,
  batchId: string,
  fileIds: readonly string[],
): Promise<void> {
  if (fileIds.length === 0) return;
  const now = await tx.decisions(batchId);
  for (const fileId of fileIds) {
    await tx.dropDecisions(batchId, fileId);
    for (const d of now)
      if ((d.fileId === fileId || d.fileId === null) && intoFileOf(d.decision) === undefined)
        await tx.upsertDecision(batchId, d);
  }
}

/**
 * IMP-08@main-flows FR 21: a file is about to leave the batch. The files put into it have nowhere to go and are asked
 * again; so are the files of a proven row whose balances no longer meet without it. Files joined from an offer stay.
 */
export async function releaseJoined(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "reviews" | "upsertDecision">,
  batchId: string,
  leaving: string,
): Promise<void> {
  const decisions = await tx.decisions(batchId);
  const put = (into: string) =>
    decisions.flatMap((d) => (d.fileId !== null && intoFileOf(d.decision) === into ? [d.fileId] : []));
  const head = decisions
    .map((d) => (d.fileId === leaving ? intoFileOf(d.decision) : undefined))
    .find((x) => x);
  if (head === undefined) return dropIntoFile(tx, batchId, put(leaving));
  const group = new Set([head, ...put(head)]);
  const files = (await tx.reviews(batchId)).filter((r) => group.has(r.batchFileId));
  const rest = files.filter((r) => r.batchFileId !== leaving);
  const released =
    judgeFiles(files).status === "proven" && judgeFiles(rest).status !== "proven"
      ? put(head).filter((id) => id !== leaving)
      : [];
  await releaseFromHead(tx, batchId, head, released);
  const row = released.length > 0 ? rest.filter((r) => r.batchFileId === head) : rest;
  await followRow(tx, batchId, head, files, row, decisions);
}

/**
 * IMP-08@main-flows FR 21: asks the files put into `headId` again, and lets the head be offered with them: its
 * «Створити рахунок» stays as written but becomes a default (`byDefault`), which `joinFiles` does not count as an answer.
 * Another answer of the head («Це мій наявний», «Пропустити») stays.
 * If the files are later proven one account again, the head's typed name and balance give way to suggestions and the
 * row is asked again.
 */
async function releaseFromHead(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "upsertDecision">,
  batchId: string,
  headId: string,
  released: readonly string[],
): Promise<void> {
  if (released.length === 0) return;
  await dropIntoFile(tx, batchId, released);
  const head = (await tx.decisions(batchId)).find((d) => d.slot === `file-account:${headId}:${OWN_ACCOUNT}`);
  const d = head?.decision;
  if (d?.kind !== "file-account" || d.action !== "create" || d.intoFile !== undefined) return;
  await tx.upsertDecision(batchId, { ...head!, decision: { ...d, byDefault: true } });
}

/**
 * What the row of these files offers (`joinRows`): the figure of the file which ends latest, in the head's currency; of
 * several files only a printed closing balance, and none where another of them has «в обробці» rows.
 */
function rowOffer(files: readonly FileReview[], headId: string, decisions: readonly Decided[]) {
  const end = ({ checks: { bounds } }: FileReview) => (bounds.start && bounds.end) || "";
  const last = files.map(end).sort().at(-1);
  const offer = [...files]
    .sort((a, b) => Number(b.batchFileId === headId) - Number(a.batchFileId === headId))
    .filter((f) => end(f) === last && (files.length === 1 || f.checks.bounds.closing !== null))
    .map((f) =>
      files.some((other) => other !== f && other.checks.bounds.pendingRows)
        ? null
        : suggestedBalanceOf(f, decisions),
    )
    .find((x) => x !== null);
  const choice = decisions.find((d) => d.slot === `account-currency:${headId}:${OWN_ACCOUNT}`)?.decision;
  const only = choice?.kind === "account-currency" ? choice.currency : null;
  return offer && (only === null || offer.currency === only) ? offer : null;
}

/**
 * IMP-08@main-flows FR 21: the row of `headId` changed, so the balance its «Створити рахунок» took from the row's offer
 * follows the offer — the new figure, or none when nothing is offered. Any other figure is the person's and stays.
 */
async function followRow(
  tx: Pick<ReviewBatchesTx, "decisions" | "upsertDecision">,
  batchId: string,
  headId: string,
  before: readonly FileReview[],
  after: readonly FileReview[],
  /** The decisions before the change. */
  was: readonly Decided[],
): Promise<void> {
  const now = await tx.decisions(batchId);
  const head = now.find((d) => d.slot === `file-account:${headId}:${OWN_ACCOUNT}`);
  const d = head?.decision;
  if (d?.kind !== "file-account" || d.action !== "create" || d.intoFile !== undefined || !d.balances) return;
  const old = rowOffer(before, headId, was);
  if (!old) return;
  const offer = rowOffer(after, headId, now);
  const taken = (b: { currency: string; amount: string }) =>
    b.currency === old.currency && new Decimal(b.amount).equals(old.amount);
  const same = offer?.currency === old.currency && new Decimal(offer.amount).equals(old.amount);
  if (same || !d.balances.some(taken)) return;
  const balances = d.balances.flatMap((b) => {
    if (!taken(b)) return [b];
    return offer?.currency === b.currency ? [{ ...b, amount: offer.amount }] : [];
  });
  const decision = { ...d, balances };
  if (balances.length === 0) Reflect.deleteProperty(decision, "balances");
  await tx.upsertDecision(batchId, { ...head!, decision });
}

/**
 * IMP-08@main-flows FR 21: files one row held as proven, and the new reading does not prove any more, are not kept
 * together silently — each file put into the other is asked again. Files the person joined from an offer stay.
 */
export async function splitDisproved(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "upsertDecision">,
  batchId: string,
  reviews: readonly FileReview[],
  after: FileReview,
  decisions: readonly Decided[],
): Promise<void> {
  const target = (d: Decided) => (d.decision.kind === "file-account" ? d.decision.intoFile : undefined);
  const own = decisions.find((d) => d.fileId === after.batchFileId && target(d) !== undefined);
  const headId = (own && target(own)) ?? after.batchFileId;
  const joined = decisions.filter((d) => target(d) === headId).map((d) => d.fileId!);
  if (joined.length === 0) return;
  const group = (all: readonly FileReview[]) =>
    all.filter((r) => r.batchFileId === headId || joined.includes(r.batchFileId));
  const left = after.accountId !== null || after.checks.accounts !== undefined;
  // The target now belongs to a space account or has several: nothing can be put into it (`refuseChains`, `checkDecision`).
  if (headId === after.batchFileId && left) {
    await dropIntoFile(tx, batchId, joined);
    return followRow(tx, batchId, headId, group(reviews), [after], decisions);
  }
  const status = (all: readonly FileReview[]) => judgeFiles(group(all)).status;
  // A joined file now read for a space account, or as several accounts, left the row (`recordChecks`): the others are
  // judged without it, as when a file leaves the batch (`releaseJoined`).
  const now = left
    ? reviews.filter((r) => r.batchFileId !== after.batchFileId)
    : reviews.map((r) => (r.batchFileId === after.batchFileId ? after : r));
  const released =
    status(reviews) === "proven" && status(now) !== "proven"
      ? joined.filter((id) => !left || id !== after.batchFileId)
      : [];
  await releaseFromHead(tx, batchId, headId, released);
  const row = released.length > 0 ? now.filter((r) => r.batchFileId === headId) : group(now);
  await followRow(tx, batchId, headId, group(reviews), row, decisions);
}

/**
 * IMP-08@main-flows FR 21: «into another file» is one step — the target is not itself put into a file and nothing is put
 * into this one. A target that is the space's own account is refused too: each file then says «Це мій наявний» itself, so
 * the rules of that account (a card or a loan read again, the currency, the IBAN) hold for every one of them.
 */
function refuseChains(decided: readonly Decided[], own: ReadonlyMap<string, StoredDecision>): void {
  decided.forEach(({ decision: d }, index) => {
    const intoFile = intoFileOf(d);
    // Overwritten by a later decision of the same request: nothing to check.
    if (intoFile === undefined || d.fileId === null || own.get(d.fileId) !== d) return;
    const target = own.get(intoFile);
    const chained =
      intoFileOf(target) !== undefined || [...own.values()].some((o) => intoFileOf(o) === d.fileId);
    if (chained || (target?.kind === "file-account" && target.action === "existing"))
      throw new DecisionRefused("NOT_IN_CHECKS", index);
  });
}

/** IMP-08@main-flows FR 21: a file put into another reads its rows without a currency in the currency made for that one. */
function mergedCurrencies(
  files: ReadonlyMap<string, FileReview>,
  own: ReadonlyMap<string, StoredDecision>,
): FileReview[] {
  const out: FileReview[] = [];
  for (const [fileId, d] of own) {
    const intoFile = intoFileOf(d);
    const review = files.get(fileId);
    if (intoFile === undefined || !review || review.accountId !== null) continue;
    const target = own.get(intoFile);
    const currency =
      target?.kind === "file-account" && target.action === "create" ? (target.currency ?? null) : null;
    if (currency !== review.accountCurrency) out.push({ ...review, accountCurrency: currency });
  }
  return out;
}

/**
 * IMP-08@main-flows FR 3, FR 8: «Файли» asks no account, so a file without an account of its own is read with none and
 * no account currency. Its decision on «Рахунки» gives it one: «Це мій наявний» — the chosen account's, when that
 * account has one currency (`currencies`, by lower-case id); «Створити рахунок» — the currency it is made in. Any other
 * decision takes it back. The rows without a currency of their own are then read in it on «Перевірка» and at the apply,
 * as a file bound to the account is. Returns the reviews to store again; pure.
 */
export function ownCurrencies(
  files: ReadonlyMap<string, FileReview>,
  decided: readonly Decided[],
  currencies: ReadonlyMap<string, string | null> | undefined,
  ownBound: ReadonlySet<string> = new Set(),
): FileReview[] {
  const out: FileReview[] = [];
  for (const { decision: d } of decided) {
    // Put into another file (FR 21): `mergedCurrencies` gives its currency.
    if (d.kind !== "file-account" || d.account !== OWN_ACCOUNT || d.intoFile !== undefined) continue;
    const review = files.get(d.fileId);
    if (!review || (review.accountId !== null && !ownBound.has(review.batchFileId))) continue;
    const currency =
      d.action === "existing" && d.accountId !== undefined
        ? (currencies?.get(d.accountId.toLowerCase()) ?? null)
        : d.action === "create"
          ? (d.currency ?? null)
          : null;
    if (currency !== review.accountCurrency) out.push({ ...review, accountCurrency: currency });
  }
  return out;
}

/**
 * IMP-05 FR 10, IMP-08@main-flows FR 7: the files whose account came from their own `own` decision («Це мій наявний»
 * with the account the file was read for — a card or a loan read again for it). Their `own` decision stays replaceable.
 */
export async function ownBoundFiles(
  tx: Pick<ReviewBatchesTx, "decisions">,
  batchId: string,
  reviews: readonly FileReview[],
): Promise<ReadonlySet<string>> {
  const bound = reviews.filter((r) => r.accountId !== null);
  if (bound.length === 0) return new Set();
  const slots = bound.map((r) => `file-account:${r.batchFileId}:${OWN_ACCOUNT}`);
  const stored = await tx.decisions(batchId, { limit: slots.length, slots });
  const out = new Set<string>();
  for (const { decision: d } of stored) {
    if (d.kind !== "file-account" || d.action !== "existing") continue;
    const review = bound.find((r) => r.batchFileId === d.fileId);
    if (review && d.accountId?.toLowerCase() === review.accountId!.toLowerCase()) out.add(d.fileId);
  }
  return out;
}

/** A page of the batch's decisions by slot: at most `limit`, after the slot `after`. */
export async function decisionsOf(
  tx: ReviewBatchesTx,
  batchId: string,
  page: { readonly limit: number; readonly after?: string },
): Promise<Decided[]> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  return tx.decisions(batchId, page);
}

export interface BatchReadiness extends Readiness {
  readonly reviews: readonly FileReview[];
  /** The same, knowing what the accounts hold (read outside this module's transaction). */
  readonly knowing: (states: AccountBalanceStates) => Readiness;
}

/**
 * FR 11, AC3, AC8, AC9: whether the batch may be applied, with each refusal's explanation, and what the apply does with
 * each file. The batch must be «розібрано» or «потребує перегляду» with every accepted file checked.
 */
export async function readinessOf(
  tx: ReviewBatchesTx & { parses(batchId: string): Promise<readonly FormedParse[]> },
  batchId: string,
): Promise<BatchReadiness> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (!DECIDING.has(batch.state)) throw new BatchStateErrorFor(batch.state);
  const reviews = await checkedFiles(tx, batchId);
  const decisions = await tx.decisions(batchId);
  const groups = joinFiles(reviews, decisions, formsOf(await tx.parses(batchId)));
  const unanswered = overtakenDefaults(decisions, groups);
  return {
    ...readiness(reviews, decisions, unanswered, new Map(), balanceCurrency),
    reviews,
    knowing: (states: AccountBalanceStates) =>
      readiness(reviews, decisions, unanswered, states, balanceCurrency),
  };
}
