import { lostChanges, removedByKind } from "./reread-decisions.ts";
import {
  bankName,
  PARSE_PROFILE_SET_VERSION,
  type DetectedAccount,
  type FormatSignature,
  type HistoryParse,
  type HistoryReadOptions,
  type Institution,
  type ParseRules,
  type ReadOptions,
  type StatementChecks,
  FLAG_SEVERITY,
  type EngineReading,
  type StatementOptions,
  type StatementParse,
  type StatementEvent,
  shapedAnswers,
  type EngineAnswers,
} from "../../file-parsers/index.ts";
import type { OrderingTemplate } from "../../import-recipes/index.ts";
import {
  accountFor,
  reissuedFor,
  batchStateAfterParse,
  move,
  PARSE_FILES_PER_HOUR,
  PARSE_REFUSALS,
  takesNamedParse,
  takesParse,
  type BatchState,
  type AccountCandidate,
  type AccountPick,
  type ParseRefusalCode,
  type ParseState,
} from "../domain/index.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type Batch,
  type BatchesDeps,
  type BatchHandOff,
  type FileRejection,
  type Handed,
} from "./batches.ts";
import { readCorrectedErrorFile } from "../domain/error-file-profile.ts";
import { withAccountBalances, type FileChecks } from "./account-balances.ts";
import type { FoundEvidence, StatementEndsLookup } from "./account-evidence-of.ts";
import type { PreviousAccount } from "./previous-accounts-of.ts";
import { recordChecks, releaseJoined, splitDisproved, type ReviewBatchesTx } from "./decisions.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import {
  amountColumns,
  answersPlain,
  auditedAnswers,
  dependsOnAmountColumn,
  engineAnswersPurpose,
  reopenedByAccount,
  reopenedByColumns,
  type AccountTold,
  type TableColumn,
} from "./engine-answers.ts";
import type { RememberedTable } from "./account-memory.ts";
import {
  chosenCurrencyOf,
  holdsOf,
  readAnew,
  type EngineAnswer,
  type NewEnginePorts,
  pinEngine,
} from "./engine-read.ts";
import { budgeted, ParseRefused, type SealedBinding, type StatementReads } from "./parse-budget.ts";

export { ParseRefused };
import type { Decided, DecisionInput, FileReview } from "./review.ts";

/**
 * The parse step of a batch (IMP-01@PoC FR 5, FR 6, FR 9, FR 10, FR 13, FR 15, FR 19, FR 21; IMP-19@PoC FR 3–5;
 * IMP-05@PoC FR 3; wave 2, the gap row before rows 44–46). «Розібрати» moves the batch to «в обробці» and queues one
 * heavy job per accepted file (ARC-04 FR 5: the worker runs at most its heavy limit at a time); each job parses its file
 * in the isolated parse worker (file-parsers, ADR-0012) with the chosen recipe, or the space's recipe matched by the
 * file's format fingerprint, and the chosen account; it stores the parsed rows sealed with the space's key and records
 * the checks with the previous statement's history gap (`recordChecks`). The last file done moves the batch to
 * «розібрано», «потребує перегляду» or «не вдалося розібрати». Never logs or audits a value of the file (#624): audit
 * entries hold states, counts and codes.
 */
export interface FileParse {
  readonly batchFileId: string;
  readonly batchId: string;
  /** A new id per request: a job of an older request finds another and does nothing. */
  readonly parseId: string;
  readonly recipeId: string | null;
  readonly usedRecipeId: string | null;
  /** IMP-01 FR 9: the used recipe's version at the parse; absent or null — none (or parsed before it was kept). */
  readonly usedRecipeVersion?: number | null;
  /** IMP-01 FR 9: the version of the engine's set of bank profiles the file was parsed with; null — not yet parsed. */
  readonly profileSetVersion?: string | null;
  readonly recipeFormat: "match" | "changed" | "unknown" | null;
  /**
   * IMP-07 FR 7, AC2: no template matched the file's format, but this one's is similar (header similarity from 0.5,
   * two decimals): «Формат змінився — перегляньте». Never applied automatically. Absent — none.
   */
  readonly similar?: { readonly recipeId: string; readonly similarity: number } | null;
  readonly accountId: string | null;
  readonly state: ParseState;
  readonly refusalCode: string | null;
  readonly engineVersion: string;
  /** The parse (reading, analysis, rows) sealed with the space's key; null until parsed. */
  readonly rowsSealed: Uint8Array | null;
  readonly rowCount: number | null;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  readonly parsedAt: Date | null;
  /**
   * BUD-21@PoC FR 2, IMP-08@PoC FR 17 (row 243): «Імпортувати як виписку» — the columns of the user's own analysis are
   * not read for this file. Absent — false.
   */
  readonly asStatement?: boolean;
  /**
   * IMP-09@PoC FR 8, AC5: the signature of the file's format — always its read without a recipe (what the next file's
   * parse matches templates by), also when a recipe was chosen. It holds no
   * value of the file. Absent or null — not parsed yet (or parsed before it was kept).
   */
  readonly fileFormat?: FormatSignature | null;
  /**
   * IMP-14@import FR 4, FR 5: the batch of the space whose error file this file is (the built-in profile «Файл помилок»
   * recognised its header): the new batch is a correction of it, and its balance is not reconciled («залишок не
   * перевірявся»). Absent or null — an ordinary file, or an error file that names no batch of this space.
   */
  readonly correctsBatchId?: string | null;
}

/** The job of one file's parse: ids only (ADR-0015: nothing of the file in the queue). */
export interface ParseJob {
  readonly batchId: string;
  readonly batchFileId: string;
  readonly parseId: string;
  /**
   * IMP-08 FR 4: the file's first parse, with no answer to the category question yet — a bank statement with a column of
   * categories is then read by its default («категорії банку»). Absent on every later parse: the stored choice stands.
   */
  readonly initial?: boolean | undefined;
  /** ENG-05@engine FR 10: the amount columns of the reading the chosen currency replaces. */
  readonly columns?: TableColumn[] | undefined;
  /** ENG-08@engine FR 16: a re-read the app starts itself of the old engine's reading stays with the old engine. */
  readonly oldReading?: boolean | undefined;
  /** ENG-05@engine FR 7: the account the file keeps was picked by the server, never named by the person. */
  readonly picked?: boolean | undefined;
}

/** The answers kept with a file (ENG-08@engine FR 6), of their shape; none kept — empty. */
export async function storedAnswers(
  tx: Pick<ParseTx, "engineAnswers">,
  ports: Pick<ParsePorts, "open">,
  householdId: string,
  batchFileId: string,
): Promise<EngineAnswers> {
  const sealed = await tx.engineAnswers(batchFileId);
  if (!sealed) return {};
  if (!ports.open) throw new Error("Stored answers cannot be opened");
  const plain = await ports.open(householdId, engineAnswersPurpose(batchFileId), sealed);
  return shapedAnswers(JSON.parse(new TextDecoder().decode(plain)), []);
}

export interface ParseTx {
  upsertParse(parse: FileParse): Promise<void>;
  /**
   * The batch's parses. A parse's sealed rows (up to 256 MiB, IMP-19@main-flows FR 2) are read only for `rowsOf`: one
   * batch file's id, or `"all"`; every other parse comes with `rowsSealed: null` (security review of #1612: a list of
   * the batch, polled every second, never carries every file's rows).
   */
  parses(batchId: string, rowsOf?: string): Promise<FileParse[]>;
  /** One file's parse, locked for the rest of the transaction. */
  lockParse(batchFileId: string): Promise<FileParse | null>;
  enqueueParse(job: ParseJob): Promise<void>;
  /** Parse jobs of the space queued in the last hour (the database's clock). */
  parsesInLastHour(): Promise<number>;
  /** A new parse of the whole batch makes its review stale: its checks and decisions go. */
  dropReview(batchId: string): Promise<void>;
  /** ENG-08@engine FR 6: the sealed answers kept with one file, or null. */
  engineAnswers(batchFileId: string): Promise<Uint8Array | null>;
  /** Keeps a file's sealed answers in place of the earlier ones. */
  saveEngineAnswers(batchId: string, batchFileId: string, sealed: Uint8Array, at: Date): Promise<void>;
  /** A parse of the whole batch from the start takes every file's answers with it; returns how many had them. */
  dropEngineAnswers(batchId: string): Promise<number>;
  /** IMP-01@main-flows FR 11: one file's checks and own decisions go (its new read was refused). */
  dropFileReview(batchId: string, batchFileId: string): Promise<void>;
  /** BUD-21 FR 2 (row 243): a file leaves the batch, with its parse, checks and decisions. */
  removeFile(batchId: string, batchFileId: string): Promise<void>;
}

