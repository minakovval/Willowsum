import {
  directedAmount,
  operationKind,
  type HistoryParse,
  type HistoryReadOptions,
  type HistoryRow,
  type OperationKind,
} from "../../file-parsers/index.ts";
import {
  classifyRows,
  fileMayLeave,
  stateAfterFileLeft,
  labelCounts,
  splitTags,
  withTransferLabel,
  move,
  PARSE_FILES_PER_HOUR,
  progressStalled,
  rowCategories,
  type LabelAction,
  type ParseState,
  type ResolvedLabelAnswer,
} from "../domain/index.ts";
import { shownHistory, type ShownHistory } from "./history-shown.ts";
import { maskText } from "./mask-text.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  RejectedFile,
  type Batch,
  type BatchesDeps,
  type BatchesTx,
  type BatchFile,
  type BatchHandOff,
  type Handed,
  type Originals,
  type UploadedFile,
} from "./batches.ts";
import { releaseJoined } from "./decisions.ts";
import {
  ParseRateLimited,
  ParseRefused,
  readsAsStatement,
  SEALED_HISTORY_MAX_BYTES,
  stateOfParses,
  type ParseBatchesTx,
  type ParseJob,
  type ParsePorts,
} from "./parse.ts";

/**
 * A history file with the user's categorisation (BUD-21@PoC FR 1, FR 3–6, FR 24, FR 26; wave 2 row 233). Uploaded from
 * «Правила категорій», it is a batch of kind «файл історії» with one file: its original is stored by file-storage under
 * the same checks and ceilings as a statement's (kind «файл історії»), the same file again (SHA-256) opens the batch
 * already stored, and its one parse job reads the file in the isolated parse worker with the user's roles. The review
 * step shows how it was read; the user corrects a role or a format (the file is read again) and confirms. Nothing is
 * applied: the statement routes do not find such a batch, so no transaction, balance or budget changes (FR 1). Audit
 * entries hold states, counts and codes, never a value of the file.
 */
export interface HistoryFileParse {
  readonly batchId: string;
  readonly batchFileId: string;
  readonly parseId: string;
  readonly state: ParseState;
  readonly refusalCode: string | null;
  readonly engineVersion: string;
  readonly options: HistoryReadOptions;
  /** The parse (`HistoryParse`) sealed with the space's key; null until parsed. */
  readonly parseSealed: Uint8Array | null;
  readonly rowCount: number | null;
  readonly missing: readonly string[];
  /** The confirmation's answers (`HistoryAnswers`) sealed with the space's key; null — not confirmed. */
  readonly answersSealed: Uint8Array | null;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  /** BUD-21 FR 30: when a run of the read job last took it up; null — waiting in the queue since `requestedAt`. */
  readonly startedAt?: Date | null;
  readonly parsedAt: Date | null;
  readonly confirmedBy: string | null;
  readonly confirmedAt: Date | null;
}

export interface HistoryTx extends BatchesTx {
  /** The batch's history parse, locked for the rest of the transaction when `lock`. */
  historyParse(batchId: string, lock?: boolean): Promise<HistoryFileParse | null>;
  upsertHistoryParse(parse: HistoryFileParse): Promise<void>;
  /** BUD-21 FR 30: the read `parseId`, still pending, was taken up by a run of its job at `at`. */
  markHistoryReadStarted(batchId: string, parseId: string, at: Date): Promise<void>;
  enqueueHistoryParse(job: ParseJob): Promise<void>;
  /** Holds the space's uploads of the same content apart to the end of the transaction (FR 3: one batch per file). */
  lockContent(sha256: string): Promise<void>;
  /** The history batch still stored whose file has this content, or null. */
  historyByContent(sha256: string): Promise<string | null>;
  /** Parse jobs of the space queued in the last hour, statements' and history files' (the database's clock). */
  parsesInLastHour(): Promise<number>;
  /** BUD-21 FR 24 (row 235): which of `ids` are history batches the space still stores. */
  historyBatches(ids: readonly string[]): Promise<ReadonlySet<string>>;
}

export type HistorySpaceTx = <T>(work: (tx: HistoryTx) => Promise<T>) => Promise<T>;

/**
 * The user's answers at the confirmation (FR 5, FR 6): the values that mark a transfer, the account of each value and
 * (BUD-21 b, FR 7) what each label became — its category of the space, a transfer or a row skipped; absent — confirmed
 * before the matching of labels.
 */
export interface HistoryAnswers {
  readonly v: 1;
  readonly transferValues: readonly string[];
  readonly accounts: readonly { readonly value: string; readonly accountId: string | null }[];
  readonly labels?: readonly ResolvedLabelAnswer[];
  /** FR 31: the user's meaning of values of the operation-type column; the rest as the engine read them. */
  readonly operationKinds?: readonly OperationKindAnswer[];
}

/** FR 31: what the user says a value of the operation-type column means (one click on the review step). */
export interface OperationKindAnswer {
  readonly value: string;
  readonly kind: OperationKind;
}

/**
 * FR 31: the rows of a read with the user's meaning of the operation-type values — where the amounts have no sign, an
 * expense is negative and any other row as printed; with a sign (or no such column, or no answer) the rows as read.
 */
export function historyRowsOf(
  parsed: HistoryParse,
  kinds: readonly OperationKindAnswer[] | undefined,
): readonly HistoryRow[] {
  const types = parsed.operationTypes;
  if (!types || types.signed || !kinds || kinds.length === 0) return parsed.rows;
  const given = new Map(kinds.map((k) => [k.value, k.kind]));
  return parsed.rows.map((r) => {
    if (r.transferMark === null) return r;
    const kind = given.get(r.transferMark) ?? operationKind(r.transferMark);
    return { ...r, amount: directedAmount(r.amount, kind) };
  });
}

