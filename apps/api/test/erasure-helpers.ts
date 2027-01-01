import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { withErasureDatabases } from "../src/platform/db/erasure-db.ts";
import type { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { urlAs } from "./db.ts";
import { householdSpaces, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Synthetic people for the erasure tests (NFR-12@PoC FR 3, ADR-0013): a confirmed account with its first space, two
 * ledger entries, a money account with a sealed number and a liability (FIN-01), the space's audit entries and a sealed
 * value. Names and values are invented.
 */
export const kms = localKeyManagement();

export async function personWithSpace(db: RealModulesDatabase, label: string) {
  const email = `erasure-${label}.${randomUUID().slice(0, 8)}@example.test`;
  const { rows } = await db.owner.query<{ id: string }>(
    `INSERT INTO identity.accounts (email, email_normalized, display_name, password_hash, email_confirmed_at)
     VALUES ($1, $1, 'Олена Синтетична', '$argon2id$v=19$m=19456,t=2,p=1$synthetic$synthetic', now()) RETURNING id`,
    [email],
  );
  const accountId = rows[0]!.id;
  await db.owner.query(
    `INSERT INTO identity.sessions (account_id, token_digest, expires_at)
     VALUES ($1::uuid, decode(md5($1::uuid::text) || md5($1::uuid::text), 'hex'), now() + interval '1 hour')`,
    [accountId],
  );
  const { householdId } = await householdSpaces(db).ensureFirstSpace({
    accountId,
    displayName: "Олена Синтетична",
  });
  const ledger = createLedger(db.databases.for("ledger"));
  const cash = await ledger.openAccount(
    householdId,
    { module: "accounts", id: randomUUID() },
    { type: "asset", currency: "EUR" },
  );
  for (const [amount, date] of [
    ["-42.17", "2026-10-03"],
    ["1250.00", "2026-10-05"],
  ] as const)
    await ledger.post(householdId, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: date,
      event: { type: "transaction", account: cash.id, amount: Money.of(amount, "EUR") },
    });
  const keys = createSpaceKeys(db.databases.for("household"), createAuditLog(db.databases.for("audit")), kms);
  const sealed = await keys.seal(householdId, "iban", ["UA00", "0000", "SYNTH"].join(" "));
  // FIN-01: an account (with its subaccount, owner and a stored create response) and its liability.
  const account = randomUUID();
  await db.databases.for("accounts").inHousehold(householdId, async (q) => {
    await q.query(
      `INSERT INTO accounts (household_id, id, kind, name, institution_key, number_last4, number_sealed, opened_on)
       VALUES ($1, $2, 'loan', 'Синтетичний кредит', '-', 'SYNT', $3, '2026-10-01')`,
      [householdId, account, sealed],
    );
    await q.query(
      `INSERT INTO subaccounts (household_id, id, account_id, currency, position, ledger_account_id, balance_date)
       VALUES ($1, $2, $3, 'EUR', 0, $4, '2026-10-01')`,
      [householdId, randomUUID(), account, randomUUID()],
    );
    await q.query(
      `INSERT INTO account_owners (household_id, account_id, owner_account_id, share, valid_from)
       VALUES ($1, $2, $3, 100, '2026-10-01')`,
      [householdId, account, accountId],
    );
    await q.query(
      `INSERT INTO idempotency_keys (household_id, key, request_hash, expires_at)
       VALUES ($1, $2, repeat('0', 64), now() + interval '1 day')`,
      [householdId, randomUUID()],
    );
  });
  // FIN-03: a transaction entered by hand on that account and a stored create response of the module.
  await db.databases.for("transactions").inHousehold(householdId, async (q) => {
    await q.query(
      `INSERT INTO transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       VALUES ($1, $2, $3, $4, '-42.17', 'EUR', '2026-10-03', 'Синтетичний магазин')`,
      [householdId, randomUUID(), account, randomUUID()],
    );
    await q.query(
      `INSERT INTO idempotency_keys (household_id, key, request_hash, expires_at)
       VALUES ($1, $2, repeat('0', 64), now() + interval '1 day')`,
      [householdId, randomUUID()],
    );
  });
  // IMP-01, IMP-16 FR 7: an applied import batch with its file, an applied result, a row it skipped as a duplicate and the
  // restore job queued by the rollback of the batch it duplicated (ids and counts only).
  await db.databases.for("import-sessions").inHousehold(householdId, async (q) => {
    const batch = randomUUID();
    const file = randomUUID();
    await q.query(
      `INSERT INTO batches (household_id, id, state, created_by, version, created_at, last_action_at)
       VALUES ($1, $2, 'applied', $3, 1, now(), now())`,
      [householdId, batch, accountId],
    );
    await q.query(
      `INSERT INTO batch_files (household_id, id, batch_id, position, file_name, rejection_code)
       VALUES ($1, $2, $3, 1, 'synthetic.csv', 'UNSUPPORTED_FORMAT')`,
      [householdId, file, batch],
    );
    await q.query(
      `INSERT INTO file_engine_answers (household_id, batch_id, batch_file_id, answers_sealed, updated_at)
       VALUES ($1, $2, $3, '\\x00', now())`,
      [householdId, batch, file],
    );
    await q.query(
      `INSERT INTO batch_format_uses (household_id, batch_id, file_id, account_id, format_id, format_version, fields, corrected)
       VALUES ($1, $2, $3, $4, $5, 1, '{dateOrder}', '{}')`,
      [householdId, batch, file, randomUUID(), randomUUID()],
    );
    await q.query(
      `INSERT INTO batch_applications (household_id, batch_id, result, applied_by, applied_at)
       VALUES ($1, $2, '{"counts":{"duplicate":1}}'::jsonb, $3, now())`,
      [householdId, batch, accountId],
    );
    await q.query(
      `INSERT INTO skipped_rows (household_id, batch_id, batch_file_id, row_number, account_id, of_transaction_id, of_batch_id)
       VALUES ($1, $2, $3, 3, $4, $5, $6)`,
      [householdId, batch, file, randomUUID(), randomUUID(), randomUUID()],
    );
    await q.query(
      `INSERT INTO statement_steps (household_id, batch_id, batch_file_id, account_id, currency, statement_end, closing, choice, actor_id)
       VALUES ($1, $2, $3, $4, 'EUR', '2026-10-15', '640.00', 'update', $5)`,
      [householdId, batch, file, randomUUID(), accountId],
    );
    await q.query(
      `INSERT INTO opening_balance_steps (household_id, batch_id, account_id, currency, amount, actor_id, said_at)
       VALUES ($1, $2, $3, 'EUR', '640.00', $4, now())`,
      [householdId, batch, randomUUID(), accountId],
    );
    await q.query(
      `INSERT INTO jobs (household_id, name, dedupe_key, payload)
       VALUES ($1, 'import-sessions.restore-skipped', $2, jsonb_build_object('batchId', $3::text))`,
      [householdId, `restore:${batch}`, randomUUID()],
    );
  });
  // BUD-01: the space's category tree (written on first use) and a merge event in the module's outbox.
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit: createAuditLog(db.databases.for("audit")),
    newId: randomUUID,
  });
  const transfer = await categories.serviceCategory(householdId, "transfer");
  await db.databases.for("categories").inHousehold(householdId, async (q) => {
    await q.query(
      `INSERT INTO outbox_events (household_id, event_name, event_version, payload)
       VALUES ($1, 'categories.merged', 1, jsonb_build_object('sourceId', $2::text, 'targetId', $2::text))`,
      [householdId, transfer!.id],
    );
  });
  const liabilities = createLiabilities(
    db.databases.for("liabilities"),
    createAuditLog(db.databases.for("audit")),
  );
  await liabilities.register(householdId, {
    actorAccountId: accountId,
    accountId: account,
    terms: { kind: "loan", currency: "EUR", annualRate: "4.2", monthlyPayment: "650" },
  });
  // FIN-12 AC10: a changed rate, so the space has a dated history of terms to erase too.
  await liabilities.changeTerms(householdId, {
    actorAccountId: accountId,
    accountId: account,
    change: { annualRate: "3.9" },
    validFrom: "2026-10-01",
  });
  return { email, accountId, householdId, sealed, keys };
}