export type ParseBatchesTx = ReviewBatchesTx & ParseTx;

/** The person's choice for one file (FR 1: the account of each file; IMP-06 FR 1: the recipe). */
export interface ParseRequest {
  readonly fileId: string;
  /** Absent — the choice of the file's previous parse; null — none. */
  readonly recipeId?: string | null;
  /** Absent — the account of the file's previous parse; null — none. */
  readonly accountId?: string | null;
  /**
   * BUD-21 FR 2, IMP-08 FR 17: «Імпортувати як виписку» for a file that looks like a history file (true), or its
   * columns of the user's analysis read again (false); absent — the answer of the file's previous parse.
   */
  readonly asStatement?: boolean;
}

export type ParseRequestIssue = "UNKNOWN_FILE" | "UNKNOWN_RECIPE" | "UNKNOWN_ACCOUNT";

/** A request names a file, recipe or account that is not the batch's or the space's; nothing was written. */
export class ParseRequestRefused extends Error {
  readonly issue: ParseRequestIssue;
  readonly index: number;
  readonly field: "fileId" | "recipeId" | "accountId";

  constructor(issue: ParseRequestIssue, index: number, field: "fileId" | "recipeId" | "accountId") {
    super(`Parse request ${index} refused: ${issue}`);
    this.name = "ParseRequestRefused";
    this.issue = issue;
    this.index = index;
    this.field = field;
  }
}

/** The space's parse requests of the last hour are at the ceiling (`PARSE_FILES_PER_HOUR`). */
export class ParseRateLimited extends Error {
  constructor() {
    super("Too many parse requests");
    this.name = "ParseRateLimited";
  }
}

async function handOff(
  tx: ParseBatchesTx,
  deps: BatchesDeps,
  h: Omit<BatchHandOff, "changeId">,
): Promise<BatchHandOff> {
  const full = { ...h, changeId: deps.newId() };
  await tx.enqueueHandOff(full);
  return full;
}

const sameId = (a: string | null, b: string | null): boolean => a?.toLowerCase() === b?.toLowerCase();

/**
 * «Розібрати» (FR 5, FR 21). With no file named, every accepted file of the batch is queued, with no recipe or account
 * chosen; a batch parsed before is parsed again from the start: its checks and decisions go.
 *
 * With files named (IMP-01@main-flows FR 11), only those are queued: every other file keeps its parse, checks and
 * decisions. A recipe, account or answer the request leaves out is the one of the file's previous parse; null clears it.
 * The queued file's own decisions go as a new record of its checks would drop them (`recordChecks`: its `own` account
 * decision stays), and the batch's decisions go when the file had been read: they were taken over its rows too. A
 * named file whose parse is still pending is left to it — the same choice queues nothing, another one is refused (409):
 * the running job holds the parse's row, so it is never superseded under it. The batch stays «в обробці» until every
 * queued file is done. The recipes and accounts are checked by the caller first (`ParseRequestRefused`).
 */
export async function requestParse(
  deps: BatchesDeps & { readonly engineVersion: string },
  tx: ParseBatchesTx,
  actorId: string,
  batchId: string,
  requests: readonly ParseRequest[],
  engine?: EngineReread,
): Promise<Handed<Batch>> {
  const batch = await tx.lockBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const named = requests.length > 0;
  if (!(named ? takesNamedParse(batch.state) : takesParse(batch.state)))
    throw new BatchStateErrorFor(batch.state);
  const accepted = (await tx.files(batchId)).filter((f) => f.fileId !== null);
  if (accepted.length === 0) throw new BatchStateErrorFor(batch.state);
  const chosen = new Map<string, ParseRequest>();
  requests.forEach((r, i) => {
    if (!accepted.some((f) => f.id === r.fileId) || chosen.has(r.fileId))
      throw new ParseRequestRefused("UNKNOWN_FILE", i, "fileId");
    chosen.set(r.fileId, r);
  });
  const at = deps.now();
  const stored = new Map((await tx.parses(batchId)).map((p) => [p.batchFileId, p]));
  const todo = accepted.flatMap((f) => {
    if (named && !chosen.has(f.id)) return [];
    const r = chosen.get(f.id);
    const prior = stored.get(f.id);
    const recipeId = r?.recipeId !== undefined ? r.recipeId : named ? (prior?.recipeId ?? null) : null;
    const accountId = r?.accountId !== undefined ? r.accountId : named ? (prior?.accountId ?? null) : null;
    const asStatement = r?.asStatement ?? prior?.asStatement ?? false;
    if (prior?.state === "pending") {
      const same =
        sameId(recipeId, prior.recipeId) &&
        sameId(accountId, prior.accountId) &&
        asStatement === (prior.asStatement ?? false);
      if (!same) throw new BatchStateErrorFor(batch.state);
      return [];
    }
    // IMP-08 FR 4: a file never parsed yet — no parse, or one that failed with the default not taken — has no answer to
    // keep, so its next parse takes the default.
    const initial =
      r?.asStatement === undefined && (!prior || (prior.state !== "parsed" && prior.asStatement !== true));
    return [{ fileId: f.id, recipeId, accountId, asStatement, initial }];
  });
  // Every named file is being read already: nothing changes, so nothing is written or audited.
  if (todo.length === 0) return { result: batch, handOffs: [] };
  if ((await tx.parsesInLastHour()) + todo.length > PARSE_FILES_PER_HOUR) throw new ParseRateLimited();
  const moved = named && engine && (await engine.ports.newEngine?.(engine.householdId)) ? engine : null;
  const reviews = moved ? await tx.reviews(batchId) : [];
  let dropped = 0;
  let lost: readonly Decided[] = [];
  if (named)
    lost = await dropStaleDecisions(
      tx,
      batchId,
      todo.map((t) => ({
        fileId: t.fileId,
        cleared: t.accountId === null ? (stored.get(t.fileId)?.accountId ?? null) : null,
      })),
    );
  else {
    if ((await tx.reviews(batchId)).some((r) => r.checks.engine)) {
      const engineRead = new Set(
        (await tx.reviews(batchId)).filter((r) => r.checks.engine).map((r) => r.batchFileId),
      );
      lost = removedByKind(
        (await tx.decisions(batchId)).filter((d) => d.fileId === null || engineRead.has(d.fileId)),
        [],
      );
    }
    await tx.dropReview(batchId);
    dropped = await tx.dropEngineAnswers(batchId);
  }
  const reopened: AuditChange[][] = [];
  const decisions = moved ? await tx.decisions(batchId) : [];
  for (const t of todo) {
    // ENG-08@engine FR 7: another account named for the file reopens the answers that depend on it. Read before the
    // parse row loses its sealed rows.
    let columns: TableColumn[] | undefined;
    if (moved && chosen.get(t.fileId)?.accountId !== undefined && stored.get(t.fileId)?.state === "parsed") {
      const from = reviews.find((r) => r.batchFileId === t.fileId)?.accountId ?? null;
      const was = await toldOf(moved, t.fileId, from, moved.before);
      const now = await toldOf(moved, t.fileId, t.accountId, decisions);
      columns = await beforeReread(tx, moved, batchId, t.fileId, was, now, reopened, at);
    }
    // Read before the parse row loses its sealed rows. A request that repeats the account the file is bound to (the web
    // does) names nothing new, so the mark stays.
    const picked =
      moved !== null &&
      t.accountId !== null &&
      sameId(t.accountId, stored.get(t.fileId)?.accountId ?? null) &&
      (await pickedBefore(tx, moved, batchId, t.fileId));
    const parse: FileParse = {
      batchFileId: t.fileId,
      batchId,
      parseId: deps.newId(),
      recipeId: t.recipeId,
      usedRecipeId: null,
      recipeFormat: null,
      accountId: t.accountId,
      state: "pending",
      refusalCode: null,
      engineVersion: deps.engineVersion,
      rowsSealed: null,
      rowCount: null,
      requestedBy: actorId,
      requestedAt: at,
      parsedAt: null,
      asStatement: t.asStatement,
    };
    await tx.upsertParse(parse);
    await tx.enqueueParse({
      batchId,
      batchFileId: t.fileId,
      parseId: parse.parseId,
      ...(t.initial ? { initial: true } : {}),
      ...(columns && { columns }),
      ...(picked ? { picked: true } : {}),
    });
  }
  const state = batch.state === "processing" ? batch.state : move(batch.state, "processing");
  const processing = await tx.updateBatch(batchId, state, at);
  const h = await handOff(tx, deps, {
    entityId: batchId,
    actorAccountId: actorId,
    action: "update",
    changes: [
      { field: "state", before: batch.state, after: processing.state },
      { field: "files.parse", before: null, after: String(todo.length) },
      {
        field: "files.recipes",
        before: null,
        after: String([...chosen.values()].filter((r) => r.recipeId).length),
      },
      ...(dropped > 0 ? [{ field: "files.answers.dropped", before: null, after: String(dropped) }] : []),
      ...lostChanges(lost),
    ],
  });
  const answers = await reopenedHandOffs(tx, deps, batchId, actorId, reopened);
  return { result: processing, handOffs: [h, ...answers] };
}

