import type { ApiClient } from "@willowsum/api-contract";
import { START_PATH, TRANSACTIONS } from "../routing/routes.ts";
import { outcome } from "./api.ts";

/**
 * UX-09@main-flows FR 1: the page after sign-in is «Гроші → Транзакції» while the space has no transaction, then
 * «Планування → Бюджет». A list that cannot be read (an error, no network) does not hold the person back: the
 * budget opens, as before.
 */
export async function startPathFor(api: ApiClient): Promise<string> {
  const list = await outcome(
    api.GET("/v1/transactions", { params: { query: { page: "1", pageSize: "25" } } }),
  );
  return list.ok && list.data.count === 0 ? TRANSACTIONS.path : START_PATH;
}
