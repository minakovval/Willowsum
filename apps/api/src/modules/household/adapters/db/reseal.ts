import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import { sealedColumnsPart, type ResealPart } from "../../../../platform/modules/reseal.ts";
import { draftPurpose } from "../../application/index.ts";

/** The module's own sealed values of a space: the form drafts (NFR-01@PoC FR 3, replacement of data keys). */
export function householdResealPart(db: ModuleDatabase): ResealPart {
  return sealedColumnsPart("household", db, [
    {
      keys: ["account_id", "form_key"],
      column: "sealed_payload",
      select: `SELECT account_id, form_key, sealed_payload FROM space_form_drafts
               WHERE household_id = $1 AND ($2::uuid IS NULL OR (account_id, form_key) > ($2::uuid, $3::text))
               ORDER BY account_id, form_key LIMIT $4 FOR UPDATE`,
      update: `UPDATE space_form_drafts SET sealed_payload = $4 WHERE household_id = $1 AND account_id = $2 AND form_key = $3`,
      count: `SELECT count(*)::text AS n FROM space_form_drafts WHERE household_id = $1`,
      sealedFor: {
        kind: "bytes",
        purpose: (row) => draftPurpose(row["account_id"] as string, row["form_key"] as string),
      },
    },
  ]);
}
