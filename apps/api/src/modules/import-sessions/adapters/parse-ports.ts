import type { AccountCandidates, AccountDirectory, StartBalances } from "../../accounts/index.ts";
import {
  StatementParseError,
  type BothReadings,
  type EngineAnswers,
  type EngineInput,
  type EngineReading,
  type HistoryParser,
  type HistoryReadOptions,
  type Institution,
  type ParseBudget,
  type StatementOptions,
  type StatementParse,
  type StatementParser,
} from "../../file-parsers/index.ts";
import { FileNotFoundError, rejection, REJECTION_CODES, type FileStorage } from "../../file-storage/index.ts";
import type { SpaceKeys } from "../../household/index.ts";
import {
  ACCOUNT_VALUE_FIELD,
  readOptionsOf,
  rulesOf,
  type ImportRecipesAccountMemory,
  type ImportRecipesReader,
  type RecipeForParse,
} from "../../import-recipes/index.ts";
import { logEvent } from "../../../platform/telemetry/signals.ts";
import type {
  AccountOperations,
  ImportCandidates,
  SheetFingerprintAccounts,
} from "../../transactions/index.ts";
import { ParseRefused, type FileRejection, type ParsePorts, type ParseRecipe } from "../application/index.ts";
import type { DailyRates } from "../application/debited-by-rate.ts";
import { accountEvidence } from "../application/account-evidence.ts";
import { previousAccounts } from "../application/previous-accounts.ts";
import { MAX_FILE_ACCOUNTS } from "../domain/parse.ts";

/**
 * The parse step's ports over the other modules' public interfaces (ARC-01 FR 2): file-storage's originals, the
 * space's recipes (import-recipes), its accounts (accounts), the space's key (household) and the isolated parse worker
 * (file-parsers). The recipe's account value stays sealed: the opener of its field is taken lazily, once the parse
 * worker's turn has come, and is moved into the worker or wiped (#624).
 */
export interface ParseModules {
  readonly files: Pick<FileStorage, "read">;
  readonly recipes: ImportRecipesReader;
  readonly accounts: Pick<AccountDirectory, "postingAccount">;
  readonly keys: Pick<SpaceKeys, "fieldOpener" | "openBytes" | "sealBytes">;
  readonly parser: StatementParser;
  /** BUD-21 FR 3: the history file's read (the same isolated parser); absent — history files are not read. */
  readonly history?: HistoryParser;
  /** IMP-08 FR 2 (row 230): accounts' directory of banks (`bankDirectory`), for the statement's own bank. */
  readonly banks?: () => readonly Institution[];
  /** IMP-08 FR 2 (row 230b): the space's accounts the file's account is matched among (`createAccountCandidates`). */
  readonly candidates?: AccountCandidates;
  /**
   * IMP-04@main-flows FR 3: transactions' table-row fingerprints by account, so a re-imported table's accounts are the
   * ones of its last import; absent — not looked up.
   */
  readonly sheetAccounts?: SheetFingerprintAccounts;
  /**
   * IMP-08@main-flows FR 7: transactions' accounts holding the file's operations, for the account a row is offered;
   * absent — not looked up.
   */
  readonly operations?: AccountOperations;
  /** IMP-02@import FR 9, FR 10: the space's flag `import.legacy-currencies`; absent — off. */
  readonly legacyCurrencies?: (householdId: string) => Promise<boolean>;
  /** ENG-08@engine FR 16: the space's flag of the new engine; absent — off. */
  readonly newEngine?: (householdId: string) => Promise<boolean>;
  /** ENG-09@engine FR 3: account memory, read for the hints of open fields; absent — there are none. */
  readonly accountMemory?: Pick<ImportRecipesAccountMemory, "find">;
  /** ENG-09@engine FR 9: transactions' operations of one account, compared with its hints; absent — not compared. */
  readonly accountOperations?: Pick<ImportCandidates, "page">;
  /** ENG-07@engine FR 12: accounts' balance before a day (`createStartBalances`); absent — the app gives no start. */
  readonly startBalances?: StartBalances;
  /** ENG-06@engine FR 9: the daily rates of fx-rates; absent — no sum is calculated. */
  readonly rates?: DailyRates;
  /** The new engine's reading, in the isolated parse worker. */
  readonly readEngine?: (
    bytes: Uint8Array,
    input: EngineInput,
    answers: EngineAnswers,
    budget?: ParseBudget,
  ) => Promise<EngineReading>;
  /** The old reading and the new engine's in one turn of that worker. */
  readonly readBoth?: (
    bytes: Uint8Array,
    statement: StatementOptions,
    input: Omit<EngineInput, "country">,
    answers: EngineAnswers,
    budget?: ParseBudget,
  ) => Promise<BothReadings>;
}

