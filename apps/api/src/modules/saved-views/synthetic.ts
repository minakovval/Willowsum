// Synthetic saved views (ARC-03 FR 6) for tests and staging; loaded by tools/synthetic. Never real data. Per space: one
// user's views of the assets list (the first one «типовий»), that user's columns of each list, and stored responses of
// «Зберегти вигляд» for the isolation check (test/isolation.it.test.ts).
import { createHash } from "node:crypto";
import { defineSyntheticTable } from "@willowsum/synthetic";
import { LIST_KEYS } from "./domain/index.ts";

function key(householdId: string, table: string, n: number): string {
  const h = createHash("sha256").update(`${householdId}/saved-views/${table}/${n}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const state = JSON.stringify({
  filters: { type: ["wine"], amount: { from: "100.00", to: null } },
  sort: { key: "attr.vintage", direction: "desc" },
  columns: [{ key: "name", width: 240 }],
  mode: "table",
});

export const synthetic = [
  defineSyntheticTable({
    table: "saved_views.views",
    perHousehold: 3,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          id: key(household.id, "view", i),
          account_id: key(household.id, "account", 0),
          list_key: "assets",
          name: `Синтетичний вигляд ${i + 1}`,
          name_key: `синтетичний вигляд ${i + 1}`,
          state,
          is_default: i === 0 ? "true" : "false",
          version: "1",
        };
    },
  }),
  defineSyntheticTable({
    table: "saved_views.list_columns",
    perHousehold: 3,
    // One row per user and list: one synthetic user, so at most one per list.
    maxPerHousehold: LIST_KEYS.length,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          id: key(household.id, "columns", i),
          account_id: key(household.id, "account", 0),
          list_key: LIST_KEYS[i % LIST_KEYS.length]!,
          columns: JSON.stringify([{ key: "name", width: 200 }]),
          version: "1",
        };
    },
  }),
  defineSyntheticTable({
    table: "saved_views.idempotency_keys",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          key: rng.uuid(),
          request_hash: "0".repeat(64),
          state: "pending",
          response_status: null,
          response_body: null,
          expires_at: "2026-12-31T00:00:00Z",
        };
    },
  }),
];