/**
 * IMP-01@main-flows FR 11: before files are read again, the decisions their new rows make stale go — each file's, and the
 * batch's when the file had been read — with its checks. The file's own account and its currency stay for `recordChecks`
 * to keep or drop. Its checks stay with them, and while another file is put into this one (IMP-08 FR 21): they give the
 * decision its currency, and the proof of the joined files, until the new ones are recorded. An account the request
 * clears is not kept by the file's decision either: the file is read without it, so it is asked again. Returns the
 * decisions removed from the files the new engine read, and the batch's own with them, for the audit.
 */
async function dropStaleDecisions(
  tx: ParseBatchesTx,
  batchId: string,
  files: readonly { readonly fileId: string; readonly cleared: string | null }[],
): Promise<readonly Decided[]> {
  const reviews = await tx.reviews(batchId);
  const read = new Set(reviews.map((r) => r.batchFileId));
  const engineRead = new Set(
    reviews.flatMap((r) =>
      r.checks.engine && files.some((f) => f.fileId === r.batchFileId) ? [r.batchFileId] : [],
    ),
  );
  const before = await tx.decisions(batchId);
  const joined = new Set(
    before.flatMap(({ decision: d }) =>
      d.kind === "file-account" && d.intoFile !== undefined ? [d.intoFile] : [],
    ),
  );
  for (const { fileId, cleared } of files) {
    if (!read.has(fileId)) continue;
    const slots = [`file-account:${fileId}:${OWN_ACCOUNT}`, `account-currency:${fileId}:${OWN_ACCOUNT}`];
    const kept = await tx.decisions(batchId, { limit: slots.length, slots });
    const names = ({ decision: d }: Decided) =>
      cleared !== null &&
      d.kind === "file-account" &&
      d.action === "existing" &&
      sameId(d.accountId ?? null, cleared);
    const own = kept.some(names) ? [] : kept;
    await tx.dropDecisions(batchId, fileId);
    if (own.length === 0 && !joined.has(fileId)) await tx.dropFileReview(batchId, fileId);
    for (const d of own) await tx.upsertDecision(batchId, d);
  }
  if (engineRead.size === 0) return [];
  const ofEngine = (d: Decided) => d.fileId === null || engineRead.has(d.fileId);
  return removedByKind(before.filter(ofEngine), (await tx.decisions(batchId)).filter(ofEngine));
}

/** The kinds of account whose balances a statement is read against (a card's and a loan's debt is printed positive). */
export const READ_BY_KIND: ReadonlySet<string> = new Set(["credit-card", "loan"]);

/**
 * IMP-08@main-flows FR 3, FR 7 (defect of the acceptance run): «Файли» asks no account, so a file that names none is
 * parsed with none, and a card's or a loan's debt printed positive is not read as a debt. When «Рахунки» binds such a
 * file to an existing account of that kind (`own` decision), the file is parsed again for the account — as the choice
 * on «Файли» did before — and the decision stays (`recordChecks` keeps it). IMP-05 FR 10: the decision is replaceable,
 * so a file whose account came from its own decision (`ownBound`) is read again when the new choice differs from the
 * account it was read for — for the new account when that is a card or a loan, else for none. Any other file is never
 * unbound. `kinds`: the chosen accounts' kinds, by lower-case id. Returns the hand-offs; none when no file needs it.
 */
export async function rereadForKind(
  deps: BatchesDeps & { readonly engineVersion: string },
  tx: ParseBatchesTx,
  actorId: string,
  batchId: string,
  inputs: readonly DecisionInput[],
  kinds: ReadonlyMap<string, string>,
  ownBound: ReadonlySet<string> = new Set(),
  engine?: EngineReread,
): Promise<BatchHandOff[]> {
  // The last own decision of each file, by the account it is to be read for (null — none).
  const wanted = new Map<string, string | null>();
  for (const d of inputs) {
    if (d.kind !== "file-account" || d.account !== OWN_ACCOUNT) continue;
    const accountId = d.action === "existing" ? d.accountId : undefined;
    wanted.set(
      d.fileId,
      accountId !== undefined && READ_BY_KIND.has(kinds.get(accountId.toLowerCase()) ?? "")
        ? accountId.toLowerCase()
        : null,
    );
  }
  const told = inputs.some(
    (d) => (d.kind === "file-account" && d.account === OWN_ACCOUNT) || d.kind === "account-currency",
  );
  const on = told && engine && (await engine.ports.newEngine?.(engine.householdId)) ? engine : null;
  if (wanted.size === 0 && !on) return [];
  const batch = await tx.lockBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const reviews = new Map((await tx.reviews(batchId)).map((r) => [r.batchFileId, r]));
  // ENG-05@engine FR 10: a file the new engine read goes by what the engine would be told now, not by the kind.
  const engineRead = on ? await engineRereads(tx, on, batchId, inputs, [...reviews.values()]) : new Map();
  const todo = [...wanted].filter(([fileId, accountId]) => {
    const read = reviews.get(fileId);
    if (read === undefined || (on && read.checks.engine)) return false;
    if (read.accountId === null) return accountId !== null;
    return ownBound.has(fileId) && accountId?.toLowerCase() !== read.accountId.toLowerCase();
  });
  for (const [fileId, { accountId }] of engineRead) todo.push([fileId, accountId]);
  if (todo.length === 0) return [];
  if (!takesParse(batch.state)) throw new BatchStateErrorFor(batch.state);
  const at = deps.now();
  let queued = 0;
  const reopened: AuditChange[][] = [];
  for (const [fileId, accountId] of todo) {
    const parse = await tx.lockParse(fileId);
    if (parse?.state !== "parsed") continue;
    if ((await tx.parsesInLastHour()) + 1 > PARSE_FILES_PER_HOUR) throw new ParseRateLimited();
    const again = engineRead.get(fileId);
    // Read before the parse row loses its sealed rows.
    const columns = again
      ? await beforeReread(tx, on!, batchId, fileId, again.was, again.now, reopened, at)
      : undefined;
    const next: FileParse = {
      ...parse,
      parseId: deps.newId(),
      accountId,
      state: "pending",
      refusalCode: null,
      engineVersion: deps.engineVersion,
      rowsSealed: null,
      rowCount: null,
      requestedBy: actorId,
      requestedAt: at,
      parsedAt: null,
    };
    await tx.upsertParse(next);
    await tx.enqueueParse({
      batchId,
      batchFileId: fileId,
      parseId: next.parseId,
      ...(columns && { columns }),
      ...(!reviews.get(fileId)?.checks?.engine ? { oldReading: true } : {}),
    });
    queued += 1;
  }
  if (queued === 0) return [];
  const processing = await tx.updateBatch(batchId, move(batch.state, "processing"), at);
  return [
    await handOff(tx, deps, {
      entityId: batchId,
      actorAccountId: actorId,
      action: "update",
      changes: [
        { field: "state", before: batch.state, after: processing.state },
        { field: "files.parse", before: null, after: String(queued) },
      ],
    }),
    ...(await reopenedHandOffs(tx, deps, batchId, actorId, reopened)),
  ];
}

