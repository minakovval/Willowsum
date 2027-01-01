import type { ImportRecipesAccountMemory } from "../../../import-recipes/index.ts";
import type { Money } from "@willowsum/domain-kernel";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import type {
  AccountCandidates,
  AccountDirectory,
  FileAccountCreation,
  ImportedAccountRollback,
} from "../../../accounts/index.ts";
import type { FileCategoryCreation, ImportedCategoryRemoval } from "../../../categories/index.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { PARSE_ENGINE_VERSION } from "../../../file-parsers/index.ts";
import type { SpaceKeys } from "../../../household/index.ts";
import type { AccountIbanTails } from "../../domain/iban-tail.ts";
import type { ImportRecipesReader } from "../../../import-recipes/index.ts";
import type {
  ImportBatchTransactions,
  ImportOrigins,
  ImportCandidates,
  ImportedTransactions,
} from "../../../transactions/index.ts";
import {
  cleanFileName,
  FILE_LIMITS,
  FileNotFoundError,
  FileRejectedError,
  uploadBudget,
  type Download,
  type FileStorage,
  type StoredFile,
  type UploadBudget,
} from "../../../file-storage/index.ts";
import {
  applyHandOff,
  BATCH_ENTITY,
  RejectedFile,
  type BatchesAudit,
  type BatchesDeps,
  type BatchHandOff,
  type HistoryLabelChoice,
  type HistoryLabelsPort,
  type Originals,
  type StoredOriginal,
  type OriginalService,
  type ParsePorts,
} from "../../application/index.ts";

const BRAND = Symbol("willowsum-import-sessions-services");

/** The originals of batches in file-storage (kind «виписка», FR 7), and their signed links (≤ 15 min). */
export interface BatchOriginals extends Originals {
  link(householdId: string, fileId: string): Promise<{ readonly token: string; readonly expiresAt: Date }>;
  open(householdId: string, token: string): Promise<Download>;
}

export function fileOriginals(
  files: Pick<FileStorage, "store" | "receive" | "remove" | "link" | "open"> &
    Partial<Pick<FileStorage, "read" | "budget">>,
): BatchOriginals {
  const toRequest = (request: Parameters<Originals["store"]>[0]) => ({
    ...request,
    kind: request.kind ?? ("statement" as const),
    budget: request.budget as UploadBudget,
  });
  const kept = async (work: () => Promise<StoredFile>): Promise<StoredOriginal> => {
    try {
      const file = await work();
      return {
        id: file.id,
        format: file.format,
        sizeBytes: file.sizeBytes,
        fileName: file.fileName,
        sha256: file.sha256,
      };
    } catch (error) {
      if (error instanceof FileRejectedError) throw new RejectedFile(error.rejection);
      throw error;
    }
  };
  return {
    store: (request) => kept(() => files.store(toRequest(request))),
    async receive(request) {
      try {
        const received = await files.receive(toRequest(request));
        return {
          files: received.files.map((f) => ({ fileName: f.fileName, store: () => kept(() => f.store()) })),
          done: () => received.done(),
        };
      } catch (error) {
        if (error instanceof FileRejectedError) throw new RejectedFile(error.rejection);
        throw error;
      }
    },
    // One budget per upload request (file-storage): 100 MiB a file, the batch's room (≤ 600 MiB) for the request.
    // The process's shared upload memory (`files.budget`): a file over it is refused with `UploadMemoryBusyError`.
    budget: (declared, bytes) => {
      const limits = { ...FILE_LIMITS, requestBytes: bytes };
      return files.budget ? files.budget(declared, limits) : uploadBudget(declared, limits);
    },
    cleanName: cleanFileName,
    async remove(householdId, fileId, actorId) {
      try {
        await files.remove(householdId, fileId, actorId);
      } catch (error) {
        if (!(error instanceof FileNotFoundError)) throw error;
      }
    },
    link: (householdId, fileId) => files.link(householdId, fileId),
    open: (householdId, token) => files.open(householdId, token),
    // BUD-21 FR 2 (row 243): a statement's original read for the history batch it leaves for.
    ...(files.read
      ? {
          async read(householdId: string, fileId: string) {
            try {
              return await files.read!(householdId, fileId);
            } catch (error) {
              if (error instanceof FileNotFoundError) return null;
              throw error;
            }
          },
        }
      : {}),
  };
}

