import { z } from "zod";
import { Money } from "@willowsum/domain-kernel";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { BatchNotFoundError } from "../../application/index.ts";
import { applyTx } from "../db/store.ts";
import { guarded, owner } from "./routes.ts";
import { importSessionsServices, type ResultServices, type WaitingPairSide } from "./services.ts";
import { inSpace } from "./space.ts";

/**
 * What «Готово» lists of one import (IMP-08@main-flows FR 13, FR 14): the transactions it wrote and its pairs of
 * transfers still waiting. Read only. The batch is looked up in the session's space first: another space's (or none) is
 * «not found» and no other module is asked. The rows come from their modules' public interfaces.
 */
const MODULE = "import-sessions";
const READ = { permission: "household.data.read", feature: "data.import" } as const;
const batchParams = z.object({ batchId: z.uuid() });
const money = z.object({ amount: z.string(), currency: z.string() });
const position = z.object({ d: z.iso.date().refine((v) => !v.startsWith("0000")), i: z.uuid() });

async function found(ctx: ProtectedContext, batchId: string): Promise<ResultServices> {
  owner(ctx);
  const { result } = importSessionsServices(ctx);
  if (!result) throw new ApiProblem("INTERNAL");
  await guarded(() =>
    inSpace(ctx, async (q) => {
      if (!(await applyTx(q).findBatch(batchId))) throw new BatchNotFoundError();
    }),
  );
  return result;
}

/** How many times each key stands in `keys`. */
const tally = (keys: readonly string[]) => [
  ...keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>()),
];

const transaction = z.object({
  id: z.uuid(),
  date: z.string(),
  description: z.string().nullable(),
  accountId: z.uuid(),
  /** Null — none, or a transfer or a split one, which carry none of their own. */
  categoryId: z.uuid().nullable(),
  kind: z.enum(["plain", "transfer", "split"]),
  amount: money,
});

export const listImportTransactionsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/transactions",
  operationId: "listImportTransactions",
  summary:
    "IMP-08@main-flows FR 14: the transactions this import wrote that are in the space now, newest first, a page at a time, with their number and the period; the first page also counts them per account and per category",
  access: READ,
  list: true,
  request: { params: batchParams, query: pageQuery },
  response: {
    status: 200,
    description: "A page of the import's transactions",
    schema: pageOf(transaction).extend({
      /** All of them, not only this page. */
      count: z.number().int(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      /** The first page only. */
      accounts: z.array(z.object({ accountId: z.uuid(), count: z.number().int() })).optional(),
      /** The first page only. */
      categories: z.array(z.object({ categoryId: z.uuid(), count: z.number().int() })).optional(),
    }),
  },
  handler: async ({ params, query }, ctx) => {
    const services = await found(ctx, params.batchId);
    const after = query.cursor ? decodeCursor(query.cursor, position) : null;
    const { householdId } = ctx.principal;
    const all = await services.transactions.written(householdId, params.batchId);
    const rows = await services.transactions.newest(householdId, {
      batchId: params.batchId,
      limit: query.limit + 1,
      ...(after ? { after: { date: after.d, id: after.i } } : {}),
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    // The first page asks the categories of all of them (the counts), a later one of its own rows. Categorization keeps
    // the row of a transaction that became a transfer or was split: only a plain one is asked.
    const categories = await services.categories.categoriesOf(
      householdId,
      (after ? page : all).filter((t) => t.kind === "plain").map((t) => t.transactionId),
    );
    const dates = all.map((t) => t.date).sort();
    return {
      items: page.map((t) => ({
        id: t.transactionId,
        date: t.date,
        description: t.description,
        accountId: t.accountId,
        categoryId: categories.get(t.transactionId) ?? null,
        kind: t.kind,
        amount: Money.of(t.amount.amount, t.amount.currency).toJSON(),
      })),
      nextCursor:
        rows.length > query.limit && last ? encodeCursor({ d: last.date, i: last.transactionId }) : null,
      count: all.length,
      from: dates[0] ?? null,
      to: dates.at(-1) ?? null,
      ...(after
        ? {}
        : {
            accounts: tally(all.map((t) => t.accountId)).map(([accountId, count]) => ({ accountId, count })),
            categories: tally([...categories.values()]).map(([categoryId, count]) => ({ categoryId, count })),
          }),
    };
  },
});

const side = z.object({ transactionId: z.uuid(), accountId: z.uuid(), date: z.string(), amount: money });

export const listImportPairsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/pairs",
  operationId: "listImportPairs",
  summary:
    "IMP-08@main-flows FR 13, IMP-03@main-flows FR 4: the proposed transfers with a side of this import that still wait — read only; they are confirmed on the tab «Пари»",
  access: READ,
  request: { params: batchParams },
  response: {
    status: 200,
    description: "Both sides of each pair; `more` — the search was capped",
    schema: z.object({ items: z.array(z.object({ outflow: side, inflow: side })), more: z.boolean() }),
  },
  handler: async ({ params }, ctx) => {
    const services = await found(ctx, params.batchId);
    const { items, more } = await services.proposals.listFor(ctx.principal.householdId, params.batchId);
    const shown = (s: WaitingPairSide) => ({
      transactionId: s.transactionId,
      accountId: s.accountId,
      date: s.date,
      amount: s.amount.toJSON(),
    });
    return { items: items.map((p) => ({ outflow: shown(p.outflow), inflow: shown(p.inflow) })), more };
  },
});

export const importWrittenRoutes = [listImportTransactionsRoute, listImportPairsRoute];