type AuditChange = BatchHandOff["changes"][number];

/** One entry per file, so each stays within the audit's ceiling of changes. */
async function reopenedHandOffs(
  tx: ParseBatchesTx,
  deps: BatchesDeps,
  batchId: string,
  actorId: string,
  files: readonly AuditChange[][],
): Promise<BatchHandOff[]> {
  const out: BatchHandOff[] = [];
  for (const changes of files)
    out.push(
      await handOff(tx, deps, { entityId: batchId, actorAccountId: actorId, action: "update", changes }),
    );
  return out;
}

/** What a re-read needs to tell whether the new engine would be told something else. */
export interface EngineReread {
  readonly ports: Pick<ParsePorts, "newEngine" | "account" | "open" | "seal">;
  readonly householdId: string;
  /** The batch's decisions before this request. */
  readonly before: readonly Decided[];
}

/** ENG-05@engine FR 7: whether the server picked the account the file was read for. */
async function pickedBefore(
  tx: ParseBatchesTx,
  { ports, householdId }: EngineReread,
  batchId: string,
  fileId: string,
): Promise<boolean> {
  const parse = (await tx.parses(batchId, fileId)).find((p) => p.batchFileId === fileId);
  if (!parse?.rowsSealed || !ports.open) return false;
  const purpose = parsePurpose(fileId, parse.parseId);
  const plain = await ports.open(householdId, purpose, parse.rowsSealed);
  return (JSON.parse(new TextDecoder().decode(plain)) as SealedParse).picked === true;
}

/** What the engine is told of the file's account under these decisions. */
async function toldOf(
  { ports, householdId }: EngineReread,
  fileId: string,
  accountId: string | null,
  decisions: readonly Decided[],
): Promise<AccountTold> {
  const account = accountId === null ? null : await ports.account(householdId, accountId);
  return {
    currency: chosenCurrencyOf(fileId, account, decisions),
    holds: holdsOf(fileId, accountId, !!account && READ_BY_KIND.has(account.kind), decisions),
  };
}

/**
 * ENG-05@engine FR 10: the files the new engine read whose account (their own decision in this request), what it
 * holds or chosen currency is now another, by file: the account to read for, and what the engine was and is now told of it.
 */
async function engineRereads(
  tx: ParseBatchesTx,
  engine: EngineReread,
  batchId: string,
  inputs: readonly DecisionInput[],
  reviews: readonly FileReview[],
) {
  const after = await tx.decisions(batchId);
  const out = new Map<
    string,
    { readonly accountId: string | null; readonly was: AccountTold; readonly now: AccountTold }
  >();
  for (const review of reviews.filter((r) => r.checks.engine)) {
    const fileId = review.batchFileId;
    const own = inputs.findLast(
      (d) => d.kind === "file-account" && d.account === OWN_ACCOUNT && d.fileId === fileId,
    );
    const from = review.accountId?.toLowerCase() ?? null;
    const accountId =
      own?.kind !== "file-account"
        ? from
        : own.action === "existing"
          ? (own.accountId?.toLowerCase() ?? null)
          : null;
    const was = await toldOf(engine, fileId, from, engine.before);
    const now = await toldOf(engine, fileId, accountId, after);
    if (was.currency !== now.currency || was.holds !== now.holds || accountId !== from)
      out.set(fileId, { accountId, was, now });
  }
  return out;
}

/**
 * The kept answers as a re-read finds them (FR 10): another currency or kind reopens what depends on it, told in `reopened`.
 * Returns the amount columns read so far, where a kept answer depends on them.
 */
async function beforeReread(
  tx: ParseBatchesTx,
  { ports, householdId }: EngineReread,
  batchId: string,
  fileId: string,
  was: AccountTold,
  now: AccountTold,
  reopened: AuditChange[][],
  at: Date,
): Promise<TableColumn[] | undefined> {
  let answers = await storedAnswers(tx, ports, householdId, fileId);
  const left = reopenedByAccount(answers, was, now);
  if (left.dropped.length > 0) {
    reopened.push([...auditedAnswers(answers, left.answers, left.dropped)]);
    answers = left.answers;
    const sealed = await ports.seal(householdId, engineAnswersPurpose(fileId), answersPlain(answers));
    await tx.saveEngineAnswers(batchId, fileId, sealed, at);
  }
  if (!dependsOnAmountColumn(answers) || !ports.open) return undefined;
  const parse = (await tx.parses(batchId, fileId)).find((p) => p.batchFileId === fileId);
  if (!parse?.rowsSealed) return undefined;
  const plain = await ports.open(householdId, parsePurpose(fileId, parse.parseId), parse.rowsSealed);
  const { engine } = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  return engine && amountColumns(engine.tables);
}

/** A recipe as the parse step uses it (import-recipes' `RecipeForParse`, read through the adapter). */
export interface ParseRecipe {
  readonly id: string;
  readonly version: number;
  readonly fingerprint: string | null;
  readonly options: ReadOptions;
  /** IMP-06@PoC FR 4: the recipe's rules over the engine's decisions (import-recipes' `rulesOf`), applied in the worker. */
  readonly rules?: ParseRules;
  readonly currencySymbols?: Readonly<Record<string, string>>;
  /** The recipe's account binding still sealed (IMP-06 FR 1); null without one the worker checks. */
  readonly binding: SealedBinding;
}

export interface ParseAccount {
  readonly currencies: readonly string[];
  readonly kind: string;
}

/** The other modules as the parse job uses them (adapters/queue wires file-storage, import-recipes, accounts, household). */
export interface ParsePorts extends NewEnginePorts, StatementReads {
  /** The original's bytes; null — it is gone. */
  original(householdId: string, fileId: string): Promise<Uint8Array | null>;
  recipe(householdId: string, recipeId: string): Promise<ParseRecipe | null>;
  /** IMP-07 FR 6: the template for the file's format — the file's account's first, then the space's. */
  recipeForFormat(
    householdId: string,
    fingerprint: string,
    accountId: string | null,
  ): Promise<ParseRecipe | null>;
  /** IMP-07@engine FR 1: the templates that order the variants of a new-engine reading; absent — none do. */
  orderingTemplates?(
    householdId: string,
    signature: FormatSignature,
    accountId: string | null,
  ): Promise<readonly OrderingTemplate[]>;
  /** IMP-07 FR 7: the template of a similar format (not applied); absent — none is looked for. */
  similarFormat?(
    householdId: string,
    signature: FormatSignature,
    accountId: string | null,
  ): Promise<{ readonly recipeId: string; readonly similarity: number } | null>;
  /** IMP-07 FR 12: the template was used by this parse (counted once per parse). */
  recordUse(householdId: string, recipeId: string, parseId: string, at: Date): Promise<void>;
  /**
   * IMP-02@import FR 9, FR 10: is the space's flag `import.legacy-currencies` on? Absent — off (the PoC reading).
   */
  legacyCurrencies?(householdId: string): Promise<boolean>;
  /** An active account of the space, or null. */
  account(householdId: string, accountId: string): Promise<ParseAccount | null>;
  /**
   * IMP-08 FR 2 (row 230): the directory of banks the statement's own bank is looked up in (accounts' NBU directory);
   * absent — no bank is detected.
   */
  institutions?(): readonly Institution[];
  /**
   * IMP-08 FR 2 (row 230b): the space's active accounts with their institution and last 4 characters (accounts'
   * `AccountCandidates`), the file's account is matched among; absent — no account is picked for a file.
   */
  candidates?(householdId: string): Promise<readonly AccountCandidate[]>;
  /**
   * IMP-04@main-flows FR 3: the space account each account of a table imported before went to (`previous-accounts.ts`
   * over transactions' `SheetFingerprintAccounts`, built in the adapter); absent — not looked up.
   */
  previousAccounts?(
    householdId: string,
    input: {
      readonly events: readonly StatementEvent[];
      readonly checks: StatementChecks;
      readonly candidates: readonly { readonly accountId: string; readonly currency: string | null }[];
    },
  ): Promise<readonly PreviousAccount[]>;
  /**
   * IMP-08@main-flows FR 7: what the space's active accounts say about the file's account (`account-evidence.ts`, built
   * in the adapter); absent — not looked up.
   */
  accountEvidence?(
    householdId: string,
    input: {
      readonly events: readonly StatementEvent[];
      readonly checks: StatementChecks;
      readonly accountIds: readonly string[];
      readonly statementEnds: StatementEndsLookup;
    },
  ): Promise<readonly FoundEvidence[]>;
  seal(householdId: string, purpose: string, plaintext: Uint8Array): Promise<Uint8Array>;
  /** Opens what `seal` sealed; absent — no answers of the new engine are kept. */
  open?(householdId: string, purpose: string, sealed: Uint8Array): Promise<Uint8Array>;
  /** BUD-21 FR 3, FR 4: a history file's read in the isolated worker; absent — history jobs are not taken. */
  parseHistory?(householdId: string, bytes: Uint8Array, options: HistoryReadOptions): Promise<HistoryParse>;
}

