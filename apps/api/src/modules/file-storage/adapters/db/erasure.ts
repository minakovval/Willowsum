import type { ObjectStorage } from "../../../../platform/adapters/object-storage/index.ts";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Erasure of a space's stored files (NFR-12@PoC FR 3; issue #505 item 2): every object under the space's prefix
 * `spaces/<space>/files/` — found by listing the prefix, so an object no row names (a put whose transaction never
 * committed) goes too — and then every row of `files`, in one transaction of the module's own role. Objects first: a
 * failure of the object store leaves the rows, the run stops (before the space's key) and a second run repeats both.
 * Idempotent. Ids only: no key, name or byte is logged or returned.
 */
export async function eraseHouseholdFiles(
  db: ModuleDatabase,
  objects: ObjectStorage,
  householdId: string,
): Promise<{ readonly files: number; readonly objects: number }> {
  if (!UUID_RE.test(householdId)) throw new Error("A space id is a lower-case UUID");
  const prefix = `spaces/${householdId}/files/`;
  const deleted = new Set<string>();
  // A listing returns at most 1 000 keys: list again until the prefix is empty.
  for (;;) {
    const keys = await objects.list(prefix);
    if (keys.length === 0) break;
    const fresh = keys.filter((key) => !deleted.has(key));
    // A store that lists what it has just deleted would loop for ever: stop the run instead (before the key step).
    if (fresh.length === 0)
      throw new Error("file-storage erasure: the object store still lists deleted objects");
    for (const key of fresh) {
      if (!key.startsWith(prefix))
        throw new Error("file-storage erasure: a listed key is outside the prefix");
      await objects.delete(key);
      deleted.add(key);
    }
  }
  const files = await db.inHousehold(householdId, async (q) => {
    const { rowCount } = await q.query("DELETE FROM files WHERE household_id = $1", [householdId]);
    return rowCount ?? 0;
  });
  return { files, objects: deleted.size };
}