/** The erasure pools of the test database (one-time logins of the erasure roles, as the owner's script does). */
export function withTestErasureDatabases<T>(
  db: RealModulesDatabase,
  work: (databases: ModuleDatabases) => Promise<T>,
): Promise<T> {
  return withErasureDatabases(
    {
      admin: db.owner as never,
      connectionAs: (role, password) => ({ connectionString: urlAs(db.url, role, password) }),
      context: db.context,
    },
    work,
  );
}

/**
 * Every row of a space as the superuser sees it: each table with a household_id column in any module schema (found
 * from the catalogue, so a table a later module adds is covered), plus the space's login directory rows. Hashed.
 */
export async function spaceRows(
  db: RealModulesDatabase,
  householdId: string,
): Promise<Record<string, string>> {
  const { rows: tables } = await db.owner.query<{ schema: string; table: string }>(
    `SELECT c.table_schema AS schema, c.table_name AS table
       FROM information_schema.columns c
       JOIN information_schema.tables x USING (table_schema, table_name)
      WHERE c.column_name = 'household_id' AND x.table_type = 'BASE TABLE'
        AND c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'platform%'
      ORDER BY 1, 2`,
  );
  const out: Record<string, string> = {};
  const digest = async (name: string, from: string) => {
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n, coalesce(md5(string_agg(md5(r::text), ',' ORDER BY md5(r::text))), '') AS h FROM ${from} r`,
      [householdId],
    );
    out[name] = `${rows[0].n as number}:${rows[0].h as string}`;
  };
  for (const { schema, table } of tables)
    await digest(`${schema}.${table}`, `(SELECT * FROM "${schema}"."${table}" WHERE household_id = $1)`);
  await digest("household.account_spaces", `(SELECT * FROM household.account_spaces WHERE space_id = $1)`);
  return out;
}

export async function rowCount(db: RealModulesDatabase, householdId: string): Promise<number> {
  return Object.values(await spaceRows(db, householdId)).reduce((n, v) => n + Number(v.split(":")[0]), 0);
}