/** What is sealed per file: the reading, the analysis and the rows (never the checks: they are in `file_checks`). */
export interface SealedParse {
  readonly v: 1;
  readonly reading: StatementParse["reading"];
  readonly analysis: StatementParse["analysis"];
  readonly events: StatementParse["events"];
  /**
   * How the file was read into rows: the recipe's file rules and the encoding and delimiter chosen (ENG-07@engine AC7:
   * a row is read again only so). Absent — a parse sealed before they were kept.
   */
  readonly readOptions?: ReadOptions;
  /** The rows are those of a corrected error file's statement; a re-parse reads the file as uploaded (no such mark). */
  readonly corrected?: true;
  /** ENG-08@engine FR 16: the new engine's reading the events were made from; absent — the old engine read the file. */
  readonly engine?: EngineReading;
  /** ENG-09@engine FR 3, FR 5: what account memory offers for the open fields; absent — nothing. */
  readonly remembered?: readonly RememberedTable[];
  /** ENG-05@engine FR 7: the server picked the file's account itself; absent — the person named it, or there is none. */
  readonly picked?: true;
}

/** The encoding and delimiter a reading chose, as read options. */
export const chosenBy = (reading: StatementParse["reading"] | undefined): ReadOptions => ({
  ...(reading?.encoding ? { encoding: reading.encoding.chosen.encoding } : {}),
  ...(reading?.delimiter ? { delimiter: reading.delimiter.chosen.delimiter } : {}),
});

/**
 * The sealed rows are bound to their space (the key and the associated data), to their file and to this parse: the
 * rows of another file of the space, or of an older parse of this file, do not open in this row's place. The file is
 * tied to its batch by the table's foreign key. Two UUIDs without hyphens: the 64 characters a purpose's id may have.
 */
export const parsePurpose = (batchFileId: string, parseId: string): string =>
  `parse:${batchFileId.replaceAll("-", "")}${parseId.replaceAll("-", "")}`;

/** FR 10: a parsed file goes to «потребує перегляду» when anything in it waits for the person (IMP-05 FR 2–9). */
function needsReview(checks: StatementChecks, accountId: string | null): boolean {
  return (
    accountId === null ||
    (checks.engine !== undefined &&
      (checks.engine.open.length > 0 || checks.engine.review !== null || checks.engine.systemAnswered > 0)) ||
    checks.account.status === "mismatch" ||
    checks.flags.length > 0 ||
    checks.clarifications.length > 0 ||
    checks.signs.unconfirmed.length > 0
  );
}

/**
 * `file_parses.rows_sealed` holds at most 256 MiB with the seal's 29 bytes (version, IV, tag): the rows of a file of
 * 100 000 rows and 100 MiB (IMP-19@main-flows FR 2; measured, `tools/synthetic` large statement: ≤ 131 MiB).
 */
export const SEALED_ROWS_MAX_BYTES = 256 * 1024 * 1024 - 29;

/** IMP-15@main-flows FR 7 (#1622): the parsed rows do not fit the stored ceiling — a refusal by size, not «Файл пошкоджено». */
export const ROWS_TOO_LARGE = "ROWS_TOO_LARGE";

/** The parse as the bytes to seal; null — over `max` (the stored ceiling): the file is too large for one import. */
export function sealedRowsOf(sealed: SealedParse, max = SEALED_ROWS_MAX_BYTES): Uint8Array | null {
  const plain = new TextEncoder().encode(JSON.stringify(sealed));
  return plain.length > max ? null : plain;
}
/** `history_files.parse_sealed` stays at 32 MiB with the seal's 29 bytes (a history file is read to at most 25 MiB). */
export const SEALED_HISTORY_MAX_BYTES = 32 * 1024 * 1024 - 29;

const DELIMITED: ReadonlySet<string> = new Set(["csv", "tsv"]);
/** IMP-01 FR 4: the statement parse also reads an XLSX book as a table (the history file reads an XLSX book the same way). */
const STATEMENT_FORMATS: ReadonlySet<string> = new Set([...DELIMITED, "xlsx"]);

/** IMP-01 FR 4: the formats the statement parse reads (an accepted XLS is refused with its own reason). */
export const readsAsStatement = (format: string | null | undefined): boolean =>
  !!format && STATEMENT_FORMATS.has(format);

/** What the parse worker is told of the file's account and the day (IMP-06 FR 9, FR 10; BUD-21 FR 2). */
export function statementOptionsFor(
  deps: Pick<BatchesDeps, "now">,
  ports: Pick<ParsePorts, "institutions">,
  account: ParseAccount | null,
  asStatement: boolean,
  legacyCurrencies = false,
): StatementOptions {
  const institutions = ports.institutions?.() ?? [];
  return {
    ...(account
      ? {
          account: {
            currencies: account.currencies,
            multiCurrency: account.currencies.length > 1,
            kind: account.kind,
          },
        }
      : {}),
    ...(institutions.length > 0 ? { institutions } : {}),
    // IMP-06@PoC FR 9, FR 10: the engine reads no clock; the server's today is passed in.
    today: deps.now().toISOString().slice(0, 10),
    // BUD-21 FR 2, IMP-08 FR 17: «Імпортувати як виписку» — the user's own analysis is not read.
    ...(asStatement ? { userColumns: "ignore" as const } : {}),
    // IMP-02@import FR 9, FR 10: local names of currencies and withdrawn codes, only where the space's flag is on.
    ...(legacyCurrencies ? { legacyCurrencies: true } : {}),
  };
}

/**
 * The job of one file (ARC-04 FR 3: it can run again — a parse not pending, or of an older request, or a batch no longer
 * «в обробці» is left as it is). A refusal marks the file failed with its code; any other failure throws, so the job is
 * retried. Returns the audit hand-offs it enqueued.
 */
