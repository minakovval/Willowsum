import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome } from "../../auth/api.ts";
import type { Load } from "../../recurring/data.ts";

type Json<T> = T extends { responses: { 200: { content: { "application/json": infer B } } } } ? B : never;

/** BUD-02@PoC FR 9: `GET /v1/recurring/months/{month}` — the charges of a month; `items: null` — no history for it. */
export type RecurringMonth = Json<operations["listRecurringMonth"]>;
export type MonthCharge = NonNullable<RecurringMonth["items"]>[number];

export async function loadRecurringMonth(api: ApiClient, month: string): Promise<Load<RecurringMonth>> {
  const r = await outcome(api.GET("/v1/recurring/months/{month}", { params: { path: { month } } }));
  return r.ok ? { state: "ready", data: r.data } : { state: "error", failure: r };
}

/** The card's «сплачено N з M»: the counted expense charges (as the period's header, BUD-07 FR 19). */
export function paidOf(items: readonly MonthCharge[]): { settled: number; charges: number } {
  const own = items.filter((c) => c.counted && c.type === "expense");
  return {
    settled: own.filter((c) => c.status === "paid" || c.status === "paid-late").length,
    charges: own.length,
  };
}
