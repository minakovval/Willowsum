import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/** The spaces an account belongs to, with how many members each has (the erasure, ADR-0013). */
export async function spacesOfAccount(
  db: ModuleDatabase,
  accountId: string,
): Promise<{ householdId: string; role: string; members: number }[]> {
  return db.transaction(async (q) => {
    const { rows } = await q.query<{ space_id: string; role: string; members: number }>(
      `SELECT m.space_id, m.role, (SELECT count(*)::int FROM account_spaces o WHERE o.space_id = m.space_id) AS members
         FROM account_spaces m WHERE m.account_id = $1 ORDER BY m.space_id`,
      [accountId],
    );
    return rows.map((r) => ({ householdId: r.space_id, role: r.role, members: r.members }));
  });
}

/** What an erasure may do with an account's spaces; `held` and `shared` mean nothing may be erased. */
export type ErasureGate =
  | { readonly kind: "ok"; readonly householdIds: readonly string[] }
  | { readonly kind: "held" }
  | { readonly kind: "shared" };

export interface ErasureGateInput {
  readonly accountId: string;
  /** Only the spaces the account owns (the person's «clear all data»). */
  readonly ownedOnly: boolean;
  /** Only these of them (a recorded request); omitted: all. */
  readonly only?: readonly string[];
  /** `check`: nothing written; `request`: marks them (no new space); `run`: and no new member either. */
  readonly mode: "check" | "request" | "run";
}

/**
 * The one check before anything of an account's spaces is erased (ACC-08@accounts FR 10, NFR-12@accounts FR 6), in one
 * transaction under the account lock (space creation takes it) and each space's membership lock (every new member row
 * takes it): a hold on the account or on any of the spaces, or another member in any of them, refuses the whole.
 */
export function erasureGate(db: ModuleDatabase, input: ErasureGateInput): Promise<ErasureGate> {
  const { accountId, ownedOnly, only, mode } = input;
  return db.transaction(async (q) => {
    const lock = (space: string, id: string) =>
      q.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [space, id]);
    await lock("household:first-space", accountId);
    const { rows } = await q.query<{ space_id: string }>(
      `SELECT space_id FROM account_spaces WHERE account_id = $1 AND (role = 'owner' OR NOT $2) ORDER BY space_id`,
      [accountId, ownedOnly],
    );
    const ids = rows.map((r) => r.space_id).filter((id) => only === undefined || only.includes(id));
    for (const id of ids) await lock("household:space-members", id);
    const held = await q.query(
      `SELECT 1 FROM legal_holds WHERE lifted_at IS NULL
          AND ((subject_kind = 'account' AND subject_id = $1) OR (subject_kind = 'space' AND subject_id = ANY($2::uuid[])))
        LIMIT 1`,
      [accountId, ids],
    );
    if ((held.rowCount ?? 0) > 0) return { kind: "held" };
    const shared = await q.query(
      `SELECT 1 FROM account_spaces WHERE space_id = ANY($1::uuid[]) AND account_id <> $2 LIMIT 1`,
      [ids, accountId],
    );
    if ((shared.rowCount ?? 0) > 0) return { kind: "shared" };
    if (mode !== "check")
      await q.query(
        `INSERT INTO erasing_spaces (space_id, account_id, started_at)
         SELECT id, $2, CASE WHEN $3 THEN now() END FROM unnest($1::uuid[]) AS id
         ON CONFLICT (space_id) DO UPDATE SET started_at = COALESCE(erasing_spaces.started_at, EXCLUDED.started_at)`,
        [ids, accountId, mode === "run"],
      );
    return { kind: "ok", householdIds: ids };
  });
}

/** Is the space, a member of it, or `accountId` under an active hold? */
export async function spaceHeld(
  db: ModuleDatabase,
  householdId: string,
  accountId?: string,
): Promise<boolean> {
  return db.transaction(async (q) => {
    const found = await q.query(
      `SELECT 1 FROM legal_holds WHERE lifted_at IS NULL AND (
            (subject_kind = 'space' AND subject_id = $1)
         OR (subject_kind = 'account' AND (subject_id = $2
             OR subject_id IN (SELECT account_id FROM account_spaces WHERE space_id = $1)))) LIMIT 1`,
      [householdId, accountId ?? null],
    );
    return (found.rowCount ?? 0) > 0;
  });
}

/** The spaces a scheduled deletion skips: held themselves or through a member. */
export async function heldSpaceIds(db: ModuleDatabase): Promise<string[]> {
  return db.transaction(async (q) => {
    const { rows } = await q.query<{ space_id: string }>(
      `SELECT DISTINCT m.space_id FROM account_spaces m JOIN legal_holds h ON h.lifted_at IS NULL
          AND ((h.subject_kind = 'space' AND h.subject_id = m.space_id)
            OR (h.subject_kind = 'account' AND h.subject_id = m.account_id))`,
    );
    return rows.map((r) => r.space_id);
  });
}

export async function releaseErasureMarks(db: ModuleDatabase, accountId: string): Promise<void> {
  await db.transaction((q) => q.query(`DELETE FROM erasing_spaces WHERE account_id = $1`, [accountId]));
}

export async function markedForErasure(db: ModuleDatabase, householdId: string): Promise<boolean> {
  return db.transaction(
    async (q) =>
      ((await q.query(`SELECT 1 FROM erasing_spaces WHERE space_id = $1`, [householdId])).rowCount ?? 0) > 0,
  );
}