const BOUND: ReadonlySet<string> = new Set(["iban", "account-number", "mask"]);

function recipeOf(found: RecipeForParse | null): ParseRecipe | null {
  if (!found) return null;
  const by = found.recipe.account?.by;
  const symbols = found.recipe.numbers?.currencySymbols;
  return {
    id: found.id,
    version: found.version,
    fingerprint: found.fingerprint,
    options: readOptionsOf(found.recipe),
    rules: rulesOf(found.recipe, found.fingerprint),
    ...(symbols ? { currencySymbols: symbols } : {}),
    binding:
      by && BOUND.has(by) && found.accountValueSealed
        ? { by: by as "iban" | "account-number" | "mask", sealedValue: found.accountValueSealed }
        : null,
  };
}

/** A parse refusal as the file's rejection code (IMP-01 FR 13, FR 15: the ceiling's own text). */
export function refusalCode(error: StatementParseError): string {
  switch (error.code) {
    case "TABLE_LIMIT":
      return error.ceiling === "rows"
        ? "TOO_MANY_ROWS"
        : error.ceiling === "cells"
          ? "TOO_MANY_CELLS"
          : "CORRUPTED";
    // IMP-19@main-flows FR 3: the background parse names its own 10 min / 2 GiB, not the upload inspection's limits.
    case "PARSE_MEMORY":
      return "BACKGROUND_PARSE_MEMORY";
    case "PARSE_TIMEOUT":
      return "BACKGROUND_PARSE_TIMEOUT";
    case "FILE_TOO_LARGE":
    case "CORRUPTED":
    case "ACCOUNT_BINDING":
      return error.code;
    // A window of a raw table only (IMP-09 FR 2); a parse never meets them.
    case "NOT_A_SHEET":
    case "UNKNOWN_SHEET":
      return "CORRUPTED";
  }
}

/**
 * IMP-15@main-flows FR 4: every read of a statement passes this (the first parse and a re-parse): a file with over 200
 * accounts is refused whole, never cut to the first ones.
 */
function withinAccounts(parsed: StatementParse): StatementParse {
  if ((parsed.checks.accounts?.accounts.length ?? 0) > MAX_FILE_ACCOUNTS)
    throw new ParseRefused("TOO_MANY_ACCOUNTS");
  return parsed;
}

/** A turn of the worker, its refusal as the file's rejection code. */
async function inWorker<T>(turn: () => Promise<T>): Promise<T> {
  try {
    return await turn();
  } catch (error) {
    if (error instanceof StatementParseError) throw new ParseRefused(refusalCode(error));
    throw error;
  }
}

/** ENG-09@engine: account memory failed — the kind of the error only, nothing of a file or an account. */
export const memoryFailed = (at: "read" | "write") => (error: unknown) =>
  logEvent(`import_sessions.account_memory_${at}_failed`, "warn", {
    "ws.module": "import-sessions",
    "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
  });

