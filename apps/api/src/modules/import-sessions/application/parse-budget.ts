/**
 * One time budget for the reads of one parse job or one request (ARC-06@PoC FR 4, IMP-19@main-flows FR 2): without it a
 * file read several times would hold the single parse worker several times as long as one read may.
 */
import { parseBudget, type ParseBudget } from "../../file-parsers/index.ts";
import type { ParsePorts } from "./parse.ts";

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
export function budgeted<P extends Pick<ParsePorts, "parse" | "readEngine" | "readBoth">>(
  ports: P,
  budget: ParseBudget = parseBudget(),
): P {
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