/** The batches' entries in the space's own log (FR 21, П-10): states, counts, formats, codes — no names or content. */
export function batchesAudit(audit: Pick<AuditLog, "record">): BatchesAudit {
  return {
    async record(householdId, handOff, key) {
      await audit.record(householdId, {
        // The daily cleanup (FR 20) is the system's entry.
        actor:
          handOff.actorAccountId === null ? { kind: "system" } : { kind: "user", id: handOff.actorAccountId },
        channel: handOff.actorAccountId === null ? "system" : "web",
        entity: { type: BATCH_ENTITY, id: handOff.entityId },
        action: handOff.action,
        changes: handOff.changes.map((c) => ({ ...c, sensitive: false })),
        key,
      });
    },
  };
}

/**
 * The parse step's routes: the space's recipes and accounts a request may name, and the space's key that opens the
 * stored parsed rows for the read route. Omitted: those routes answer 500.
 */
export interface AccountIbanTailsReader {
  tails(householdId: string, accountId: string): Promise<AccountIbanTails>;
}

/** Composes the two sources of an account's IBAN tails: the account's own number and the pin of its import setting. */
export function createAccountIbanTails(sources: {
  readonly candidates: {
    candidates(householdId: string): Promise<readonly { accountId: string; last4: string | null }[]>;
  };
  readonly recipes: Pick<ImportRecipesReader, "pinnedIbanTail">;
}): AccountIbanTailsReader {
  return {
    async tails(householdId, accountId) {
      const own = (await sources.candidates.candidates(householdId)).find(
        (a) => a.accountId.toLowerCase() === accountId.toLowerCase(),
      )?.last4;
      return { own: own ?? null, pinned: await sources.recipes.pinnedIbanTail(householdId, accountId) };
    },
  };
}

export interface ParseServices {
  readonly recipes: Pick<ImportRecipesReader, "forParse">;
  readonly accounts: Pick<AccountDirectory, "postingAccount">;
  readonly keys: Pick<SpaceKeys, "openBytes">;
  /**
   * IMP-08@main-flows FR 7: the space's active accounts a row of «Рахунки» may be offered (accounts'
   * `AccountCandidates`); omitted: none is offered.
   */
  readonly candidates?: AccountCandidates;
  /**
   * IMP-15@main-flows FR 4 (owner decision 2026-12-18, «5. в»): the last 4 characters of an account's IBAN and of the IBAN
   * pinned to its saved import setting. Omitted: the IBAN of a file with several accounts is not compared.
   */
  readonly ibanTails?: AccountIbanTailsReader;
  /** IMP-08 FR 4: the pages of the original for the wizard's pane; omitted: that route answers 500. */
  readonly original?: OriginalService;
  /**
   * IMP-07 FR 8–12: the re-parse's ports (`createImportParsePorts` — the original, the recipes, the account, the key
   * and the isolated parse worker, as the parse job's); omitted: the re-parse routes answer 500.
   */
  readonly reparse?: ParsePorts;
}

/**
 * «Застосувати» (IMP-01 FR 11): module transactions' write of the batch's rows; the parse services open the sealed
 * rows. Omitted: the route answers 500.
 */