/**
 * FR 31: the values that mark a transfer when the user gave the operation-type values a meaning and no list of transfer
 * values: the engine's suggestion, without a value the user gave another kind, with one the user called a transfer.
 */
function transfersOf(parsed: HistoryParse, kinds: readonly OperationKindAnswer[]): string[] {
  const given = new Map(kinds.map((k) => [k.value, k.kind]));
  return parsed.transfers.values
    .filter((v) => (given.has(v.value) ? given.get(v.value) === "transfer" : v.transfer))
    .map((v) => v.value);
}

/** BUD-21 FR 6, FR 8 (row 234): the user's answer for one label, as printed (module categories' `LabelChoice`). */
export type HistoryLabelChoice = {
  readonly category: string | null;
  readonly subcategory: string | null;
} & (
  | { readonly action: "category"; readonly categoryId: string; readonly show?: boolean }
  | { readonly action: "create" }
  | { readonly action: "transfer" }
);

/** One label of the plan (module categories' `PlannedLabel`): what happens to it and the questions to the user. */
export interface HistoryPlannedLabel {
  readonly category: string;
  readonly subcategory: string | null;
  readonly variants: readonly { readonly category: string | null; readonly subcategory: string | null }[];
  readonly rows: number;
  readonly outcome:
    | {
        readonly action: "category";
        readonly categoryId: string;
        readonly name: string;
        readonly hidden: boolean;
        readonly show: boolean;
        readonly source: string;
        /** BUD-21 FR 7: a similar match — every similar category of the same rank, the chosen one first. */
        readonly candidates?: readonly { readonly categoryId: string; readonly name: string }[];
      }
    | {
        readonly action: "create";
        readonly name: string | null;
        readonly kind: "expense" | "income";
        readonly group:
          | { readonly kind: "group"; readonly groupId: string; readonly name: string }
          | { readonly kind: "new"; readonly name: string | null }
          | { readonly kind: "history"; readonly groupId: string | null; readonly name: string };
        readonly source: string;
      }
    | { readonly action: "transfer"; readonly source: string }
    | { readonly action: "skip"; readonly reason: string };
  readonly questions: readonly string[];
}

export interface HistoryLabelPlan {
  readonly labels: readonly HistoryPlannedLabel[];
  readonly groups: readonly {
    readonly category: string;
    readonly rows: number;
    readonly kind: "expense" | "income";
    readonly target:
      | { readonly kind: "group"; readonly groupId: string; readonly name: string }
      | { readonly kind: "new"; readonly name: string | null };
    readonly questions: readonly string[];
  }[];
  readonly historyGroups: readonly { readonly kind: "expense" | "income"; readonly name: string }[];
}

export type HistoryLabelsResult<T = object> =
  | ({ readonly ok: true; readonly plan: HistoryLabelPlan } & T)
  | {
      readonly ok: false;
      readonly refusal:
        | { readonly kind: "choice"; readonly index: number; readonly issue: string }
        | { readonly kind: "name-invalid"; readonly labels: number };
    };

type LabelCounts = ReturnType<typeof labelCounts>;

/**
 * BUD-21 FR 7, FR 25 (row 234): module categories' matching of labels, bound to the space, the user and the batch —
 * `plan` writes nothing; `confirm` creates the categories the plan creates, in that module's own transaction.
 */
export interface HistoryLabelsPort {
  plan(counts: LabelCounts, choices: readonly HistoryLabelChoice[]): Promise<HistoryLabelsResult>;
  confirm(
    counts: LabelCounts,
    choices: readonly HistoryLabelChoice[],
  ): Promise<HistoryLabelsResult<{ readonly resolved: readonly ResolvedLabelAnswer[] }>>;
}

/** The rows' label actions of a plan (FR 8, EC12): the labels that are transfers or skipped. */
export function labelActions(plan: HistoryLabelPlan): LabelAction {
  const resolved = plan.labels.map((l) => ({
    variants: l.variants,
    action:
      l.outcome.action === "transfer" || l.outcome.action === "skip"
        ? l.outcome.action
        : ("category" as const),
    categoryId: null,
  }));
  const of = rowCategories(resolved);
  return (category, subcategory) => {
    const action = of({ category, subcategory })?.action;
    return action === "transfer" || action === "skip" ? action : undefined;
  };
}

/** A label's choice or a category to be created is refused (FR 6, FR 7); nothing was written. */
export class HistoryLabelRefused extends Error {
  readonly index: number | null;
  readonly issue: string;
  constructor(index: number | null, issue: string) {
    super(`History label refused: ${issue}`);
    this.name = "HistoryLabelRefused";
    this.index = index;
    this.issue = issue;
  }
}

const refused = (refusal: Extract<HistoryLabelsResult, { ok: false }>["refusal"]): HistoryLabelRefused =>
  refusal.kind === "choice"
    ? new HistoryLabelRefused(refusal.index, refusal.issue)
    : new HistoryLabelRefused(null, "name-invalid");

export const historyPurpose = (batchFileId: string, parseId: string): string =>
  `history:${batchFileId.replaceAll("-", "")}${parseId.replaceAll("-", "")}`;
export const answersPurpose = (batchFileId: string, parseId: string): string =>
  `history-answers:${batchFileId.replaceAll("-", "")}${parseId.replaceAll("-", "")}`;

/** The rules cannot be derived from the file as read (FR 4, AC3, AC4): `codes` — what is missing. */
export class HistoryNotReady extends Error {
  readonly codes: readonly string[];
  constructor(codes: readonly string[]) {
    super(`History file not ready: ${codes.join(", ")}`);
    this.name = "HistoryNotReady";
    this.codes = codes;
  }
}

