import { randomUUID } from "node:crypto";

/**
 * A space with several unapplied batches at once — what spaces had before IMP-01@main-flows FR 9 (one draft per space)
 * and what the tests of the apply, the parse and the review steps of two batches still need. The first batch of a space
 * goes through the route; when the route refuses the next one with IMPORT_DRAFT_EXISTS (the rule under test elsewhere,
 * apps/api/test/imp01-draft.it.test.ts), the row is written as the earlier code wrote it.
 */
interface Created {
  readonly statusCode: number;
  readonly body: string;
  json(): { id: string };
}

export async function createBatchBeside(
  owner: { query(sql: string, values: unknown[]): Promise<unknown> },
  space: { readonly householdId: string; readonly accountId: string },
  create: () => Promise<{ statusCode: number; body: string; json(): unknown }>,
  at: Date = new Date(),
): Promise<Created> {
  const res = await create();
  if (res.statusCode !== 409 || (res.json() as { code?: string }).code !== "IMPORT_DRAFT_EXISTS")
    return res as Created;
  const id = randomUUID();
  await owner.query(
    `INSERT INTO import_sessions.batches (household_id, id, state, created_by, created_at, last_action_at)
     VALUES ($1, $2, 'uploaded', $3, $4, $4)`,
    [space.householdId, id, space.accountId, at],
  );
  return { statusCode: 201, body: JSON.stringify({ id }), json: () => ({ id }) };
}