export interface ApplyServices {
  readonly transactions: ImportedTransactions;
  /**
   * IMP-01@engine FR 3: the space's new engine — a row «в обробці» is written outside the account's balance. Omitted —
   * off (the engine's flag does not exist yet).
   */
  readonly pendingOutsideBalance?: (householdId: string) => Promise<boolean>;
  /** ENG-08@engine FR 16: the space's flag of the new engine; absent — off. */
  readonly newEngine?: (householdId: string) => Promise<boolean>;
  /** ENG-09@engine FR 1: account memory, told after the apply what was confirmed; absent — nothing is remembered. */
  readonly accountMemory?: Pick<ImportRecipesAccountMemory, "remember"> &
    Partial<Pick<ImportRecipesAccountMemory, "has">>;
  /**
   * IMP-08@main-flows FR 8 (G3): module accounts' `FileAccountCreation` — «Створити рахунок» makes the account when the
   * batch is applied. Omitted: a batch with such a decision answers 500 at the apply.
   */
  readonly accounts?: Pick<FileAccountCreation, "create" | "setOpeningBalance" | "balanceState">;
  /**
   * IMP-16@main-flows FR 3 (G4), issue #1653 item 2: what «Скасувати імпорт» does to the accounts, balances and categories
   * the import made or set (`rollback-cleanup.ts`), and module accounts' read of the balance the apply records before it
   * sets one. Omitted: the cancel rolls the transactions back only (a wiring without them; main.ts always passes them).
   */
  readonly cleanup?: {
    readonly accounts: Pick<
      ImportedAccountRollback,
      | "restoreOpeningBalance"
      | "removeImportedAccount"
      | "removeImportedWallet"
      | "openingBalanceOf"
      | "statementState"
      | "walletCurrencies"
      | "walletsKept"
    >;
    readonly categories: Pick<ImportedCategoryRemoval, "remove" | "plan">;
  };
  /**
   * IMP-08@main-flows FR 9, FR 10 (G3 part 3): module categories' `FileCategoryCreation` — «Створити категорію» makes the
   * category (and its new group) when the batch is applied; `groupUsable` checks the group at the decision.
   */
  readonly categories?: FileCategoryCreation;
  /**
   * BUD-14@PoC FR 19: module categorization's `ImportMerchants` (by shape) — a file without a counterparty column gets
   * each row's merchant from its description, by the rule of the history derivation. Omitted — none.
   */
  readonly merchants?: {
    merchantsOf(
      householdId: string,
      descriptions: readonly (string | null)[],
      counterparties?: readonly (string | null)[],
    ): Promise<(string | null)[]>;
  };
  /**
   * BUD-01@PoC FR 7, AC4 (#722 D): module transfer-matching's `CardPaymentTransfers` (by shape), run once the batch is
   * written — its payments to a credit card from an own account of the space become transfers at once. Omitted — none.
   */
  readonly cardPayments?: {
    markFor(
      householdId: string,
      actorAccountId: string,
      fresh: { readonly importBatchId: string; readonly ownSources?: readonly string[] },
    ): Promise<number>;
    /**
     * IMP-03 FR 16, AC12: `CardPaymentTransfers.pairAfterImport`, by shape — the pairing after the apply and «Шукати пари
     * знову» of the step «Результат»; it rejects on a failure, which the batch records.
     */
    pairAfterImport(
      householdId: string,
      actorAccountId: string,
      fresh: { readonly importBatchId: string; readonly ownSources?: readonly string[] },
    ): Promise<number>;
    /** IMP-03 FR 15, AC15: `CardPaymentTransfers.ownSourceKeys`, by shape. */
    ownSourceKeys(
      householdId: string,
      batchId: string,
      lines: readonly {
        readonly rawText: string;
        readonly accountId: string;
        readonly date: string;
        readonly amount: Money;
      }[],
    ): Promise<readonly string[]>;
  };
}

/**
 * IMP-04 before the apply (IMP-08 FR 6): module transactions' `ImportCandidates`, read as the apply's plan reads them.
 * Omitted: the duplicate preview answers 500.
 */
export interface PreviewServices {
  readonly candidates: ImportCandidates;
}

/** A side of a proposed transfer as «Готово» shows it (IMP-08@main-flows FR 13). */
export interface WaitingPairSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly date: string;
  readonly amount: Money;
}
export interface WaitingPair {
  readonly outflow: WaitingPairSide;
  readonly inflow: WaitingPairSide;
}

/**
 * The step «Результат» (IMP-08 FR 11, AC7): module transactions' `ImportBatchTransactions`, module categorization's
 * `TransactionCategories` and module transfer-matching's `ImportBatchProposals` (wired in main.ts). Omitted: the result
 * route answers 500.
 */
