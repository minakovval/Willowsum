// ENG-08@engine FR 16: the file read by the new engine, behind the port that says so for a space. The old reading stays
// for what the new one does not give; a corrected error file is never read here.
import {
  statementOfEngine,
  type BothReadings,
  type EngineAnswers,
  type EngineInput,
  type EnginePrevious,
  type EngineReading,
  type EngineStatement,
  type StatementOptions,
  type StatementParse,
} from "../../file-parsers/index.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { without } from "./engine-answers.ts";

/** The ports of the new engine, part of the parse step's. */
export interface NewEnginePorts {
  /** ENG-08@engine FR 16: whether the space's files are read by the new engine; absent — they are not. */
  newEngine?(householdId: string): Promise<boolean>;
  /** The new engine's reading of the bytes, in the isolated worker; absent — there is none. */
  readEngine?(bytes: Uint8Array, input: EngineInput, answers: EngineAnswers): Promise<EngineReading>;
  /**
   * FR 5: the old reading of a file read with no recipe and the engine's, in one turn of the worker; absent — the two
   * are read one after the other.
   */
  readBoth?(
    householdId: string,
    bytes: Uint8Array,
    statement: StatementOptions,
    input: Omit<EngineInput, "country">,
    answers: EngineAnswers,
  ): Promise<BothReadings>;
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

type Previous = Pick<ReviewBatchesTx, "previousStatement">;

/** The end of the account's last applied statement; its rows are not kept, so an overlap proves nothing. */
async function previousOf(tx: Previous, file: Omit<EngineFile, "old">): Promise<EnginePrevious | null> {
  if (file.accountId === null || file.debt) return null;
  const bounds = (await tx.previousStatement(file.accountId, file.batchId))?.bounds;
  if (!bounds?.end || bounds.closing === null || bounds.balanceUnclear) return null;
  const { closing, currency, end } = bounds;
  return { account: file.accountId, currency, closing, lastDate: end, rows: [] };
}

/** What the engine is told of a file, but the country (the old reading's), and what its account holds. */
async function inputOf(tx: Previous, file: Omit<EngineFile, "old">) {
  const { accountId, account } = file;
  const holds: "debt" | "money" | null = accountId === null ? null : file.debt ? "debt" : "money";
  const input: Omit<EngineInput, "country"> = {
    uploadedOn: file.uploadedAt.toISOString().slice(0, 10),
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
  return { input, holds };
}

/** The engine's reading as a refusal of the file, or as the statement it makes beside the old reading. */
function answerOf(
  old: StatementParse,
  reading: EngineReading,
  holds: "debt" | "money" | null,
  answers: EngineAnswers,
): EngineAnswer {
  if (reading.refused !== null) return { refusal: REFUSALS[reading.refused] ?? "CORRUPTED" };
  // ENG-07@engine FR 9: an answer the reading could not use answers nothing, and an encoding may change only the names.
  const used = without(answers, reading.rejected).answers;
  const inForce = Object.keys(used).some((key) => key !== "encoding");
  return { made: statementOfEngine(old, reading, holds, inForce) };
}

/** Null — the space is not on the new engine: nothing else is read or asked. */
export async function readAnew(
  tx: Previous,
  ports: NewEnginePorts,
  file: EngineFile,
  /** The person's answers to read with (FR 6); asked only when the space is on the new engine. */
  answers: () => Promise<EngineAnswers>,
): Promise<EngineAnswer | null> {
  if (!ports.readEngine || !(await ports.newEngine?.(file.householdId))) return null;
  const { input, holds } = await inputOf(tx, file);
  const country = file.old.events.country?.code ?? null;
  const given = await answers();
  const reading = await ports.readEngine(file.bytes, { ...input, country }, given);
  return answerOf(file.old, reading, holds, given);
}

/**
 * `readAnew` for a file read with no recipe, both readings in one turn of the worker (FR 5). Null — the space is not on
 * the new engine, or there is no such turn: nothing is read.
 */
export async function readBothAnew(
  tx: Previous,
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  statement: StatementOptions,
  answers: EngineAnswers,
): Promise<{ readonly old: StatementParse; readonly answer: EngineAnswer } | null> {
  if (!ports.readBoth || !(await ports.newEngine?.(file.householdId))) return null;
  const { input, holds } = await inputOf(tx, file);
  const { old, engine } = await ports.readBoth(file.householdId, file.bytes, statement, input, answers);
  return { old, answer: answerOf(old, engine, holds, answers) };
}
