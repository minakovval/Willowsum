import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { PublicContext } from "../../../../platform/http/route.ts";
import { ErasureError, type ClearDataState } from "../../application/index.ts";
import type { RequestState } from "../../domain/index.ts";

const BRAND = Symbol("willowsum-data-erasure-services");

/** The whole of «clear all data» as the routes see it; built in `createClearData` (../../index.ts). */
export interface ClearDataService {
  /**
   * The caller's session → the account and, while it has one, its space with the role there; null (no such session).
   * Midway through a clearing the account has no space for a moment (`space: null`).
   */
  caller(
    sessionToken: string,
    requestedSpace?: string,
  ): Promise<{
    readonly accountId: string;
    readonly space: { readonly householdId: string; readonly role: string } | null;
  } | null>;
  /** Does the account own a space (in any of its spaces, not the named one)? */
  ownsSpace(accountId: string): Promise<boolean>;
  /**
   * Throws what `start` would refuse (`LEGAL_HOLD`, `SPACE_SHARED`, `SPACE_NOT_FOUND`) without recording anything:
   * asked before the step-up is spent.
   */
  check(accountId: string): Promise<void>;
  /** Spends the session's step-up confirmation for «clear-data». */
  spendStepUp(sessionToken: string, stepUpToken: string): Promise<"used" | "step-up-required" | "none">;
  /** Records the request for every own space and puts its run in the queue. */
  start(accountId: string): Promise<RequestState>;
  status(accountId: string): Promise<ClearDataState>;
  /**
   * «Повторити»: puts the dead runs of the account's pending requests back in the queue and records the retry. Throws
   * `ErasureError` `NOTHING_TO_RETRY` when none is dead, `LEGAL_HOLD` under a hold. The spaces are the requests' own.
   */
  retry(accountId: string): Promise<void>;
  /** Is a «clear all data» of the space not finished (queued, running or dead)? The API refuses its writes meanwhile (AC10). */
  clearing(householdId: string): Promise<boolean>;
}

export interface DataErasureServices {
  readonly [BRAND]: true;
  readonly clearData: ClearDataService;
}

export function createDataErasureServices(clearData: ClearDataService): DataErasureServices {
  return { [BRAND]: true, clearData };
}

export function clearDataService(ctx: PublicContext): ClearDataService {
  const services = ctx.services as Partial<DataErasureServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return (services as DataErasureServices).clearData;
}

/** Maps what the use case refuses to the problems of the route. */
export function erasureProblem(error: unknown): never {
  if (error instanceof ErasureError) {
    if (error.code === "LEGAL_HOLD") throw new ApiProblem("DELETION_UNAVAILABLE");
    if (error.code === "SPACE_SHARED") throw new ApiProblem("SPACE_SHARED");
    if (error.code === "SPACE_NOT_FOUND") throw new ApiProblem("NOT_FOUND");
    if (error.code === "NOTHING_TO_RETRY") throw new ApiProblem("CLEAR_NOTHING_TO_RETRY");
  }
  throw error;
}