/** An answer names a value the file's reading does not have; nothing was written. */
export class HistoryAnswerRefused extends Error {
  readonly field: "transferValues" | "accounts" | "operationKinds";
  readonly index: number;
  constructor(field: "transferValues" | "accounts" | "operationKinds", index: number) {
    super(`History answer refused: ${field}[${index}]`);
    this.name = "HistoryAnswerRefused";
    this.field = field;
    this.index = index;
  }
}

async function handOff(
  tx: BatchesTx,
  deps: BatchesDeps,
  h: Omit<BatchHandOff, "changeId">,
): Promise<BatchHandOff> {
  const full = { ...h, changeId: deps.newId() };
  await tx.enqueueHandOff(full);
  return full;
}

/** FR 3: one file of up to 25 MiB (file-storage's ceiling of a file) per upload. */
export const HISTORY_FILE_BYTES = 25 * 1024 * 1024;
/** IMP-19 raised the ceiling of a statement to 100 000 rows; a history file keeps its 20 000 (BUD-21 FR 3). */
export const HISTORY_ROWS_MAX = 20_000;

/**
 * «Завантажити файл історії» (FR 3, AC5): the original is stored by file-storage (its checks run before anything is
 * kept: a book with macros is refused and nothing of it is stored); then, under the content's lock, the same file of a
 * history batch still stored opens that batch (the new copy goes), else a new history batch with its parse queued.
 */
export async function uploadHistoryFile(
  deps: BatchesDeps & { readonly engineVersion: string },
  run: HistorySpaceTx,
  originals: Originals,
  caller: { readonly actorId: string; readonly householdId: string },
  upload: { readonly declaredBytes: number | undefined; readonly files: AsyncIterable<UploadedFile> },
): Promise<Handed<{ readonly batch: Batch; readonly file: BatchFile | null; readonly existing: boolean }>> {
  const budget = originals.budget(upload.declaredBytes, HISTORY_FILE_BYTES);
  let stored: Awaited<ReturnType<Originals["store"]>> | null = null;
  for await (const part of upload.files) {
    // The platform takes one file part; anything after it is never read.
    if (stored) {
      part.stream.destroy();
      continue;
    }
    try {
      stored = await originals.store({
        householdId: caller.householdId,
        actorId: caller.actorId,
        fileName: part.fileName,
        kind: "history-file",
        ...(upload.declaredBytes !== undefined ? { declaredBytes: upload.declaredBytes } : {}),
        budget,
        body: part.stream,
      });
    } catch (error) {
      part.stream.destroy();
      throw error;
    }
  }
  if (!stored) throw new RejectedFile({ code: "NO_FILE", status: 422, message: NO_FILE });
  const kept = stored;
  const handOffs: BatchHandOff[] = [];
  let outcome: { readonly batch: Batch; readonly file: BatchFile | null; readonly existing: boolean };
  try {
    outcome = await run(async (tx) => {
      const opened = await openHistoryBatch(deps, tx, caller, kept);
      handOffs.push(...opened.handOffs);
      return opened.result;
    });
  } catch (error) {
    await originals.remove(caller.householdId, kept.id, caller.actorId);
    throw error;
  }
  // FR 3: the same file opens the batch already stored; this copy is not kept.
  if (outcome.existing) await originals.remove(caller.householdId, kept.id, caller.actorId);
  return { result: outcome, handOffs };
}

const NO_FILE = { uk: "Додайте файл історії.", en: "Add a history file." } as const;

/** BUD-21 FR 2 (row 243): one transaction of the space over its statements' batches and its history batches. */
export type MoveSpaceTx = <T>(
  work: (tx: { readonly statement: ParseBatchesTx; readonly history: HistoryTx }) => Promise<T>,
) => Promise<T>;

/**
 * «Вивести правила» in the statements' wizard (BUD-21@PoC FR 2, AC2; IMP-08@PoC FR 17; wave 2 row 243): one file of a
 * statements' batch leaves it for a history batch of its own, which opens the step «Перевірка розпізнавання»; the other
 * files stay in the batch and go on through the wizard. The client never sends the bytes again (Рішення ведучого
 * (2026-11-28), BUD-21 FR 2): the server reads the stored original and stores it as «файл історії» under the same checks
 * as an upload (FR 3), then — under the statements' batch's lock — the file leaves it with its parse, checks and
 * decisions, and its «виписка» original goes. The same file already stored as a history file opens that batch (FR 3).
 * No transaction is created. Audit entries hold states, counts and codes, never the file's name or content.
 */
export async function moveToHistoryFile(
  deps: BatchesDeps & { readonly engineVersion: string },
  run: MoveSpaceTx,
  originals: Originals,
  caller: { readonly actorId: string; readonly householdId: string },
  batchId: string,
  batchFileId: string,
): Promise<
  Handed<{
    readonly batch: Batch;
    readonly file: BatchFile | null;
    readonly existing: boolean;
    readonly statement: Batch;
  }>
