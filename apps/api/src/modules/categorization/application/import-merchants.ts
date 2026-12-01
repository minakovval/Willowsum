import { rowMerchants } from "../domain/index.ts";
import { DERIVATION_PART_ROWS, type DerivationMerchants } from "./derivations.ts";

/**
 * BUD-14@PoC FR 19 (owner, 2026-12-01): the merchant of an imported row from the text of its description, when the file
 * has no counterparty column — by the rule the history derivation reads a row with (BUD-21 FR 9): the text is cleaned
 * by module merchants (read only: no merchant is born here) and `rowMerchants` picks the merchant over the rows, so a
 * bank's general phrase is never one. Pure over its inputs and deterministic; nothing is logged.
 */
export interface ImportMerchants {
  /** The merchant of each description, in order; null — an empty text, nothing left once cleaned, or a general phrase. */
  merchantsOf(householdId: string, descriptions: readonly (string | null)[]): Promise<(string | null)[]>;
}

export function createImportMerchantsFor(merchants: DerivationMerchants): ImportMerchants {
  return {
    async merchantsOf(householdId, descriptions) {
      // The same columns as a history row without other texts: «контрагент» (none here) first, then the description.
      const texts = descriptions.map((d) => (d ?? "").trim());
      const cleaned: (string | null)[][] = [];
      for (let at = 0; at < texts.length; at += DERIVATION_PART_ROWS) {
        const part = texts.slice(at, at + DERIVATION_PART_ROWS);
        const names = await merchants.knownNames(
          householdId,
          part.filter((t) => t !== ""),
        );
        for (const t of part) cleaned.push([null, t === "" ? null : (names.get(t) ?? null)]);
      }
      return rowMerchants(cleaned);
    },
  };
}
