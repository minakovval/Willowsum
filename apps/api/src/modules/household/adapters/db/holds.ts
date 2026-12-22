/**
 * Placing and lifting a legal hold (NFR-12@accounts FR 6): the operator's script only (scripts/legal-hold.ts), on its
 * own connection, as the owner of the schema — the module's role cannot write the table. The caller opens the
 * transaction; the advisory locks are those the erasure's check takes (the account's first, then the space's), so a
 * run that is being checked and a hold being placed wait for each other.
 */
export interface HoldRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ readonly rows: R[]; readonly rowCount: number | null }>;
}

export interface HoldSubject {
  readonly kind: "space" | "account";
  readonly id: string;
}

export interface LegalHold {
  readonly kind: HoldSubject["kind"];
  readonly subjectId: string;
  readonly reasonRef: string;
  readonly placedAt: string;
  readonly liftedAt: string | null;
}

/** Locks everything an erasure of the subject would check; false: there is no such space or account membership. */
export async function lockHoldSubject(q: HoldRunner, subject: HoldSubject): Promise<boolean> {
  await q.query(`SET LOCAL ROLE ws_own_household`);
  const column = subject.kind === "space" ? "space_id" : "account_id";
  const { rows } = await q.query<{ account_id: string; space_id: string }>(
    `SELECT account_id, space_id FROM household.account_spaces WHERE ${column} = $1`,
    [subject.id],
  );
  const lock = (name: string, id: string) =>
    q.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [name, id]);
  for (const id of rows.map((r) => r.account_id).sort()) await lock("household:first-space", id);
  for (const id of rows.map((r) => r.space_id).sort()) await lock("household:space-members", id);
  return rows.length > 0;
}

/** Places the hold; false when one is active already. */
export async function insertHold(q: HoldRunner, subject: HoldSubject, reasonRef: string): Promise<boolean> {
  await q.query(`SET LOCAL ROLE ws_own_household`);
  const done = await q.query(
    `INSERT INTO household.legal_holds (subject_kind, subject_id, reason_ref) VALUES ($1, $2, $3)
     ON CONFLICT (subject_kind, subject_id) WHERE lifted_at IS NULL DO NOTHING`,
    [subject.kind, subject.id, reasonRef],
  );
  return (done.rowCount ?? 0) > 0;
}

/** Lifts the active hold; false when there is none. */
export async function liftHold(q: HoldRunner, subject: HoldSubject): Promise<boolean> {
  await q.query(`SET LOCAL ROLE ws_own_household`);
  const done = await q.query(
    `UPDATE household.legal_holds SET lifted_at = now()
      WHERE subject_kind = $1 AND subject_id = $2 AND lifted_at IS NULL`,
    [subject.kind, subject.id],
  );
  return (done.rowCount ?? 0) > 0;
}

export async function listHolds(q: HoldRunner): Promise<LegalHold[]> {
  await q.query(`SET LOCAL ROLE ws_own_household`);
  const { rows } = await q.query<{
    subject_kind: HoldSubject["kind"];
    subject_id: string;
    reason_ref: string;
    placed_at: Date;
    lifted_at: Date | null;
  }>(
    `SELECT subject_kind, subject_id, reason_ref, placed_at, lifted_at FROM household.legal_holds ORDER BY placed_at`,
  );
  return rows.map((r) => ({
    kind: r.subject_kind,
    subjectId: r.subject_id,
    reasonRef: r.reason_ref,
    placedAt: r.placed_at.toISOString(),
    liftedAt: r.lifted_at?.toISOString() ?? null,
  }));
}