> {
  if (!originals.read) throw new Error("The originals cannot be read here");
  const source = await run(async ({ statement }) => {
    const batch = await statement.findBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    if (!fileMayLeave(batch.state)) throw new BatchStateErrorFor(batch.state);
    const file = (await statement.files(batchId)).find((f) => f.id === batchFileId);
    if (!file?.fileId) throw new BatchNotFoundError();
    return { fileId: file.fileId, fileName: file.fileName };
  });
  const bytes = await originals.read(caller.householdId, source.fileId);
  if (!bytes) throw new BatchNotFoundError();
  const kept = await originals.store({
    householdId: caller.householdId,
    actorId: caller.actorId,
    fileName: source.fileName,
    kind: "history-file",
    declaredBytes: bytes.byteLength,
    budget: originals.budget(bytes.byteLength, HISTORY_FILE_BYTES),
    body: (async function* () {
      yield bytes;
    })(),
  });
  const handOffs: BatchHandOff[] = [];
  let outcome: Awaited<ReturnType<typeof moveToHistoryFile>>["result"];
  try {
    outcome = await run(async ({ statement, history }) => {
      const batch = await statement.lockBatch(batchId);
      if (!batch) throw new BatchNotFoundError();
      if (!fileMayLeave(batch.state)) throw new BatchStateErrorFor(batch.state);
      const files = await statement.files(batchId);
      // The same file still in the batch: a parallel move of it, or its batch's deletion, finds it gone (404).
      if (!files.some((f) => f.id === batchFileId && f.fileId === source.fileId))
        throw new BatchNotFoundError();
      const opened = await openHistoryBatch(deps, history, caller, kept, batchId);
      handOffs.push(...opened.handOffs);
      // IMP-08@main-flows FR 21: the files joined with this one are asked again, as when it is removed.
      await releaseJoined(statement, batchId, batchFileId);
      // The batch's own decisions go too: they were taken over the files as they were.
      await statement.dropDecisions(batchId, batchFileId);
      await statement.removeFile(batchId, batchFileId);
      const left = files.filter((f) => f.id !== batchFileId && f.fileId !== null).length;
      const next = stateAfterFileLeft(batch.state, left, await stateOfParses(statement, batchId));
      const updated = await statement.updateBatch(batchId, next, deps.now());
      handOffs.push(
        await handOff(statement, deps, {
          entityId: batchId,
          actorAccountId: caller.actorId,
          action: "update",
          changes: [
            { field: "state", before: batch.state, after: updated.state },
            { field: "files.toHistory", before: null, after: "1" },
          ],
        }),
      );
      return { ...opened.result, statement: updated };
    });
  } catch (error) {
    await originals.remove(caller.householdId, kept.id, caller.actorId);
    throw error;
  }
  if (outcome.existing) await originals.remove(caller.householdId, kept.id, caller.actorId);
  // The «виписка» original is no batch's any more.
  await originals.remove(caller.householdId, source.fileId, caller.actorId);
  return { result: outcome, handOffs };
}

type StoredOriginal = Awaited<ReturnType<Originals["store"]>>;

/**
 * FR 3: under the content's lock, the history batch still stored with the same file is opened (an action), else a new
 * history batch with this original and its read queued. `from` (FR 2, row 243): the statements' batch the file left.
 */
async function openHistoryBatch(
  deps: BatchesDeps & { readonly engineVersion: string },
  tx: HistoryTx,
  caller: { readonly actorId: string; readonly householdId: string },
  kept: StoredOriginal,
  from?: string,
): Promise<Handed<{ readonly batch: Batch; readonly file: BatchFile | null; readonly existing: boolean }>> {
  await tx.lockContent(kept.sha256);
  const at = deps.now();
  const existingId = await tx.historyByContent(kept.sha256);
  const existing = existingId ? await tx.lockBatch(existingId) : null;
  if (existing) {
    const batch = await tx.updateBatch(existing.id, existing.state, at);
    const h = await handOff(tx, deps, {
      entityId: existing.id,
      actorAccountId: caller.actorId,
      action: "update",
      changes: [
        { field: "history.reopened", before: null, after: "true" },
        ...(from ? [{ field: "history.from", before: null, after: "statement-batch" }] : []),
      ],
    });
    return { result: { batch, file: null, existing: true }, handOffs: [h] };
  }
  if ((await tx.parsesInLastHour()) + 1 > PARSE_FILES_PER_HOUR) throw new ParseRateLimited();
  const batch: Batch = {
    id: deps.newId(),
    householdId: caller.householdId,
    kind: "history",
    name: null,
    state: move("uploaded", "processing"),
    createdBy: caller.actorId,
    version: 1,
    createdAt: at,
    lastActionAt: at,
  };
  const file: BatchFile = {
    id: deps.newId(),
    batchId: batch.id,
    position: 1,
    fileName: kept.fileName,
    fileId: kept.id,
    format: kept.format,
    sizeBytes: kept.sizeBytes,
    rejectionCode: null,
    contentSha256: kept.sha256,
    createdAt: at,
  };
  await tx.insertBatch(batch);
  await tx.insertFile(file);
  const parse = pendingParse(deps, batch.id, file.id, caller.actorId, {}, at);
  await tx.upsertHistoryParse(parse);
  await tx.enqueueHistoryParse({ batchId: batch.id, batchFileId: file.id, parseId: parse.parseId });
  const h = await handOff(tx, deps, {
    entityId: batch.id,
    actorAccountId: caller.actorId,
    action: "create",
    // FR 26: «завантаження файлу історії» — the kind, the state and the format; never the name or the content.
    changes: [
      { field: "kind", before: null, after: "history" },
      { field: "state", before: null, after: batch.state },
      { field: "files.accepted", before: null, after: kept.format },
      ...(from ? [{ field: "history.from", before: null, after: "statement-batch" }] : []),
    ],
  });
  return { result: { batch, file, existing: false }, handOffs: [h] };
}

function pendingParse(
  deps: BatchesDeps & { readonly engineVersion: string },
  batchId: string,
  batchFileId: string,
  actorId: string,
  options: HistoryReadOptions,
  at: Date,
): HistoryFileParse {
  return {
    batchId,
    batchFileId,
    parseId: deps.newId(),
    state: "pending",
    refusalCode: null,
    engineVersion: deps.engineVersion,
    options,
    parseSealed: null,
    rowCount: null,
    missing: [],
    answersSealed: null,
    requestedBy: actorId,
    requestedAt: at,
    parsedAt: null,
    confirmedBy: null,
    confirmedAt: null,
  };
}

