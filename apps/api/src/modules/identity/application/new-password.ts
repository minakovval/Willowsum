import { normalizePassword } from "../domain/index.ts";
import type { IdentityDeps } from "./ports.ts";

/** Why a new password is not taken, whatever the request was: sign-up, reset or change. */
export type NewPasswordRefusal =
  | { readonly kind: "password-breached" }
  /** The check gave no answer: the password is not stored unchecked (NFR-01 FR 6); the person tries again. */
  | { readonly kind: "password-check-unavailable" };

/**
 * NFR-01 FR 6, ACC-01 FR 20: every new password is looked up in the breached-password base before it is hashed
 * and stored. The length rule is the input schema's.
 */
export async function newPasswordRefusal(
  deps: Pick<IdentityDeps, "breaches">,
  password: string,
): Promise<NewPasswordRefusal | null> {
  const verdict = await deps.breaches.check(normalizePassword(password));
  if (verdict === "clean") return null;
  return { kind: verdict === "breached" ? "password-breached" : "password-check-unavailable" };
}
