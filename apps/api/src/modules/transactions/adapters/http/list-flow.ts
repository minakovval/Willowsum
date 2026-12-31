import { flowOf, Money } from "@willowsum/domain-kernel";
import type { ListCondition } from "../../../../platform/lists/list-engine.ts";
import type { CategoryTransactions, FlowCategories } from "./services.ts";

/**
 * FIN-03@PoC FR 13 (owner decision 2026-12-31): the totals of «Транзакції» count by the rule of the budget and
 * «Грошовий потік» (`flowOf` of the kernel; BUD-02 FR 12, BUD-08 FR 8). The categories live in module categorization,
 * so what the rule needs is read through the ports before the list's own transaction and given to the list engine.
 */
export interface ListFlow {
  /** Unsplit transactions in a service category («Переказ», «Коригування»): neither income nor spending. */
  readonly serviceIds: readonly string[];
}

/** No bound of its own: a truncated set would make the totals wrong without a word (PostgreSQL's largest `int`). */
const ALL = 2_147_483_647;

export async function readListFlow(
  ports: {
    readonly flowCategories: FlowCategories | null;
    readonly categoryTransactions: CategoryTransactions | null;
  },
  householdId: string,
): Promise<ListFlow> {
  if (!ports.flowCategories || !ports.categoryTransactions) return { serviceIds: [] };
  const tree = new Map((await ports.flowCategories.categories(householdId)).map((c) => [c.id, c]));
  const inflow = Money.of("1", "EUR");
  const service = [...tree.keys()].filter((id) => {
    const { flow, category } = flowOf(tree, id, inflow);
    return category !== null && flow === "none";
  });
  return {
    serviceIds:
      service.length === 0 ? [] : await ports.categoryTransactions.withCategories(householdId, service, ALL),
  };
}

/** Out of every total: a one-sided transfer («Це переказ», IMP-03 FR 14) and a transaction in a service category. */
export function outOfListTotals(flow: ListFlow): ListCondition {
  return (first) => ({
    sql: `"one_sided" IS NOT DISTINCT FROM 'marked' OR (NOT "is_split" AND "id" = ANY($${first}::uuid[]))`,
    params: [[...flow.serviceIds]],
  });
}
