import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import { categoriesChanged } from "../../events.ts";

/** In the caller's transaction: the change of a category and its event commit or roll back together. */
export async function publishCategoriesChanged(q: HouseholdQueryRunner): Promise<void> {
  await publishEvent(q, categoriesChanged, {});
}
