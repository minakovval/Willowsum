import { z } from "zod";
import { Money } from "@willowsum/domain-kernel";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  readSnapshotOn,
  type HistoryValue,
  type NetWorthValue,
  type ReportedSum,
} from "../../application/index.ts";
import type { SnapshotKind } from "../../domain/index.ts";
import { databaseSnapshotStore } from "../db/snapshot-store.ts";
import { markSnapshotsStale } from "../queue/job.ts";

/**
 * ARC-10@accounts FR 2: the snapshots of the heavy summaries over HTTP. Nothing is computed in the request: the values
 * are what the reports queue stored.
 */
const MODULE = "reports";
const FEATURE = "accounts.snapshots";

/** What src/api.ts wires for the module: «today» of a space in its own time zone (module household). */
export interface ReportsServices {
  today(householdId: string): Promise<string>;
}

const sumSchema = z.object({
  total: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  approximate: z.boolean(),
  unavailableCount: z.number().int(),
});
/** Net worth with its assets and debts (a debt positive) on one date, in the reporting currency. */
const pointSchema = z.object({
  date: z.string(),
  netWorth: sumSchema,
  assets: sumSchema,
  liabilities: sumSchema,
});
const stateShape = {
  /** False: there is no value to show yet (none computed, or the computed one is for an earlier day). */
  available: z.boolean(),
  /** A change is being applied: the value, if any, is the earlier one. */
  stale: z.boolean(),
  computedAt: z.iso.datetime().nullable(),
};

const sum = (s: ReportedSum) => ({
  total: s.total === null ? null : Money.of(s.total, s.currency).toJSON(),
  approximate: s.approximate,
  unavailableCount: s.unavailableCount,
});
const point = (v: NetWorthValue) => ({
  date: v.date,
  netWorth: sum(v),
  assets: sum(v.assets),
  liabilities: sum(v.liabilities),
});

/**
 * One snapshot of the caller's space. A scoped member is refused before anything is read: the totals count every account,
 * and «Рахунки» are closed by the visibility policy's default (00-general «Область доступу»). A space whose snapshot was
 * never computed (nothing changed since the snapshots appeared) is marked for computation here.
 */
async function serve(ctx: ProtectedContext, kind: SnapshotKind) {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
  const householdId = ctx.principal.householdId;
  // Read before the transaction: household's database is another module's.
  const today = await (ctx.services as ReportsServices).today(householdId);
  const read = await ctx.inHousehold(async (q) => {
    const found = await readSnapshotOn(databaseSnapshotStore(q), { householdId, kind }, today);
    if (found.computedAt !== null || found.stale) return found;
    await markSnapshotsStale(q, [kind]);
    return { ...found, stale: true };
  });
  return {
    state: {
      available: read.available,
      stale: read.stale,
      computedAt: read.computedAt?.toISOString() ?? null,
    },
    value: read.value,
  };
}

export const netWorthSnapshotRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/net-worth",
  operationId: "getNetWorthSnapshot",
  summary: "Net worth, assets and debts of the space from the precomputed snapshot",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "`value` is null while no snapshot of today is available",
    schema: z.object({ ...stateShape, value: pointSchema.nullable() }),
  },
  handler: async (_request, ctx) => {
    const { state, value } = await serve(ctx, "net-worth");
    return { ...state, value: value === null ? null : point(value as NetWorthValue) };
  },
});

export const netWorthHistorySnapshotRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/net-worth/history",
  operationId: "getNetWorthHistorySnapshot",
  summary:
    "Net worth at the end of each of the last months (the current one — today) from the precomputed snapshot",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "`points` is empty while no snapshot of today is available",
    schema: z.object({ ...stateShape, points: z.array(pointSchema) }),
  },
  handler: async (_request, ctx) => {
    const { state, value } = await serve(ctx, "history");
    return { ...state, points: value === null ? [] : (value as HistoryValue).points.map(point) };
  },
});

export const reportsRoutes = [netWorthSnapshotRoute, netWorthHistorySnapshotRoute];
