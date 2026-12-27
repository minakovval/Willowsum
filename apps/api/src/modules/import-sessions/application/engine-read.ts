// ENG-08@engine FR 16: the file read by the new engine, behind the port that says so for a space. The old reading stays
// for what the new one does not give; a corrected error file is never read here.
import {
  statementOfEngine,
  type EngineAnswers,
  type EngineInput,
  type EnginePrevious,
  type EngineReading,
  type EngineStatement,
  type StatementParse,
} from "../../file-parsers/index.ts";
import type { ReviewBatchesTx } from "./decisions.ts";

/** The ports of the new engine, part of the parse step's. */
export interface NewEnginePorts {
  /** ENG-08@engine FR 16: whether the space's files are read by the new engine; absent — they are not. */
  newEngine?(householdId: string): Promise<boolean>;
  /** The new engine's reading of the bytes, in the isolated worker; absent — there is none. */
  readEngine?(bytes: Uint8Array, input: EngineInput, answers: EngineAnswers): Promise<EngineReading>;
}

/** The new engine's reason to refuse a file, as the import names it. */
const REFUSALS: Readonly<Record<string, string>> = {
  "too-large": "FILE_TOO_LARGE",
  "too-many-rows": "TOO_MANY_ROWS",
  "too-many-cells": "TOO_MANY_CELLS",
  "too-many-columns": "CORRUPTED",
  "unsupported-encoding": "CORRUPTED",
  "damaged-book": "CORRUPTED",
  "password-protected": "ENCRYPTED",
  "unsupported-content": "UNSUPPORTED_FORMAT",
  "old-excel": "UNSUPPORTED_FORMAT",
  "web-page": "UNSUPPORTED_FORMAT",
  "no-transactions": "NO_TRANSACTIONS",
  "investment-statement": "NO_TRANSACTIONS",
  "investment-without-money": "NO_TRANSACTIONS",
  "loan-schedule": "NO_TRANSACTIONS",
};

export interface EngineFile {
  readonly householdId: string;
  readonly batchId: string;
  readonly bytes: Uint8Array;
  readonly uploadedAt: Date;
  readonly accountId: string | null;
  readonly account: { readonly currencies: readonly string[] } | null;
  /** The account is a card or a loan. */
  readonly debt: boolean;
  /** The old reading of the same bytes. */
  readonly old: StatementParse;
}

export type EngineAnswer = { readonly refusal: string } | { readonly made: EngineStatement | null };

/** The end of the account's last applied statement; its rows are not kept, so an overlap proves nothing. */
async function previousOf(tx: ReviewBatchesTx, file: EngineFile): Promise<EnginePrevious | null> {
  if (file.accountId === null || file.debt) return null;
  const bounds = (await tx.previousStatement(file.accountId, file.batchId))?.bounds;
  if (!bounds?.end || bounds.closing === null || bounds.balanceUnclear) return null;
  const { closing, currency, end } = bounds;
  return { account: file.accountId, currency, closing, lastDate: end, rows: [] };
}

/** Null — the space is not on the new engine: nothing else is read or asked. */
export async function readAnew(
  tx: ReviewBatchesTx,
  ports: NewEnginePorts,
  file: EngineFile,
): Promise<EngineAnswer | null> {
  if (!ports.readEngine || !(await ports.newEngine?.(file.householdId))) return null;
  const { accountId, account, old } = file;
  const holds = accountId === null ? null : file.debt ? "debt" : "money";
  const input: EngineInput = {
    uploadedOn: file.uploadedAt.toISOString().slice(0, 10),
    country: old.events.country?.code ?? null,
    account:
      accountId === null || holds === null
        ? null
        : {
            id: accountId,
            currency: account?.currencies.length === 1 ? account.currencies[0]! : null,
            holds,
          },
    previous: await previousOf(tx, file),
  };
  const reading: EngineReading = await ports.readEngine(file.bytes, input, {});
  if (reading.refused !== null) return { refusal: REFUSALS[reading.refused] ?? "CORRUPTED" };
  return { made: statementOfEngine(old, reading, holds) };
}
