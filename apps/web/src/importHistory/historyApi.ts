import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "../import/api.ts";

/**
 * IMP-01@PoC FR 9 (wave 2, row 140): what the «Історія» tab (S-163) reads — the records of the applied batches
 * (`GET /v1/import/history`) — and the signed link to a file's original (`POST …/files/{fileId}/link`). The screen adds
 * up whole counts only; it keeps no money.
 */
export type HistoryRecord = Json<operations["listImportHistory"]>["items"][number];
export type HistoryFile = HistoryRecord["files"][number];
export type Page = Json<operations["listImportHistory"]>;
export const PAGE = 20;

export const loadHistory = (api: ApiClient, cursor?: string): Promise<Outcome<Page>> =>
  outcome(
    api.GET("/v1/import/history", { params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } } }),
  );

export const linkOriginal = (api: ApiClient, batchId: string, fileId: string) =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/link", { params: { path: { batchId, fileId } } }),
  );

/** The signed address of an original: the API serves it on the page's own origin. */
export const originalUrl = (token: string): string =>
  `${window.location.origin}/v1/import/originals/${encodeURIComponent(token)}`;

/**
 * IMP-14@PoC FR 3: the signed link (15 minutes) to the error file of a batch's file; `NOT_FOUND` — the file has no row
 * that failed. The CSV is opened by `GET /v1/import/error-files/{token}` in the interface language.
 */
export const linkErrorFile = (api: ApiClient, batchId: string, fileId: string) =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/errors/link", {
      params: { path: { batchId, fileId } },
    }),
  );

export const errorFileUrl = (token: string, locale: string): string =>
  `${window.location.origin}/v1/import/error-files/${encodeURIComponent(token)}?locale=${encodeURIComponent(locale)}`;

/** Every account of the space, closed ones too (a record keeps the account it was imported to). */
export async function loadAccountNames(api: ApiClient): Promise<Outcome<ReadonlyMap<string, string>>> {
  const names = new Map<string, string>();
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const o = await outcome(
      api.GET("/v1/accounts", { params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } } }),
    );
    if (!o.ok) return o;
    for (const a of o.data.items) names.set(a.id, a.name);
    cursor = o.data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return { ok: true, data: names };
}

/** The counts of a record as the history groups them (whole numbers; IMP-04 outcomes, `excluded`, `zero`, `failed`). */
export interface Tally {
  readonly imported: number;
  readonly skipped: number;
  readonly duplicates: number;
  readonly errors: number;
}

const sum = (counts: Readonly<Record<string, number>>, ...keys: string[]): number =>
  keys.reduce((n, k) => n + (counts[k] ?? 0), 0);

export const tallyOf = (counts: Readonly<Record<string, number>>): Tally => ({
  imported: sum(counts, "import", "repeat", "merge", "possible-duplicate", "replace"),
  skipped: sum(counts, "excluded", "zero"),
  duplicates: sum(counts, "duplicate", "already-imported"),
  errors: sum(counts, "failed"),
});