export async function runParse(
  deps: BatchesDeps,
  tx: ParseBatchesTx,
  given: ParsePorts,
  householdId: string,
  job: ParseJob,
): Promise<readonly BatchHandOff[]> {
  // One budget of worker time for all this job reads of the file.
  const ports = budgeted(given);
  const parse = await tx.lockParse(job.batchFileId);
  if (!parse || parse.parseId !== job.parseId || parse.state !== "pending") return [];
  const batch = await tx.findBatch(job.batchId);
  if (!batch || batch.state !== "processing") return [];
  const file = (await tx.files(job.batchId)).find((f) => f.id === job.batchFileId);
  const handOffs: BatchHandOff[] = [];
  const done = async (state: ParseState, extra: Partial<FileParse>): Promise<readonly BatchHandOff[]> => {
    await tx.upsertParse({ ...parse, ...extra, state, parsedAt: deps.now() });
    handOffs.push(...(await finishBatch(deps, tx, job.batchId, parse.requestedBy)));
    return handOffs;
  };
  const refuse = async (code: string) => {
    // IMP-01@main-flows FR 11: a file read again and refused keeps no checks or decisions of the earlier read — the
    // apply takes a batch's checks, and this file has no rows now. The files joined with it are judged without it.
    // The batch first: a joined file's own job may be changing the same decisions (as `finishBatch`: parse, then batch).
    await tx.lockBatch(job.batchId);
    const byEngine = (await tx.reviews(job.batchId)).some(
      (r) => r.batchFileId === job.batchFileId && r.checks.engine,
    );
    const before = byEngine ? await tx.decisions(job.batchId) : [];
    await releaseJoined(tx, job.batchId, job.batchFileId);
    await tx.dropFileReview(job.batchId, job.batchFileId);
    // Every data change writes an audit entry: the person's decisions this reading had are gone with it.
    const lost = byEngine ? removedByKind(before, await tx.decisions(job.batchId)) : [];
    if (lost.length > 0)
      handOffs.push(
        await handOff(tx, deps, {
          entityId: job.batchId,
          actorAccountId: parse.requestedBy,
          action: "update",
          changes: lostChanges(lost),
        }),
      );
    // ENG-05@engine FR 7: the mark is sealed with the rows, so an account the server picked goes with them: the next
    // reading picks it anew, never takes it for one the person named.
    const unbound = job.picked ? { accountId: null } : {};
    return done("failed", { refusalCode: code, rowsSealed: null, rowCount: null, ...unbound });
  };
  if (!file?.fileId) return refuse("FILE_MISSING");
  // IMP-01 FR 4: an XLSX book is read as a table; the XLS reader is a later part, so an accepted XLS is refused with its
  // own reason, never guessed.
  if (!readsAsStatement(file.format)) return refuse("FORMAT_NOT_PARSED");
  const original = await ports.original(householdId, file.fileId);
  if (!original) return refuse("FILE_MISSING");
  // IMP-14@import FR 4: a corrected error file is read by its built-in profile; the stored original stays as it was.
  const corrected = readCorrectedErrorFile(original);
  const bytes = corrected ? corrected.statement : original;

  const chosen = parse.accountId ? await ports.account(householdId, parse.accountId) : null;
  const institutions = ports.institutions?.() ?? [];
  const legacy = (await ports.legacyCurrencies?.(householdId)) ?? false;
  let asStatement = parse.asStatement ?? false;
  const statementFor = (account: ParseAccount | null): StatementOptions =>
    statementOptionsFor(deps, ports, account, asStatement, legacy);
  let account = chosen;
  let accountId = chosen ? parse.accountId : null;
  let read: Read;
  let match: AccountPick | null = null;
  let reissued: readonly string[] = [];
  let spaceCandidates: readonly AccountCandidate[] | null = null;
  // ENG-09@engine FR 10: with the new engine a template is never applied by itself, it only orders the card's variants.
  const pinned = job.oldReading
    ? { ...ports, newEngine: () => Promise.resolve(false) }
    : await pinEngine(ports, householdId);
  const engineReads = !corrected && !!ports.readEngine && (await pinned.newEngine(householdId));
  const readOwn = (statement: StatementOptions) =>
    readFile(ports, householdId, parse, bytes, statement, accountId, !engineReads);
  try {
    read = await readOwn(statementFor(chosen));
    // IMP-08 FR 2 (row 230b): the file's account among the space's accounts (`accountFor`). A file the person chose no
    // account for gets the one that fits, and is parsed again for it (its currencies and kind change the checks).
    if (ports.candidates) {
      const candidates = await ports.candidates(householdId);
      spaceCandidates = candidates;
      match = accountFor(checkedDetected(read.parsed.checks, institutions), candidates);
      // IMP-08@main-flows FR 7 (G3 part 3): the accounts a new card number may be the re-issue of.
      reissued = reissuedFor(checkedDetected(read.parsed.checks, institutions), candidates);
      if (!chosen && match?.kind === "picked" && !(await toldNoAccount(tx, pinned, householdId, job))) {
        const found = await ports.account(householdId, match.accountId);
        if (found) {
          account = found;
          accountId = match.accountId;
          read = await readOwn(statementFor(found));
        } else match = { kind: "none" };
      }
    }
    // IMP-08 FR 4: before the person answers, the choice is the default and the parse uses it — a bank statement with a
    // column of categories is read as a statement (the bank's categories); the answer, once given, is stored and wins.
    if (job.initial === true && !asStatement && read.parsed.checks.card?.categoryQuestion === true) {
      asStatement = true;
      read = await readOwn(statementFor(account));
    }
  } catch (error) {
    if (error instanceof ParseRefused) return refuse(error.code);
    throw error;
  }
  const { recipe, recipeFormat } = read;
  const picked = accountId !== null && (!chosen || job.picked === true);
  let anew: EngineAnswer | null = null;
  if (!corrected) {
    try {
      const engineFile = {
        householdId,
        batchId: job.batchId,
        fileId: job.batchFileId,
        bytes,
        uploadedAt: file.createdAt,
        accountId,
        account,
        picked,
        debt: account !== null && READ_BY_KIND.has(account.kind),
        old: read.parsed,
      };
      // The answers kept with the file, so that a queued parse of it keeps them (FR 6).
      const stored = () => storedAnswers(tx, ports, householdId, job.batchFileId);
      anew = await readAnew(tx, pinned, engineFile, stored);
      // ENG-05@engine FR 10: another amount column than before reopens the answers on it; read once more without them.
      if (job.columns && anew && !("refusal" in anew)) {
        const before = await stored();
        const left = reopenedByColumns(before, job.columns, anew.made.engine.tables);
        if (left.dropped.length > 0) {
          const reopened = [...auditedAnswers(before, left.answers, left.dropped)];
          const purpose = engineAnswersPurpose(job.batchFileId);
          const answersSealed = await ports.seal(householdId, purpose, answersPlain(left.answers));
          await tx.saveEngineAnswers(job.batchId, job.batchFileId, answersSealed, deps.now());
          // Audited with the write: the second reading may refuse the file, and the answers stay reopened.
          handOffs.push(...(await reopenedHandOffs(tx, deps, job.batchId, parse.requestedBy, [reopened])));
          anew = await readAnew(tx, pinned, engineFile, stored);
        }
      }
    } catch (error) {
      if (error instanceof ParseRefused) return refuse(error.code);
      throw error;
    }
    if (anew && "refusal" in anew) return refuse(anew.refusal);
  }
  // Null only where the new engine was not asked: the flag is off, or the file is a corrected one.
  const made = anew?.made ?? null;
  const reading = made?.parsed ?? read.parsed;
  if (reading.events.events.length === 0 && !reading.checks.engine?.skipped) return refuse("NO_TRANSACTIONS");
  // IMP-14@import FR 4, FR 5: the batch this file corrects — one of this space only (the lookup is the space's) — and
  // its account, offered when the original's files were all for the one; the balance of a correction is not reconciled.
  const corrects =
    corrected?.batchId && corrected.batchId !== job.batchId ? await tx.findBatch(corrected.batchId) : null;
  const suggested = corrects ? await originalAccount(tx, ports, householdId, corrects.id) : null;
  const parsed = corrects ? { ...reading, checks: withoutBalanceChecks(reading.checks) } : reading;

  const sealed: SealedParse = {
    v: 1,
    reading: parsed.reading,
    analysis: parsed.analysis,
    events: parsed.events,
    readOptions: { ...recipe?.options, ...chosenBy(parsed.reading) },
    ...(corrected ? { corrected: true as const } : {}),
    ...(made ? { engine: made.engine } : {}),
    ...(anew && !("refusal" in anew) && anew.remembered ? { remembered: anew.remembered } : {}),
    ...(picked ? { picked: true as const } : {}),
  };
  // The worker bounds the answer in characters; as UTF-8 it can be three times that. Over the stored ceiling the file
  // is refused for good, never retried (a job that fails on every attempt would keep the batch «в обробці»).
  const plain = sealedRowsOf(sealed);
  if (plain === null) return refuse(ROWS_TOO_LARGE);
  const rowsSealed = await ports.seal(householdId, parsePurpose(parse.batchFileId, parse.parseId), plain);
  await tx.upsertParse({
    ...parse,
    usedRecipeId: recipe?.id ?? null,
    usedRecipeVersion: recipe?.version ?? null,
    ...(made ? { engineVersion: made.engine.engineVersion } : {}),
    profileSetVersion: PARSE_PROFILE_SET_VERSION,
    recipeFormat,
    similar: read.similar ?? null,
    fileFormat: keptSignature(read.signature),
    correctsBatchId: corrects?.id ?? null,
    accountId,
    asStatement,
    state: "parsed",
    rowsSealed,
    rowCount: parsed.events.events.length,
    parsedAt: deps.now(),
  });
  // IMP-07 FR 12: the template's usage, in import-recipes' own transaction; a retried job counts once.
  if (recipe) await ports.recordUse(householdId, recipe.id, parse.parseId, deps.now());
  // IMP-08@main-flows FR 21: a file read before may be one row with others; its new reading must still prove that.
  await tx.lockBatch(job.batchId);
  const reviews = await tx.reviews(job.batchId);
  const joined = reviews.some((r) => r.batchFileId === job.batchFileId)
    ? await tx.decisions(job.batchId)
    : [];
  const recorded = await recordChecks(deps, tx, {
    actorId: parse.requestedBy,
    batchId: job.batchId,
    batchFileId: job.batchFileId,
    account: {
      id: accountId,
      currency: account && account.currencies.length === 1 ? account.currencies[0]! : null,
    },
    suggestedAccountId: suggested,
    engineEvents: made ? parsed.events.events : [],
    checks: await withAccountEvidence(
      ports,
      householdId,
      await withPreviousAccounts(
        ports,
        householdId,
        withAccountBalances(withMatch(parsed.checks, institutions, match, reissued), parsed.events.events),
        parsed.events.events,
        spaceCandidates,
      ),
      parsed.events.events,
      spaceCandidates,
      (ids) => tx.statementEnds(ids, job.batchId),
    ),
  });
  await splitDisproved(tx, job.batchId, reviews, recorded.result, joined);
  handOffs.push(...recorded.handOffs);
  handOffs.push(...(await finishBatch(deps, tx, job.batchId, parse.requestedBy)));
  return handOffs;
}

