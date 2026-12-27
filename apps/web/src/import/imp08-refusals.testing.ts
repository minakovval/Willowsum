import { fakeApi, type Call, type Reply } from "../auth/testing.tsx";

/**
 * A made-up batch of one file for the steps of the wizard: readiness, parse and decisions as given, every other read
 * answered with an empty but well-formed body. Synthetic data only.
 */
export const BATCH = "00000000-0000-4000-8000-0000000000b1";
export const F1 = "00000000-0000-4000-8000-0000000000f1";
const BASE = `/v1/import/batches/${BATCH}`;
const FILE = `${BASE}/files/${F1}`;

export const message = {
  "confirm-account": { uk: "Підтвердіть рахунок", en: "Confirm the account" },
  "file-accounts": { uk: "Визначте рахунки файлу", en: "Decide the accounts of the file" },
  clarifications: { uk: "Потрібні уточнення", en: "Clarifications needed" },
  "review-rows": { uk: "Потрібен перегляд рядків", en: "Rows need a review" },
  flags: { uk: "Розбіжність підсумків", en: "Totals differ" },
  "engine-fields": { uk: "Підтвердьте, як читати файл", en: "Confirm how to read the file" },
} as const;

export interface Model {
  /** `null` — a file with several accounts, or a table not yet bound to one. */
  accountId: string | null;
  refusals?: readonly Record<string, unknown>[];
  /** The flags of the parse. */
  flags?: readonly Record<string, unknown>[];
  /** How the file came out of the parse; `failed` — nothing was read. */
  state?: "parsed" | "failed";
  /** The file has the user's category column. */
  categories?: boolean;
  over?: Record<string, (c: Call, u: URL) => Reply | Promise<Reply>>;
}

export function wizardApi(m: Model) {
  const state = m.state ?? "parsed";
  const refusals = m.refusals ?? [];
  const empty = () => ({ status: 200, body: { items: [], nextCursor: null } });
  return fakeApi({
    [`GET ${BASE}`]: () => ({
      status: 200,
      body: {
        id: BATCH,
        name: null,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: "vygadanyi.csv",
            status: "accepted",
            format: "csv",
            sizeBytes: 1000,
          },
        ],
      },
    }),
    [`GET ${BASE}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: state === "parsed" ? 1 : 0, failed: state === "failed" ? 1 : 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state,
            refusal: null,
            recipe: null,
            accountId: m.accountId,
            rowCount: 7,
            checks: { currency: "UAH", flags: m.flags ?? [] },
          },
        ],
      },
    }),
    [`GET ${BASE}/readiness`]: () => ({
      status: 200,
      body: {
        ready: refusals.length === 0,
        codes: refusals.map((r) => r["code"]),
        refusals,
        files: [{ fileId: F1, balance: null, history: null, system: {}, openFlags: [] }],
      },
    }),
    [`GET ${BASE}/decisions`]: () => ({ status: 200, body: { decisions: [], nextCursor: null } }),
    [`GET ${BASE}/accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    "GET /v1/categories": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    [`GET ${FILE}/categories`]: () => ({
      status: 200,
      body: {
        fileId: F1,
        applicable: m.categories ?? false,
        version: 1,
        mode: "carry",
        summary: {
          transactions: 7,
          withCategory: 7,
          carried: 7,
          withoutCategory: 0,
          fileCategories: 0,
          spaceCategories: 0,
          existing: 0,
          newCategories: 0,
          newGroups: 0,
          transfers: 0,
        },
        items: [],
        unchanged: [],
      },
    }),
    [`GET ${FILE}/review`]: () => ({
      status: 200,
      body: {
        counts: { rows: 7, states: { ok: 7 }, changed: 0, signUnconfirmed: 0 },
        signGroup: { rows: 0, action: null },
        analysis: {
          table: { headerRow: 1, dataRows: 7, evidence: [] },
          columns: [],
          dates: null,
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "UAH", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    }),
    [`GET ${FILE}/review/rows`]: empty,
    [`GET ${FILE}/rows`]: empty,
    [`GET ${FILE}/duplicates`]: () => ({ status: 200, body: { items: [], nextCursor: null } }),
    [`GET ${FILE}/comparison`]: () => ({
      status: 200,
      body: {
        reimport: false,
        rows: [],
        missing: [],
        counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
      },
    }),
    ...m.over,
  });
}