/** Steps of a history batch that are taken only before its confirmation (FR 6: corrections, then «Підтвердити»). */
export class HistoryConfirmed extends Error {
  constructor() {
    super("History file already confirmed");
    this.name = "HistoryConfirmed";
  }
}

/**
 * FR 6, AC9: the user's corrections — a column's role, the date order, the decimal separator, the sign — and the file
 * is read again with them from its original (a heavy job). Only a read or failed file not confirmed yet.
 */
export async function rereadHistoryFile(
  deps: BatchesDeps & { readonly engineVersion: string },
  tx: HistoryTx,
  actorId: string,
  batchId: string,
  options: HistoryReadOptions,
): Promise<Handed<Batch>> {
  const batch = await tx.lockBatch(batchId);
  const parse = batch ? await tx.historyParse(batchId, true) : null;
  if (!batch || !parse) throw new BatchNotFoundError();
  if (parse.confirmedAt) throw new HistoryConfirmed();
  if (batch.state !== "parsed" && batch.state !== "failed") throw new BatchStateErrorFor(batch.state);
  if ((await tx.parsesInLastHour()) + 1 > PARSE_FILES_PER_HOUR) throw new ParseRateLimited();
  const at = deps.now();
  const next = pendingParse(deps, batchId, parse.batchFileId, actorId, options, at);
  await tx.upsertHistoryParse(next);
  await tx.enqueueHistoryParse({ batchId, batchFileId: parse.batchFileId, parseId: next.parseId });
  const processing = await tx.updateBatch(batchId, move(batch.state, "processing"), at);
  const h = await handOff(tx, deps, {
    entityId: batchId,
    actorAccountId: actorId,
    action: "update",
    changes: [
      { field: "state", before: batch.state, after: processing.state },
      { field: "history.corrections", before: null, after: String(correctionCount(options)) },
    ],
  });
  return { result: processing, handOffs: [h] };
}

const correctionCount = (o: HistoryReadOptions): number =>
  (o.columns?.length ?? 0) +
  [
    o.encoding,
    o.delimiter,
    o.headerRow,
    o.dateOrder,
    o.decimalSeparator,
    o.sign,
    o.dateSource,
    o.amountColumn,
  ].filter((x) => x !== undefined).length;

export type HistoryPorts = Pick<ParsePorts, "original" | "seal"> & {
  parseHistory(householdId: string, bytes: Uint8Array, options: HistoryReadOptions): Promise<HistoryParse>;
};

/**
 * A read ends (FR 3, FR 30): the parse row, the batch «розібрано» or «не вдалося розібрати», and the audit hand-off —
 * states, counts and codes, never a value of the file.
 */
async function endRead(
  deps: BatchesDeps,
  tx: HistoryTx,
  batch: Batch,
  parse: HistoryFileParse,
  next: HistoryFileParse,
): Promise<readonly BatchHandOff[]> {
  await tx.upsertHistoryParse(next);
  const moved = await tx.updateBatch(
    batch.id,
    move(batch.state, next.state === "parsed" ? "parsed" : "failed"),
    deps.now(),
  );
  return [
    await handOff(tx, deps, {
      entityId: batch.id,
      actorAccountId: parse.requestedBy,
      action: "update",
      changes: [
        { field: "state", before: batch.state, after: moved.state },
        next.state === "parsed"
          ? { field: "history.rows", before: null, after: String(next.rowCount) }
          : { field: "history.refusal", before: null, after: next.refusalCode },
        { field: "history.missing", before: null, after: String(next.missing.length) },
      ],
    }),
  ];
}

const failedRead = (deps: BatchesDeps, parse: HistoryFileParse, code: string): HistoryFileParse => ({
  ...parse,
  state: "failed",
  refusalCode: code,
  parseSealed: null,
  rowCount: null,
  parsedAt: deps.now(),
});

/**
 * The job of a history file's read (ARC-04 FR 3: it can run again — a read not pending, of an older request, or a batch
 * no longer «в обробці» is left as it is, so a read already shown failed stays failed: EC17). A refusal marks the read
 * failed with its code (FR 3: the statement's ceilings and codes); any other failure throws — the job's handler marks
 * the read `READ_FAILED` at once (FR 30, `failHistoryRead`).
 */
export async function runHistoryParse(
  deps: BatchesDeps,
  tx: HistoryTx,
  ports: HistoryPorts,
  householdId: string,
  job: ParseJob,
): Promise<readonly BatchHandOff[]> {
  const parse = await tx.historyParse(job.batchId, true);
  if (!parse || parse.parseId !== job.parseId || parse.state !== "pending") return [];
  const batch = await tx.lockBatch(job.batchId);
  if (!batch || batch.state !== "processing") return [];
  const file = (await tx.files(job.batchId)).find((f) => f.id === parse.batchFileId);
  const refuse = (code: string) => endRead(deps, tx, batch, parse, failedRead(deps, parse, code));
  if (!file?.fileId) return refuse("FILE_MISSING");
  // BUD-21 FR 1, IMP-01 FR 4: a history file is read in the formats a statement is (CSV, TSV, an XLSX book's sheet).
  if (!readsAsStatement(file.format)) return refuse("FORMAT_NOT_PARSED");
  const bytes = await ports.original(householdId, file.fileId);
  if (!bytes) return refuse("FILE_MISSING");
  let parsed: HistoryParse;
  try {
    parsed = await ports.parseHistory(householdId, bytes, parse.options);
  } catch (error) {
    if (error instanceof ParseRefused) return refuse(error.code);
    throw error;
  }
  if (parsed.rows.length === 0) return refuse("NO_TRANSACTIONS");
  if (parsed.rows.length > HISTORY_ROWS_MAX) return refuse("TOO_MANY_ROWS");
  const plain = new TextEncoder().encode(JSON.stringify(parsed));
  if (plain.length > SEALED_HISTORY_MAX_BYTES) return refuse("CORRUPTED");
  return endRead(deps, tx, batch, parse, {
    ...parse,
    state: "parsed",
    refusalCode: null,
    parseSealed: await ports.seal(householdId, historyPurpose(parse.batchFileId, parse.parseId), plain),
    rowCount: parsed.rows.length,
    missing: parsed.missing,
    parsedAt: deps.now(),
  });
}