export interface ResultServices {
  readonly transactions: ImportBatchTransactions;
  readonly categories: {
    categoriesOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
    /** IMP-08@main-flows FR 14: module categorization's `TransactionCategorizing.queued`. */
    queued(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  };
  readonly proposals: {
    countFor(
      householdId: string,
      batchId: string,
    ): Promise<{ readonly count: number; readonly more: boolean }>;
    joinedFor?(householdId: string, batchId: string): Promise<number | undefined>;
    listFor(
      householdId: string,
      batchId: string,
    ): Promise<{ readonly items: readonly WaitingPair[]; readonly more: boolean }>;
  };
}

/**
 * ENG-07@engine FR 6: where an operation came from (module transactions' `ImportOrigins`); the rows' cells are read
 * through `ParseServices.original`. Omitted: the origin route answers 500.
 */
export interface OriginServices {
  readonly transactions: ImportOrigins;
}

/**
 * BUD-21@PoC FR 3–6 (row 233): the history file's routes — the space's key that seals and opens its read and the
 * answers, and the accounts a value of the account column may be matched with. Omitted: those routes answer 500.
 */
export interface HistoryServices {
  readonly keys: Pick<SpaceKeys, "openBytes" | "sealBytes">;
  readonly accounts: Pick<AccountDirectory, "postingAccount">;
  /**
   * BUD-21 b (row 234): module categories' matching of labels (`createHistoryLabels`); absent — the step shows no
   * matching and the confirmation creates no category.
   */
  readonly labels?: HistoryLabelsService;
  /**
   * BUD-21 c (row 235): module categorization's derivation of rules (`createHistoryDerivations`), started by the
   * confirmation; absent — the confirmation starts none.
   */
  readonly derivation?: HistoryDerivationService;
}

/** Module categorization's `createHistoryDerivations`, as the confirmation calls it. */
export interface HistoryDerivationService {
  start(
    householdId: string,
    actorAccountId: string,
    batchId: string,
  ): Promise<{
    readonly id: string;
    readonly status: "running" | "completed" | "failed";
    readonly background: boolean;
    readonly count: number;
    readonly processed: number;
  }>;
}

/** Module categories' `HistoryLabels`, as these routes call it (bound to a batch by `history-routes.ts`). */
export interface HistoryLabelsService {
  plan(
    householdId: string,
    counts: Parameters<HistoryLabelsPort["plan"]>[0],
    choices: readonly HistoryLabelChoice[],
  ): ReturnType<HistoryLabelsPort["plan"]>;
  confirm(
    caller: { readonly householdId: string; readonly actorId: string },
    batchId: string,
    counts: Parameters<HistoryLabelsPort["plan"]>[0],
    choices: readonly HistoryLabelChoice[],
  ): ReturnType<HistoryLabelsPort["confirm"]>;
}

/**
 * IMP-08@main-flows FR 8 (owner, 2026-12-12; lead, 2026-12-12): making an account within an import needs the member's
 * import permission, the permission `accounts.create` (owner, 2026-12-17: the import permission alone is not enough) and
 * the space's `accounts.manual` (the release flag and the plan feature, as the accounts routes check them). `require`
 * resolves when allowed and rejects with the route's problem (403 / 402) when not; the member is checked first. Omitted: a
 * «Створити рахунок» decision answers 500 — never allowed by default.
 */
export interface AccountCreationGate {
  require(householdId: string, member: { readonly role: string; readonly scoped: boolean }): Promise<void>;
}

/**
 * IMP-08@main-flows FR 9 (G3 part 3): making a category within an import needs the member's import permission and the
 * space's `categories.tree` (flag and plan feature, as the categories routes check them); same shape and answers as
 * {@link AccountCreationGate}. Omitted: a «Створити категорію» decision answers 500.
 */
export interface CategoryCreationGate {
  require(householdId: string): Promise<void>;
}

/** What the API process wires for the import-sessions routes (src/api.ts → `ctx.services`). */
export interface ImportSessionsServices {
  readonly [BRAND]: true;
  readonly deps: BatchesDeps & { readonly engineVersion: string };
  readonly originals: BatchOriginals;
  /** IMP-14@PoC FR 3: signed links (≤ 15 minutes) to the error file of a batch file; absent — the routes answer 500. */
  readonly errorLinks?: ErrorFileLinks;
  readonly audit: BatchesAudit;
  readonly parse?: ParseServices;
  readonly apply?: ApplyServices;
  readonly preview?: PreviewServices;
  readonly result?: ResultServices;
  readonly history?: HistoryServices;
  readonly origin?: OriginServices;
  readonly accountCreation?: AccountCreationGate;
  readonly categoryCreation?: CategoryCreationGate;
}

/** The links to the error file of a batch file: the token names the file of the batch (kind `ef`). */
export interface ErrorFileLinks {
  sign(householdId: string, batchFileId: string): { readonly token: string; readonly expiresAt: Date };
  /** The batch file a token opens for a caller of the space; null — any failure. */
  verify(householdId: string, token: string): string | null;
}

/** Short on purpose: the router takes a path parameter of at most 100 characters and a token is 93 + the kind. */
export const ERROR_LINK_KIND = "ef";

export function createImportSessionsServices(options: {
  readonly files: Pick<FileStorage, "store" | "receive" | "remove" | "link" | "open"> &
    Partial<Pick<FileStorage, "read" | "signSubject" | "verifySubject">>;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: { now(): number };
  readonly newId: () => string;
  readonly parse?: ParseServices;
  readonly apply?: ApplyServices;
  readonly preview?: PreviewServices;
  readonly result?: ResultServices;
  readonly history?: HistoryServices;
  readonly origin?: OriginServices;
  readonly accountCreation?: AccountCreationGate;
  readonly categoryCreation?: CategoryCreationGate;
}): ImportSessionsServices {
  return {
    [BRAND]: true,
    deps: {
      newId: options.newId,
      now: () => new Date(options.clock.now()),
      engineVersion: PARSE_ENGINE_VERSION,
    },
    originals: fileOriginals(options.files),
    ...(options.files.signSubject && options.files.verifySubject
      ? {
          errorLinks: ((files): ErrorFileLinks => ({
            sign: (householdId, batchFileId) => files.signSubject(householdId, ERROR_LINK_KIND, batchFileId),
            verify: (householdId, token) => files.verifySubject(householdId, ERROR_LINK_KIND, token),
          }))({ signSubject: options.files.signSubject, verifySubject: options.files.verifySubject }),
        }
      : {}),
    audit: batchesAudit(options.audit),
    ...(options.parse ? { parse: options.parse } : {}),
    ...(options.apply ? { apply: options.apply } : {}),
    ...(options.preview ? { preview: options.preview } : {}),
    ...(options.result ? { result: options.result } : {}),
    ...(options.history ? { history: options.history } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
    ...(options.accountCreation ? { accountCreation: options.accountCreation } : {}),
    ...(options.categoryCreation ? { categoryCreation: options.categoryCreation } : {}),
  };
}

/** The services of an import-sessions route; without them (never in the API process) the route answers 500. */
export function importSessionsServices(ctx: ProtectedContext): ImportSessionsServices {
  const services = ctx.services as Partial<ImportSessionsServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as ImportSessionsServices;
}

/**
 * ARC-04 FR 2: the audit entries of committed changes, right away. A failure is no failure of the request: the jobs are
 * in the queue, so the worker writes the entries (WARN `import_sessions.hand_off_deferred`, class only).
 */
export async function handOffNow(
  audit: BatchesAudit,
  householdId: string,
  handOffs: readonly BatchHandOff[],
): Promise<void> {
  try {
    for (const handOff of handOffs) await applyHandOff(audit, householdId, handOff);
  } catch (error) {
    logEvent("import_sessions.hand_off_deferred", "warn", {
      "ws.module": "import-sessions",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}
