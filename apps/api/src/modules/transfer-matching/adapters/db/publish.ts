import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import { pairsChanged } from "../../events.ts";

/** In the caller's transaction: the pair's change and its event commit or roll back together. */
export async function publishPairsChanged(q: HouseholdQueryRunner): Promise<void> {
  await publishEvent(q, pairsChanged, {});
}