/** FR 30: why a read is shown failed though the file itself was not refused. */
export type HistoryReadFailure = "READ_FAILED" | "READ_STALLED";

/**
 * FR 30: the read `parseId` (null — whichever is pending) of the batch ends failed with `code`, if it is still pending
 * and the batch still «в обробці»; otherwise nothing changes. Nothing of the read is kept: no rows, so nothing is
 * half-created; the original stays until «Видалити файл» or a new read.
 */
export async function failHistoryRead(
  deps: BatchesDeps,
  tx: HistoryTx,
  batchId: string,
  parseId: string | null,
  code: HistoryReadFailure,
): Promise<readonly BatchHandOff[]> {
  const parse = await tx.historyParse(batchId, true);
  if (!parse || parse.state !== "pending" || (parseId !== null && parse.parseId !== parseId)) return [];
  const batch = await tx.lockBatch(batchId);
  if (!batch || batch.state !== "processing") return [];
  if (code === "READ_STALLED" && !readStalled(deps, parse)) return [];
  return endRead(deps, tx, batch, parse, failedRead(deps, parse, code));
}

/** FR 30: the read's progress — taken up by its job, else queued — stood still for 5 minutes. */
const readStalled = (deps: BatchesDeps, parse: HistoryFileParse): boolean =>
  progressStalled((parse.startedAt ?? parse.requestedAt).getTime(), deps.now().getTime());

/**
 * FR 30, owner's decision 4 of 2026-11-30: a read of the batch that is pending and whose progress has not changed for 5
 * minutes ends failed (`READ_STALLED`) when the file is looked at, so a file never stays «в обробці» for good; a later
 * end of its job changes nothing (EC17).
 */
export async function failStalledHistoryRead(
  deps: BatchesDeps,
  tx: HistoryTx,
  batchId: string,
): Promise<readonly BatchHandOff[]> {
  const parse = await tx.historyParse(batchId);
  if (!parse || parse.state !== "pending" || !readStalled(deps, parse)) return [];
  return failHistoryRead(deps, tx, batchId, parse.parseId, "READ_STALLED");
}

/** FR 30: a run of the read job took up the read — its progress moves to «читання» (a run of an older read: nothing). */
export async function markHistoryReadStarted(deps: BatchesDeps, tx: HistoryTx, job: ParseJob): Promise<void> {
  await tx.markHistoryReadStarted(job.batchId, job.parseId, deps.now());
}

/**
 * FR 30, AC37: «Прочитати ще раз» of a failed read — the file is read again from its original with the same options
 * as before (the user's corrections kept); a new read with its own job. Only a failed file not confirmed yet.
 */
export async function retryHistoryRead(
  deps: BatchesDeps & { readonly engineVersion: string },
  tx: HistoryTx,
  actorId: string,
  batchId: string,
): Promise<Handed<Batch>> {
  const batch = await tx.lockBatch(batchId);
  const parse = batch ? await tx.historyParse(batchId, true) : null;
  if (!batch || !parse) throw new BatchNotFoundError();
  if (parse.confirmedAt) throw new HistoryConfirmed();
  if (batch.state !== "failed") throw new BatchStateErrorFor(batch.state);
  if ((await tx.parsesInLastHour()) + 1 > PARSE_FILES_PER_HOUR) throw new ParseRateLimited();
  const at = deps.now();
  const next = pendingParse(deps, batchId, parse.batchFileId, actorId, parse.options, at);
  await tx.upsertHistoryParse(next);
  await tx.enqueueHistoryParse({ batchId, batchFileId: parse.batchFileId, parseId: next.parseId });
  const processing = await tx.updateBatch(batchId, move(batch.state, "processing"), at);
  const h = await handOff(tx, deps, {
    entityId: batchId,
    actorAccountId: actorId,
    action: "update",
    changes: [
      { field: "state", before: batch.state, after: processing.state },
      { field: "history.retry", before: parse.refusalCode, after: null },
    ],
  });
  return { result: processing, handOffs: [h] };
}

export interface HistoryView {
  readonly batch: Batch;
  readonly parse: HistoryFileParse;
  /** null until read (or refused). As shown (`shownHistory`): no full account or card number. */
  readonly parsed: HistoryParse | null;
  /** The confirmation's answers, in the words of `parsed`; null — not confirmed. */
  readonly answers: HistoryAnswers | null;
}

/** ENG-05@engine AC 15: a label's texts as `shownHistory` shows them. */
const shownLabel = <L extends { readonly category: string | null; readonly subcategory: string | null }>(
  label: L,
): L => ({ ...label, category: maskText(label.category), subcategory: maskText(label.subcategory) });

/** Answers in the words of the shown read: one saved before it was masked names the raw values. */
const shownAnswers = (a: HistoryAnswers, shown: ShownHistory): HistoryAnswers => ({
  ...a,
  transferValues: a.transferValues.map(shown.mark),
  accounts: a.accounts.map((x) => ({ ...x, value: shown.account(x.value) })),
  ...(a.labels ? { labels: a.labels.map((l) => ({ ...l, variants: l.variants.map(shownLabel) })) } : {}),
  ...(a.operationKinds
    ? { operationKinds: a.operationKinds.map((k) => ({ ...k, value: shown.mark(k.value) })) }
    : {}),
});

