// IMP-07@engine FR 1, FR 2, IMP-10@engine FR 1: which templates order the variants of a file's open fields, and in what
// order. Nothing here is applied to a file.
import { fingerprintOf, signatureSimilarity, type FormatSignature } from "../../file-parsers/index.ts";
import { isStaleSchema, type Recipe } from "../domain/index.ts";
import type { StoredRecipe } from "./recipes.ts";

/** From this share of likeness a template of another format is «the same format with changes». */
export const SIMILAR_FORMAT_FROM = 0.5;

export interface OrderingTemplate {
  readonly from: { readonly kind: "template"; readonly name: string } | { readonly kind: "library" };
  readonly recipe: Recipe;
  /** The header row of the file the template was made from; null — not kept. */
  readonly header: readonly string[] | null;
  /** Made for exactly this format. */
  readonly sameFormat: boolean;
}

/**
 * The space's templates for a file of this signature: those of the same format before the similar ones; in each, those
 * of `accountId` (the account the file itself names; null — none) before the space's, then the last updated first.
 */
export function templatesForOrdering(
  stored: readonly StoredRecipe[],
  signature: FormatSignature,
  accountId: string | null,
): OrderingTemplate[] {
  const fingerprint = fingerprintOf(signature);
  return stored
    .filter((t) => t.accountId === null || t.accountId === accountId)
    .filter((t) => !isStaleSchema(t.schemaVersion))
    .flatMap((t) => {
      const sameFormat = t.fingerprint === fingerprint;
      const alike =
        sameFormat ||
        (t.signature !== null && signatureSimilarity(t.signature, signature) >= SIMILAR_FORMAT_FROM);
      return alike ? [{ t, sameFormat }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.sameFormat) - Number(a.sameFormat) ||
        Number(a.t.accountId === null) - Number(b.t.accountId === null) ||
        b.t.updatedAt.getTime() - a.t.updatedAt.getTime() ||
        b.t.id.localeCompare(a.t.id),
    )
    .map(({ t, sameFormat }) => ({
      from: { kind: "template", name: t.name },
      recipe: t.recipe,
      header: t.signature?.header ?? null,
      sameFormat,
    }));
}