export function parsePorts(modules: ParseModules): ParsePorts {
  return {
    async original(householdId, fileId) {
      try {
        return await modules.files.read(householdId, fileId);
      } catch (error) {
        if (error instanceof FileNotFoundError) return null;
        throw error;
      }
    },
    recipe: async (householdId, recipeId) => recipeOf(await modules.recipes.forParse(householdId, recipeId)),
    recipeForFormat: async (householdId, fingerprint, accountId) =>
      recipeOf(await modules.recipes.forFormat(householdId, fingerprint, accountId)),
    similarFormat: (householdId, signature, accountId) =>
      modules.recipes.similarFormat(householdId, signature, accountId),
    orderingTemplates: (householdId, signature, accountId) =>
      modules.recipes.orderingTemplates(householdId, signature, accountId),
    recordUse: (householdId, recipeId, parseId, at) =>
      modules.recipes.recordUse(householdId, recipeId, parseId, at),
    async account(householdId, accountId) {
      const account = await modules.accounts.postingAccount(householdId, accountId);
      if (!account || account.status !== "active") return null;
      return { currencies: account.subaccounts.map((s) => s.currency), kind: account.kind };
    },
    parse: (householdId, bytes, options, statement, binding, budget) =>
      inWorker(async () =>
        withinAccounts(
          await modules.parser.parse(
            bytes,
            options,
            statement,
            binding
              ? async () => ({
                  ...binding,
                  opener: await modules.keys.fieldOpener(householdId, ACCOUNT_VALUE_FIELD),
                })
              : undefined,
            budget,
          ),
        ),
      ),
    ...(modules.history
      ? {
          async parseHistory(_householdId: string, bytes: Uint8Array, options: HistoryReadOptions) {
            try {
              return await modules.history!.parseHistory(bytes, {}, options);
            } catch (error) {
              if (error instanceof StatementParseError) throw new ParseRefused(refusalCode(error));
              throw error;
            }
          },
        }
      : {}),
    ...(modules.banks ? { institutions: modules.banks } : {}),
    ...(modules.legacyCurrencies ? { legacyCurrencies: modules.legacyCurrencies } : {}),
    ...(modules.newEngine ? { newEngine: modules.newEngine } : {}),
    ...(modules.rates ? { rates: modules.rates } : {}),
    ...(modules.accountMemory
      ? { accountMemory: modules.accountMemory, memoryFailed: memoryFailed("read") }
      : {}),
    ...(modules.accountOperations ? { accountOperations: modules.accountOperations } : {}),
    ...(modules.startBalances
      ? {
          startBalance: (householdId: string, accountId: string, currency: string, day: string) =>
            modules.startBalances!.balanceBefore(householdId, accountId, currency, day),
        }
      : {}),
    ...(modules.readEngine
      ? {
          readEngine: (bytes: Uint8Array, input: EngineInput, answers: EngineAnswers, budget?: ParseBudget) =>
            inWorker(() => modules.readEngine!(bytes, input, answers, budget)),
        }
      : {}),
    ...(modules.readBoth
      ? {
          readBoth: (
            _householdId: string,
            bytes: Uint8Array,
            statement: StatementOptions,
            input: Omit<EngineInput, "country">,
            answers: EngineAnswers,
            budget?: ParseBudget,
          ) =>
            inWorker(async () => {
              const both = await modules.readBoth!(bytes, statement, input, answers, budget);
              return { old: withinAccounts(both.old), engine: both.engine };
            }),
        }
      : {}),
    ...(modules.candidates
      ? { candidates: (householdId: string) => modules.candidates!.candidates(householdId) }
      : {}),
    ...(modules.sheetAccounts
      ? {
          previousAccounts: (
            householdId: string,
            input: Omit<Parameters<typeof previousAccounts>[0], "lookup">,
          ) =>
            previousAccounts({
              ...input,
              lookup: (fingerprints) => modules.sheetAccounts!.accountsOf(householdId, fingerprints),
            }),
        }
      : {}),
    accountEvidence: (householdId, input) => {
      const { operations } = modules;
      return accountEvidence({
        ...input,
        operations: operations && ((ids, asked) => operations.matches(householdId, ids, asked)),
      });
    },
    seal: (householdId, purpose, plaintext) => modules.keys.sealBytes(householdId, purpose, plaintext),
    open: (householdId, purpose, sealed) => modules.keys.openBytes(householdId, purpose, sealed),
  };
}

/** file-storage's text of a rejection code, or null for a code that is not file-storage's. */
export function storageRejection(code: string): FileRejection | null {
  return (REJECTION_CODES as readonly string[]).includes(code)
    ? rejection(code as (typeof REJECTION_CODES)[number])
    : null;
}
