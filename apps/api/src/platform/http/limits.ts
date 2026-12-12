import { ApiProblem } from "./problem.ts";

/**
 * Technical limits against abuse that do not depend on the plan (NFR-15 FR 17; ADR-0007). Exceeding one is
 * 422 LIMIT_REACHED with the limit; plan limits are a different thing (402 PLAN_LIMIT_REACHED, plan-catalog)
 * and never live here. The modules that own drafts, saved views and bulk actions check their own limit with
 * `requireWithinLimit`; filters per request are checked by `defineListQuery`.
 *
 * Page sizes are not here: the page bound is the pagination's own (`PAGE_MAX_LIMIT`, pagination.ts) until
 * the owner settles the allowed sizes (open question of ADR-0007).
 */
export const TECHNICAL_LIMITS = Object.freeze({
  /** Filters in one list request. */
  filtersPerRequest: 50,
  /** Assets in one bulk action. */
  bulkItems: 500,
  /** Size of one draft, bytes (100 KB). */
  draftBytes: 100 * 1024,
  /** Drafts per user in a space. */
  draftsPerUser: 20,
  /** Saved views per user per list. */
  savedViewsPerList: 50,
});

/** Request bodies of the API: at most 1 MiB (Fastify's own limit made explicit); a route may set less. */
export const API_BODY_LIMIT_BYTES = 1024 * 1024;

/**
 * Time bounds for receiving a request (IMP-19 FR 2). The whole request may take 10 minutes. A batch is up to 600 MiB
 * (`FILE_LIMITS.requestBytes`), which needs about 1 MiB/s to finish in that time; a connection of 256 KiB/s (2 Mbit/s,
 * the speed the 150 MiB batch of the PoC was sized for) finishes about 150 MiB. Owner, 2026-12-12 (#1612): large batches assume a minimum upload speed of about 1 MiB/s, so
 * the value stays 10 minutes; the headers must arrive in 20 s; an upload body that
 * sends nothing for 30 s is cut off (a pause that long is a stalled connection, not a slow one).
 */
export const REQUEST_TIMEOUT_MS = 600_000;
export const REQUEST_HEADERS_TIMEOUT_MS = 20_000;
export const UPLOAD_IDLE_TIMEOUT_MS = 30_000;

/** Throws 422 LIMIT_REACHED when `count` is above `limit`. */
export function requireWithinLimit(count: number, limit: number): void {
  if (count > limit) throw new ApiProblem("LIMIT_REACHED", { extensions: { limit } });
}