/** ENG-05@engine FR 10: the person's own decision for the file names no existing account: none is picked for it. */
async function toldNoAccount(
  tx: ParseBatchesTx,
  ports: Pick<ParsePorts, "newEngine">,
  householdId: string,
  job: ParseJob,
): Promise<boolean> {
  if (!(await ports.newEngine?.(householdId))) return false;
  const slot = `file-account:${job.batchFileId}:${OWN_ACCOUNT}`;
  const own = (await tx.decisions(job.batchId)).find((d) => d.slot === slot)?.decision;
  return own?.kind === "file-account" && own.action !== "existing";
}

/**
 * IMP-04@main-flows FR 3: the checks with the space account each account of a table imported before went to
 * (`previousAccounts`) — or, for a table without an account column, the one its rows went to (key `own`); unchanged for
 * a statement or without the port.
 */
export async function withPreviousAccounts(
  ports: Pick<ParsePorts, "previousAccounts" | "account">,
  householdId: string,
  checks: FileChecks,
  events: readonly StatementEvent[],
  candidates: readonly AccountCandidate[] | null,
): Promise<FileChecks> {
  if (!ports.previousAccounts || !candidates || candidates.length === 0) return checks;
  if (checks.card?.kind !== "table") return checks;
  const withCurrency = await Promise.all(
    candidates.map(async (c) => {
      const account = await ports.account(householdId, c.accountId);
      return {
        accountId: c.accountId,
        currency: account?.currencies.length === 1 ? account.currencies[0]! : null,
      };
    }),
  );
  const found = await ports.previousAccounts(householdId, { events, checks, candidates: withCurrency });
  return found.length > 0 ? { ...checks, previousAccounts: found } : checks;
}

/** IMP-08@main-flows FR 7: the checks with what the space's active accounts say about the file's account. */
export async function withAccountEvidence(
  ports: Pick<ParsePorts, "accountEvidence">,
  householdId: string,
  checks: FileChecks,
  events: readonly StatementEvent[],
  candidates: readonly AccountCandidate[] | null,
  statementEnds: StatementEndsLookup,
): Promise<FileChecks> {
  if (!ports.accountEvidence || !candidates || candidates.length === 0) return checks;
  const found = await ports.accountEvidence(householdId, {
    events,
    checks,
    accountIds: candidates.map((c) => c.accountId),
    statementEnds,
  });
  return found.length > 0 ? { ...checks, accountEvidence: found } : checks;
}

const BALANCE_CHECKS: ReadonlySet<string> = new Set([
  "opening-balance",
  "closing-balance",
  "balance-equation",
  "balance-chain",
]);

/**
 * IMP-14@import FR 5: the checks of a corrected error file without the balance's — a file of some rows of a statement
 * has no opening or closing balance, and its rows' balances are the original's, so no reconciliation is run: each such
 * check is «not-checked», the mismatch flag of one goes, and the batch is marked «залишок не перевірявся». Other checks (totals, operations) stay as they were.
 */
export function withoutBalanceChecks(checks: StatementChecks): StatementChecks {
  return {
    ...checks,
    controls: checks.controls.map((c) =>
      BALANCE_CHECKS.has(c.kind)
        ? { ...c, status: "not-checked" as const, declared: null, computed: null, difference: null }
        : c,
    ),
    flags: [
      ...checks.flags.filter(
        (f) => !(f.code === "checksum-mismatch" && f.check && BALANCE_CHECKS.has(f.check)),
      ),
      ...(checks.flags.some((f) => f.code === "balance-not-checked")
        ? []
        : [{ code: "balance-not-checked" as const, severity: FLAG_SEVERITY["balance-not-checked"] }]),
    ],
  };
}

/** The account every parsed file of the corrected batch was for, when it is the one account and still active here. */
export async function originalAccount(
  tx: ParseBatchesTx,
  ports: Pick<ParsePorts, "account">,
  householdId: string,
  batchId: string,
): Promise<string | null> {
  const ids = new Set((await tx.parses(batchId)).map((p) => p.accountId));
  const only = ids.size === 1 ? [...ids][0]! : null;
  return only !== null && (await ports.account(householdId, only)) ? only : null;
}

/** The bounds of the parse view's `format.signature` (routes.ts) and of the column's 128 KiB check (0020), with margin. */
const SIGNATURE_CELL_MAX = 200;
const SIGNATURE_ITEMS_MAX = 512;
const SIGNATURE_BYTES_MAX = 120_000;

/**
 * IMP-09 FR 8: the signature kept for the parse view, or null when it does not fit the contract — a header cell over 200
 * characters would make the parse view a 500 and an oversized one would fail the column's check, so the parse never ends.
 * Without a signature the template is saved without a fingerprint and is applied only by hand (IMP-07 FR 4).
 */
export function keptSignature(signature: FormatSignature | null | undefined): FormatSignature | null {
  if (!signature) return null;
  const { columns, header, labels } = signature;
  if (
    columns > SIGNATURE_ITEMS_MAX ||
    header.length > SIGNATURE_ITEMS_MAX ||
    labels.length > SIGNATURE_ITEMS_MAX
  )
    return null;
  if ([...header, ...labels].some((cell) => cell.length > SIGNATURE_CELL_MAX)) return null;
  if (new TextEncoder().encode(JSON.stringify(signature)).length > SIGNATURE_BYTES_MAX) return null;
  return signature;
}

/** One read of the file: with the chosen recipe, or the space's recipe for the file's format (IMP-06 FR 7). */
interface Read {
  readonly parsed: StatementParse;
  readonly recipe: ParseRecipe | null;
  readonly recipeFormat: FileParse["recipeFormat"];
  readonly similar?: FileParse["similar"];
  /** IMP-09 FR 8: the file's format (`FileParse.fileFormat`); null — the read found no header. */
  readonly signature?: FormatSignature | null;
}

