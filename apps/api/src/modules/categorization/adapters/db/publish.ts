import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import { categoriesChanged } from "../../events.ts";

/**
 * In the caller's transaction: the change of a category and its event commit or roll back together. One event per
 * transaction: a run of a rule changes hundreds of rows, and the event says only that the space's categories changed.
 * Only this transaction's own event counts: another one's may be handed over before this change commits.
 */
export async function publishCategoriesChanged(q: HouseholdQueryRunner): Promise<void> {
  const { rows } = await q.query(
    `SELECT 1 FROM outbox_events
      WHERE household_id = $1 AND event_name = $2 AND dispatched_at IS NULL AND xmin = pg_current_xact_id()::xid
      LIMIT 1`,
    [q.householdId, categoriesChanged.name],
  );
  if (rows.length === 0) await publishEvent(q, categoriesChanged, {});
}
