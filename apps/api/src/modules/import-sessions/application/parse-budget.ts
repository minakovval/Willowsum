/**
 * One time budget for the reads of one parse job or one request (ARC-06@PoC FR 4, IMP-19@main-flows FR 2): without it a
 * file read several times would hold the single parse worker several times as long as one read may.
 */
import {
  parseBudget,
  type BothReadings,
  type EngineAnswers,
  type EngineInput,
  type EngineReading,
  type ParseBudget,
  type ReadOptions,
  type StatementOptions,
  type StatementParse,
} from "../../file-parsers/index.ts";

/** A recipe's account binding still sealed (IMP-06 FR 1); null without one the worker checks. */
export type SealedBinding = {
  readonly by: "iban" | "account-number" | "mask";
  readonly sealedValue: string;
} | null;

/** The reads of a statement in the isolated worker, each of which a budget may pay for. */
export interface StatementReads {
  /**
   * The parse in the isolated worker; the binding's opener is taken only once the worker's turn has come (#624). A
   * refusal is a `ParseRefused` with the file's rejection code.
   */
  parse(
    householdId: string,
    bytes: Uint8Array,
    options: ReadOptions,
    statement: StatementOptions,
    binding: SealedBinding,
    budget?: ParseBudget,
  ): Promise<StatementParse>;
  /** The new engine's reading of the bytes, in the isolated worker; absent — there is none. */
  readEngine?(
    bytes: Uint8Array,
    input: EngineInput,
    answers: EngineAnswers,
    budget?: ParseBudget,
  ): Promise<EngineReading>;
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
    budget?: ParseBudget,
  ): Promise<BothReadings>;
}

/** The parse was refused (a ceiling, a damaged file, the account binding): the file's rejection code. */
export class ParseRefused extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Parse refused: ${code}`);
    this.name = "ParseRefused";
    this.code = code;
  }
}

/** The worker ran out of time: the one refusal an optional reading may be left out on. */
export const timedOut = (error: unknown): boolean =>
  error instanceof ParseRefused && error.code === "BACKGROUND_PARSE_TIMEOUT";

/** The ports with every read of a statement taken from one budget; made once for a job or a request. */
export function budgeted<P extends StatementReads>(ports: P, budget: ParseBudget = parseBudget()): P {
  const { parse, readEngine, readBoth } = ports;
  return {
    ...ports,
    parse: (householdId, bytes, options, statement, binding) =>
      parse(householdId, bytes, options, statement, binding, budget),
    ...(readEngine && {
      readEngine: (...[bytes, input, answers]: Parameters<typeof readEngine>) =>
        readEngine(bytes, input, answers, budget),
    }),
    ...(readBoth && {
      readBoth: (...[householdId, bytes, statement, input, answers]: Parameters<typeof readBoth>) =>
        readBoth(householdId, bytes, statement, input, answers, budget),
    }),
  };
}