async function readFile(
  ports: ParsePorts,
  householdId: string,
  parse: FileParse,
  bytes: Uint8Array,
  statement: StatementOptions,
  /** The file's account (chosen or picked), whose templates come first (IMP-07 FR 6); null — none. */
  accountId: string | null,
  /** Whether a template of the file's format is applied by itself; one the parse names is applied always. */
  automatic: boolean,
): Promise<Read> {
  const recipe = parse.recipeId ? await ports.recipe(householdId, parse.recipeId) : null;
  if (recipe) {
    const parsed = await withRecipe(ports, householdId, bytes, statement, recipe);
    const fp = parsed.reading.format?.fingerprint ?? null;
    return {
      parsed,
      recipe,
      // IMP-09 FR 8: the file's own format — its read without a recipe, the one the next file's parse matches templates
      // by — never the chosen recipe's read: that recipe's header row may be a row of data in this file, and the
      // signature is kept in the clear, unlike the sealed rows.
      signature: await formatWithoutRecipe(ports, householdId, bytes, statement),
      recipeFormat:
        recipe.fingerprint === null || fp === null
          ? "unknown"
          : fp === recipe.fingerprint
            ? "match"
            : "changed",
    };
  }
  // IMP-06 FR 7, IMP-07 FR 6: the space's template made for this format, matched by the file's fingerprint — the file's
  // account's first, then the space's; never a stale one.
  const parsed = await ports.parse(householdId, bytes, {}, statement, null);
  const fp = parsed.reading.format?.fingerprint;
  const found = fp ? await ports.recipeForFormat(householdId, fp, accountId) : null;
  if (!found) {
    // IMP-07 FR 7: a similar template is only reported — the format changed, so it is never applied silently.
    const signature = parsed.reading.format?.signature;
    const similar =
      signature && ports.similarFormat ? await ports.similarFormat(householdId, signature, accountId) : null;
    return { parsed, recipe: null, recipeFormat: null, similar, signature: signature ?? null };
  }
  if (!automatic)
    return { parsed, recipe: null, recipeFormat: null, signature: parsed.reading.format?.signature ?? null };
  return {
    parsed: await withRecipe(ports, householdId, bytes, statement, found),
    recipe: found,
    recipeFormat: "match",
    // The read without a recipe found the template: its signature is the one a template of this format is matched by.
    signature: parsed.reading.format?.signature ?? null,
  };
}

/**
 * IMP-09 FR 8: the signature of the file's read without a recipe (a header found only among rows without values); null
 * when that read finds no header or refuses the file.
 */
async function formatWithoutRecipe(
  ports: ParsePorts,
  householdId: string,
  bytes: Uint8Array,
  statement: StatementOptions,
): Promise<FormatSignature | null> {
  try {
    return (await ports.parse(householdId, bytes, {}, statement, null)).reading.format?.signature ?? null;
  } catch (error) {
    if (error instanceof ParseRefused) return null;
    throw error;
  }
}

/**
 * The worker's answer is not trusted (#711 security review, row 230b): the bank is kept only as `bankName` gives it,
 * and whether it is the directory's is decided here, against the directory the worker was given.
 */
export function checkedDetected(
  checks: StatementChecks,
  institutions: readonly Institution[],
): DetectedAccount {
  const d = checks.detected ?? {};
  const bank = d.bank !== undefined ? bankName(d.bank) : null;
  return {
    ...(bank !== null ? { bank, bankInDirectory: institutions.some((i) => i.name === bank) } : {}),
    ...(d.currency !== undefined ? { currency: d.currency } : {}),
    ...(d.mask !== undefined ? { mask: d.mask } : {}),
    ...(d.numbers !== undefined ? { numbers: d.numbers } : {}),
  };
}

/** The checks with the checked facts and how they fit the space's accounts (`accountFor`; none — no field). */
export function withMatch(
  checks: StatementChecks,
  institutions: readonly Institution[],
  match: AccountPick | null,
  /** IMP-08@main-flows FR 7: the accounts a new card number may be the re-issue of (`reissuedFor`); none — no field. */
  reissued: readonly string[] = [],
): StatementChecks {
  return {
    ...checks,
    detected: {
      ...checkedDetected(checks, institutions),
      ...(match ? { accountMatch: match.kind } : {}),
      ...(reissued.length > 0 ? { reissuedAccountIds: [...reissued] } : {}),
    },
  };
}

export function withRecipe(
  ports: ParsePorts,
  householdId: string,
  bytes: Uint8Array,
  statement: StatementOptions,
  recipe: ParseRecipe,
): Promise<StatementParse> {
  return ports.parse(
    householdId,
    bytes,
    recipe.options,
    {
      ...statement,
      ...(recipe.currencySymbols ? { currencySymbols: recipe.currencySymbols } : {}),
      ...(recipe.rules ? { rules: recipe.rules } : {}),
    },
    recipe.binding,
  );
}

/**
 * The batch's state from its files' parses and checks (FR 6, FR 10, IMP-19 FR 5); null — a file pending, or none parsed.
 * IMP-01@main-flows FR 11: an accepted file added and not parsed yet keeps the batch from «розібрано» and «не вдалося
 * розібрати» — it is «потребує перегляду», and not ready to apply (`checkedFiles`).
 */
export async function stateOfParses(tx: ParseBatchesTx, batchId: string): Promise<BatchState | null> {
  const parses = await tx.parses(batchId);
  const reviews = new Map((await tx.reviews(batchId)).map((r) => [r.batchFileId, r]));
  const read = parses.map((p) => {
    const review = reviews.get(p.batchFileId);
    return { state: p.state, needsReview: review ? needsReview(review.checks, review.accountId) : false };
  });
  const parsed = new Set(parses.map((p) => p.batchFileId));
  const unparsed =
    parses.length > 0 && (await tx.files(batchId)).some((f) => f.fileId !== null && !parsed.has(f.id));
  return batchStateAfterParse(unparsed ? [...read, { state: "parsed", needsReview: true }] : read);
}

/** The last file done moves the batch out of «в обробці» (FR 6, FR 10, IMP-19 FR 5). */
export async function finishBatch(
  deps: BatchesDeps,
  tx: ParseBatchesTx,
  batchId: string,
  actorId: string,
): Promise<readonly BatchHandOff[]> {
  const batch = await tx.lockBatch(batchId);
  if (!batch || batch.state !== "processing") return [];
  const parses = await tx.parses(batchId);
  const state = await stateOfParses(tx, batchId);
  if (state === null) return [];
  const moved = await tx.updateBatch(batchId, move(batch.state, state), deps.now());
  return [
    await handOff(tx, deps, {
      entityId: batchId,
      actorAccountId: actorId,
      action: "update",
      changes: [
        { field: "state", before: batch.state, after: moved.state },
        {
          field: "files.parsed",
          before: null,
          after: String(parses.filter((p) => p.state === "parsed").length),
        },
        {
          field: "files.failed",
          before: null,
          after: String(parses.filter((p) => p.state === "failed").length),
        },
      ],
    }),
  ];
}

/** The text of a refusal (FR 15): file-storage's texts for its codes, the parse step's own for the rest. */
export function parseRefusal(
  code: string,
  fileStorage: (code: string) => FileRejection | null,
): FileRejection {
  if (Object.hasOwn(PARSE_REFUSALS, code)) return { code, ...PARSE_REFUSALS[code as ParseRefusalCode] };
  return fileStorage(code) ?? fileStorage("CORRUPTED")!;
}

// ——— The read side (the UI's review of the parse) ———

export interface ParseView {
  readonly batch: Batch;
  readonly files: readonly {
    readonly fileId: string;
    readonly position: number;
    readonly parse: FileParse | null;
    readonly review: FileReview | null;
  }[];
}

/** The batch's files with their parse and checks (masked values only). */
export async function parseViewOf(tx: ParseBatchesTx, batchId: string): Promise<ParseView> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const parses = new Map((await tx.parses(batchId)).map((p) => [p.batchFileId, p]));
  const reviews = new Map((await tx.reviews(batchId)).map((r) => [r.batchFileId, r]));
  return {
    batch,
    files: (await tx.files(batchId))
      .filter((f) => f.fileId !== null)
      .map((f) => ({
        fileId: f.id,
        position: f.position,
        parse: parses.get(f.id) ?? null,
        review: reviews.get(f.id) ?? null,
      })),
  };
}

/** A page of one parsed file's rows, in the order of the file, after the row `after`. */
export async function rowsOf(
  tx: ParseBatchesTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
  page: { readonly limit: number; readonly after: number },
): Promise<{ readonly rows: readonly StatementEvent[]; readonly more: boolean; readonly state: BatchState }> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!parse) throw new BatchNotFoundError();
  if (parse.state !== "parsed" || !parse.rowsSealed) throw new BatchStateErrorFor(batch.state);
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  const { events } = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  const after = events.events.filter((e) => e.row > page.after);
  return { rows: after.slice(0, page.limit), more: after.length > page.limit, state: batch.state };
}
