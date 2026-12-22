import type { ModuleDatabase, ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { sealedColumnsPart, type ResealPart } from "../../../../platform/modules/reseal.ts";
import { CODE_FIELD, HASH_SECRET_FIELD, IBAN_FIELD, type IdentifiersTx } from "../../application/index.ts";

/** IMP-01@import FR 24, FR 25: the store of the counterparty's identifiers (0031_counterparty_identifiers.sql). */
export function identifiersTx(q: ModuleQueryRunner): IdentifiersTx {
  const hashSecret = async (householdId: string) => {
    const { rows } = await q.query<{ secret_sealed: string }>(
      `SELECT secret_sealed FROM counterparty_hash_secrets WHERE household_id = $1`,
      [householdId],
    );
    return rows[0]?.secret_sealed ?? null;
  };
  return {
    hashSecret,
    async keepHashSecret(householdId, sealed) {
      await q.query(
        `INSERT INTO counterparty_hash_secrets (household_id, secret_sealed) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [householdId, sealed],
      );
      return (await hashSecret(householdId))!;
    },
    async insertIdentifiers(householdId, transactionId, { iban, code }) {
      const kept = code !== null && "sealed" in code ? code : null;
      await q.query(
        `INSERT INTO counterparty_identifiers (household_id, transaction_id, iban_sealed, iban_tail, iban_hash,
                                               code_sealed, code_public, code_tail, code_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          householdId,
          transactionId,
          iban?.sealed ?? null,
          iban?.tail ?? null,
          iban?.hash ?? null,
          kept?.sealed ?? null,
          code !== null && "public" in code ? code.public : null,
          kept?.tail ?? null,
          code?.hash ?? null,
        ],
      );
    },
    async ibanHashes(householdId, transactionIds) {
      const { rows } = await q.query<{ transaction_id: string; iban_hash: Buffer }>(
        `SELECT transaction_id, iban_hash FROM counterparty_identifiers
          WHERE household_id = $1 AND transaction_id = ANY($2::uuid[]) AND iban_hash IS NOT NULL`,
        [householdId, transactionIds],
      );
      return rows.map((r) => ({ transactionId: r.transaction_id, hash: r.iban_hash }));
    },
    async counterpartiesOf(householdId, exceptBatchId, { ibans, codes }) {
      const { rows } = await q.query<{ kind: "iban" | "code"; hash: Buffer; counterparty: string }>(
        `SELECT DISTINCT k.kind, k.hash, t.counterparty
           FROM (SELECT 'code' AS kind, code_hash AS hash, transaction_id FROM counterparty_identifiers
                  WHERE household_id = $1 AND code_hash = ANY($3::bytea[])
                 UNION ALL
                 SELECT 'iban', iban_hash, transaction_id FROM counterparty_identifiers
                  WHERE household_id = $1 AND iban_hash = ANY($4::bytea[])) k
           JOIN transactions t ON t.household_id = $1 AND t.id = k.transaction_id
          WHERE t.counterparty IS NOT NULL AND NOT t.hidden AND t.rolled_back_at IS NULL
            AND t.import_batch_id IS DISTINCT FROM $2::uuid`,
        [householdId, exceptBatchId, codes, ibans],
      );
      return rows;
    },
  };
}

/** FR 25: a rolled-back transaction stays in the history without the identifiers and their hashes. */
export async function eraseIdentifiers(
  q: ModuleQueryRunner,
  householdId: string,
  transactionId: string,
): Promise<void> {
  await q.query(`DELETE FROM counterparty_identifiers WHERE household_id = $1 AND transaction_id = $2`, [
    householdId,
    transactionId,
  ]);
}

/**
 * NFR-01@PoC FR 3: the space's sealed identifiers and the secret of their hashes, sealed again with the space's new data
 * key by the data-key rotation. The secret itself stays the same, so the hashes stay comparable.
 */
export function transactionsResealPart(db: ModuleDatabase): ResealPart {
  return sealedColumnsPart("transactions", db, [
    {
      keys: ["transaction_id"],
      column: "iban_sealed",
      select: `SELECT transaction_id, iban_sealed FROM counterparty_identifiers
                WHERE household_id = $1 AND iban_sealed IS NOT NULL
                  AND ($2::uuid IS NULL OR transaction_id > $2::uuid)
                ORDER BY transaction_id LIMIT $3 FOR UPDATE`,
      update:
        "UPDATE counterparty_identifiers SET iban_sealed = $3 WHERE household_id = $1 AND transaction_id = $2",
      count: `SELECT count(*)::text AS n FROM counterparty_identifiers
               WHERE household_id = $1 AND iban_sealed IS NOT NULL`,
      sealedFor: { kind: "field", field: IBAN_FIELD },
    },
    {
      keys: ["transaction_id"],
      column: "code_sealed",
      select: `SELECT transaction_id, code_sealed FROM counterparty_identifiers
                WHERE household_id = $1 AND code_sealed IS NOT NULL
                  AND ($2::uuid IS NULL OR transaction_id > $2::uuid)
                ORDER BY transaction_id LIMIT $3 FOR UPDATE`,
      update:
        "UPDATE counterparty_identifiers SET code_sealed = $3 WHERE household_id = $1 AND transaction_id = $2",
      count: `SELECT count(*)::text AS n FROM counterparty_identifiers
               WHERE household_id = $1 AND code_sealed IS NOT NULL`,
      sealedFor: { kind: "field", field: CODE_FIELD },
    },
    {
      keys: ["household_id"],
      column: "secret_sealed",
      select: `SELECT household_id, secret_sealed FROM counterparty_hash_secrets
                WHERE household_id = $1 AND ($2::uuid IS NULL OR household_id > $2::uuid)
                ORDER BY household_id LIMIT $3 FOR UPDATE`,
      update:
        "UPDATE counterparty_hash_secrets SET secret_sealed = $3 WHERE household_id = $1 AND household_id = $2",
      count: "SELECT count(*)::text AS n FROM counterparty_hash_secrets WHERE household_id = $1",
      sealedFor: { kind: "field", field: HASH_SECRET_FIELD },
    },
  ]);
}