type Open = (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;

const decode = <T>(plain: Uint8Array): T => JSON.parse(new TextDecoder().decode(plain)) as T;

/** The review step's data (FR 5): the batch, its read and, once confirmed, the answers. EC9: open for 30 days. */
export async function historyViewOf(tx: HistoryTx, open: Open, batchId: string): Promise<HistoryView> {
  const { batch, parse, parsed, answers } = await readHistory(tx, open, batchId);
  return { batch, parse, parsed, answers };
}

/** `historyViewOf` with the labelling of its values (null until read). */
async function readHistory(
  tx: HistoryTx,
  open: Open,
  batchId: string,
): Promise<HistoryView & { readonly shown: ShownHistory | null }> {
  const batch = await tx.findBatch(batchId);
  const parse = batch ? await tx.historyParse(batchId) : null;
  if (!batch || !parse) throw new BatchNotFoundError();
  const shown =
    parse.parseSealed !== null
      ? shownHistory(
          decode<HistoryParse>(
            await open(historyPurpose(parse.batchFileId, parse.parseId), parse.parseSealed),
          ),
        )
      : null;
  const answers =
    parse.answersSealed !== null
      ? decode<HistoryAnswers>(
          await open(answersPurpose(parse.batchFileId, parse.parseId), parse.answersSealed),
        )
      : null;
  return {
    batch,
    parse,
    parsed: shown?.parsed ?? null,
    answers: answers && shown ? shownAnswers(answers, shown) : answers,
    shown,
  };
}

/** The engine's suggestion of the values that mark a transfer (FR 5), until the user answers. */
export const suggestedTransfers = (parsed: HistoryParse): string[] =>
  parsed.transfers.values.filter((v) => v.transfer).map((v) => v.value);

/**
 * «Підтвердити» (FR 6): the read the user saw (`parseId`; a read since — 409) with the answers — the values that mark a
 * transfer (default: the engine's suggestion) and the account of each value (the accounts are checked by the caller).
 * Refused while the file lacks what rules need (FR 4) or no row is read. Without it nothing is created (EC9); the next
 * parts create the missing categories and start the derivation here (BUD-21 b, c).
 */
export async function confirmHistoryFile(
  deps: BatchesDeps,
  tx: HistoryTx,
  ports: {
    readonly open: Open;
    readonly seal: (purpose: string, plain: Uint8Array) => Promise<Uint8Array>;
    /** BUD-21 b: the matching of labels; absent — no category is created (the routes without it). */
    readonly labels?: HistoryLabelsPort;
  },
  actorId: string,
  batchId: string,
  input: {
    readonly parseId: string;
    readonly transferValues?: readonly string[];
    readonly accounts?: readonly { readonly value: string; readonly accountId: string | null }[];
    readonly labels?: readonly HistoryLabelChoice[];
    /** FR 31: the user's meaning of operation-type values; absent — the engine's. */
    readonly operationKinds?: readonly OperationKindAnswer[];
  },
): Promise<Handed<HistoryView>> {
  const locked = await tx.lockBatch(batchId);
  if (!locked) throw new BatchNotFoundError();
  const { parse, parsed, shown } = await readHistory(tx, ports.open, batchId);
  if (parse.confirmedAt) throw new HistoryConfirmed();
  if (parse.parseId !== input.parseId || locked.state !== "parsed" || !parsed || !shown)
    throw new BatchStateErrorFor(locked.state);
  if (parsed.missing.length > 0) throw new HistoryNotReady(parsed.missing);
  const kinds = (input.operationKinds ?? []).map((k) => ({ ...k, value: shown.mark(k.value) }));
  const typeValues = new Set((parsed.operationTypes?.values ?? []).map((v) => v.value));
  kinds.forEach((k, i) => {
    if (!typeValues.has(k.value) || kinds.findIndex((x) => x.value === k.value) !== i)
      throw new HistoryAnswerRefused("operationKinds", i);
  });
  const rows = historyRowsOf(parsed, kinds);
  const known = new Set(parsed.transfers.values.map((v) => v.value));
  const transferValues =
    input.transferValues?.map(shown.mark) ??
    (kinds.length > 0 ? transfersOf(parsed, kinds) : suggestedTransfers(parsed));
  transferValues.forEach((v, i) => {
    if (!known.has(v)) throw new HistoryAnswerRefused("transferValues", i);
  });
  const marked = classifyRows(rows, new Set(transferValues));
  const counts = labelCounts(marked.read);
  const choices = (input.labels ?? []).map(shownLabel);
  let action: LabelAction | undefined;
  if (ports.labels) {
    const planned = await ports.labels.plan(counts, choices);
    if (!planned.ok) throw refused(planned.refusal);
    action = labelActions(planned.plan);
  }
  const { read, summary } = action ? classifyRows(rows, new Set(transferValues), action) : marked;
  const accountsInFile = new Set(read.flatMap((r) => (r.account === null ? [] : [r.account])));
  const accounts = (input.accounts ?? []).map((a) => ({ ...a, value: shown.account(a.value) }));
  accounts.forEach((a, i) => {
    if (!accountsInFile.has(a.value) || accounts.findIndex((b) => b.value === a.value) !== i)
      throw new HistoryAnswerRefused("accounts", i);
  });
  if (summary.read === 0) throw new HistoryNotReady(["rows"]);
  // FR 7: the categories are created now (module categories, its own transaction and one audit entry); a confirmation
  // that fails after it finds them by name the next time, so nothing is created twice.
  let labels: readonly ResolvedLabelAnswer[] | undefined;
  if (ports.labels) {
    const confirmed = await ports.labels.confirm(counts, choices);
    if (!confirmed.ok) throw refused(confirmed.refusal);
    labels = confirmed.resolved;
  }
  const answers: HistoryAnswers = {
    v: 1,
    transferValues: [...transferValues],
    accounts: [...accounts],
    ...(labels ? { labels: labels.map((l) => ({ ...l, variants: l.variants.map((v) => ({ ...v })) })) } : {}),
    ...(kinds.length > 0 ? { operationKinds: kinds.map((k) => ({ value: k.value, kind: k.kind })) } : {}),
  };
  const at = deps.now();
  const confirmed: HistoryFileParse = {
    ...parse,
    answersSealed: await ports.seal(
      answersPurpose(parse.batchFileId, parse.parseId),
      new TextEncoder().encode(JSON.stringify(answers)),
    ),
    confirmedBy: actorId,
    confirmedAt: at,
  };
  await tx.upsertHistoryParse(confirmed);
  const batch = await tx.updateBatch(batchId, locked.state, at);
  const h = await handOff(tx, deps, {
    entityId: batchId,
    actorAccountId: actorId,
    action: "update",
    // FR 26: «підтвердження розпізнавання» — counts only.
    changes: [
      { field: "history.confirmed", before: null, after: "true" },
      { field: "history.read", before: null, after: String(summary.read) },
      { field: "history.transfers", before: null, after: String(summary.transfers) },
      {
        field: "history.skipped",
        before: null,
        after: String(summary.skipped.reduce((n, s) => n + s.count, 0)),
      },
    ],
  });
  return { result: { batch, parse: confirmed, parsed, answers }, handOffs: [h] };
}

/** BUD-21 c (row 235): a categorised row of a confirmed history file, as module categorization derives rules from it. */
export interface DerivationSourceRow {
  readonly row: number;
  readonly date: string;
  readonly amount: string;
  readonly currency: string | null;
  readonly counterparty: string | null;
  readonly description: string | null;
  /** The description shown to the user: an IBAN or a card number masked to its last 4 characters. */
  readonly shown: string | null;
  readonly accountId: string | null;
  /** The space's category of the row's label; null — a transfer (FR 8: a transfer has no category). */
  readonly categoryId: string | null;
  /** FR 8, FR 16 (row 236): the row is a transfer — by the transfer mark or a label marked as a transfer. */
  readonly transfer: boolean;
  readonly tags: readonly string[];
  /** BUD-21 FR 32: the row's MCC when the file has such a column. */
  readonly mcc: string | null;
  /**
   * BUD-21 FR 9: the row's text columns in the order the merchant is looked for (counterparty, description, the other
   * text columns left to right); absent — one text column or none (`counterparty` / `description`).
   */
  readonly texts?: readonly string[];
}

/**
 * BUD-21 FR 7–11, FR 16, FR 17 (rows 235, 236): the rows the derivation works on — those of the confirmed read that are
 * not skipped (FR 8, EC5, EC12): a transfer (FR 16, without a category), else with the space's category its label
 * became (FR 7, AC8), the account of the space its account value was matched with (FR 11), its currency (the file's,
 * else the matched account's when that has one currency) and its tags (FR 17). Null — no history batch, or not
 * confirmed.
 */
export async function derivationRows(
  tx: HistoryTx,
  open: Open,
  batchId: string,
  accountCurrency: (accountId: string) => Promise<string | null>,
): Promise<DerivationSourceRow[] | null> {
  let view: HistoryView;
  try {
    view = await historyViewOf(tx, open, batchId);
  } catch (error) {
    if (error instanceof BatchNotFoundError) return null;
    throw error;
  }
  const { parsed, answers } = view;
  if (!parsed || !answers || !view.parse.confirmedAt) return null;
  const resolved = rowCategories(answers.labels ?? []);
  const rows = historyRowsOf(parsed, answers.operationKinds);
  const { read } = classifyRows(rows, new Set(answers.transferValues), (category, subcategory) => {
    const action = resolved({ category, subcategory })?.action;
    return action === "transfer" || action === "skip" ? action : undefined;
  });
  const accounts = new Map(answers.accounts.map((a) => [a.value, a.accountId]));
  const currencies = new Map<string, string | null>();
  const out: DerivationSourceRow[] = [];
  for (const r of read) {
    const label = r.transfer ? null : resolved(r);
    const categoryId = label?.action === "category" ? label.categoryId : null;
    if (!r.transfer && categoryId === null) continue;
    const accountId = r.account === null ? null : (accounts.get(r.account) ?? null);
    // FR 28: the matched account's currency comes before the code in the amount column's name.
    let currency = r.currency;
    if (((currency === null && !r.currencyUnknown) || r.currencyFromHeader) && accountId !== null) {
      if (!currencies.has(accountId)) currencies.set(accountId, await accountCurrency(accountId));
      currency = currencies.get(accountId) ?? currency;
    }
    out.push({
      row: r.row,
      date: r.date!,
      amount: r.amount!,
      currency,
      // ENG-05@engine FR 6: the derivation keeps these texts in its suggestions and rules, so they are masked here.
      counterparty: maskText(r.counterparty),
      description: maskText(r.description),
      shown: maskText(r.description ?? r.counterparty),
      accountId,
      categoryId,
      transfer: r.transfer,
      // FR 8 (owner decision 2026-11-30): a transfer row's label is carried as its tag.
      tags: (r.transfer
        ? withTransferLabel(splitTags(r.tags).tags, r.category, r.subcategory)
        : splitTags(r.tags).tags
      ).map((t) => maskText(t)),
      mcc: r.mcc ?? null,
      ...(r.texts ? { texts: r.texts.map((t) => maskText(t)) } : {}),
    });
  }
  return out;
}
