import { flowOf, Money } from "@willowsum/domain-kernel";
import type { ListCondition } from "../../../../platform/lists/list-engine.ts";
import type { CategoryTransactions, FlowCategories, ReviewCategories } from "./services.ts";

/**
 * FIN-03@PoC FR 13 (owner decision 2026-12-31): the totals of «Транзакції» count by the rule of the budget and
 * «Грошовий потік» (`flowOf` of the kernel; BUD-02 FR 12, BUD-08 FR 8). The categories live in module categorization,
 * so what the rule needs is read through the ports before the list's own transaction and given to the list engine.
 */
export interface ListFlow {
  /** Unsplit transactions in a service category («Переказ», «Коригування»): neither income nor spending. */
  readonly serviceIds: readonly string[];
  /** Inflows in an expense category: money back, it lowers the expenses. */
  readonly refundIds: readonly string[];
}

/** No bound of its own: a truncated set would make the totals wrong without a word (PostgreSQL's largest `int`). */
const ALL = 2_147_483_647;

export async function readListFlow(
  ports: {
    readonly flowCategories: FlowCategories | null;
    readonly categoryTransactions: CategoryTransactions | null;
    readonly categoryOf: ReviewCategories | null;
  },
  householdId: string,
  /** `possibleRefunds` of the space. */
  inflowIds: readonly string[],
): Promise<ListFlow> {
  if (!ports.flowCategories || !ports.categoryTransactions || !ports.categoryOf)
    return { serviceIds: [], refundIds: [] };
  const tree = new Map((await ports.flowCategories.categories(householdId)).map((c) => [c.id, c]));
  const inflow = Money.of("1", "EUR");
  const service = [...tree.keys()].filter((id) => {
    const { flow, category } = flowOf(tree, id, inflow);
    return category !== null && flow === "none";
  });
  const categoryOf =
    inflowIds.length === 0
      ? new Map<string, string>()
      : await ports.categoryOf.categoriesOf(householdId, inflowIds);
  return {
    serviceIds:
      service.length === 0 ? [] : await ports.categoryTransactions.withCategories(householdId, service, ALL),
    refundIds: inflowIds.filter((id) => flowOf(tree, categoryOf.get(id) ?? null, inflow).flow === "spending"),
  };
}

/** Summed with the expenses, not with the income: the refunds. */
export function listRefunds(flow: ListFlow): ListCondition {
  return (first) => ({
    sql: `NOT "is_split" AND "id" = ANY($${first}::uuid[])`,
    params: [[...flow.refundIds]],
  });
}

/** Out of every total: a one-sided transfer («Це переказ», IMP-03 FR 14) and a transaction in a service category. */
export function outOfListTotals(flow: ListFlow): ListCondition {
  return (first) => ({
    sql: `"one_sided" IS NOT DISTINCT FROM 'marked' OR (NOT "is_split" AND "id" = ANY($${first}::uuid[]))`,
    params: [[...flow.serviceIds]],
  });
}
