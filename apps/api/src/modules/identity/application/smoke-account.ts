import { emailSchema, normalizeEmail, normalizePassword, passwordSchema } from "../domain/index.ts";
import type { PasswordHasher } from "./ports.ts";

/**
 * The smoke account of a release (CICD-05@cloud FR 4): the one synthetic account `runSmoke` signs in with. Only an
 * operator's command makes it (`scripts/smoke-account.ts`); no route does, so sign-up and its CAPTCHA stay as they
 * are. It is born confirmed and marked, and an account without the mark is never touched.
 */

/** One transaction of the identity schema, only what the smoke account needs. */
export interface SmokeAccountTx {
  find(
    normalizedEmail: string,
  ): Promise<{ readonly id: string; readonly passwordHash: string; readonly releaseCheck: boolean } | null>;
  /** A confirmed account with the mark; null when the address is taken (nothing written). */
  insert(account: {
    readonly email: string;
    readonly normalizedEmail: string;
    readonly displayName: string;
    readonly passwordHash: string;
    readonly now: number;
  }): Promise<string | null>;
}

export interface SmokeAccountDeps {
  readonly store: { transaction<T>(work: (tx: SmokeAccountTx) => Promise<T>): Promise<T> };
  readonly hasher: PasswordHasher;
  readonly now: () => number;
  /** The platform log: the new account. */
  readonly created: (accountId: string) => Promise<void>;
}

export type SmokeAccountResult =
  | { readonly kind: "ready"; readonly accountId: string; readonly created: boolean }
  /**
   * `invalid` — the address or the password breaks the sign-up rules; `not-ours` — the address has an account this
   * command did not make; `other-password` — it made the account with another password (never overwritten).
   */
  | { readonly kind: "refused"; readonly reason: "invalid" | "not-ours" | "other-password" };

export async function ensureSmokeAccount(
  deps: SmokeAccountDeps,
  input: { readonly email: string; readonly password: string; readonly displayName: string },
): Promise<SmokeAccountResult> {
  const email = emailSchema.safeParse(input.email);
  if (!email.success || !passwordSchema.safeParse(input.password).success)
    return { kind: "refused", reason: "invalid" };
  const normalizedEmail = normalizeEmail(email.data);
  const password = normalizePassword(input.password);
  const find = () => deps.store.transaction((tx) => tx.find(normalizedEmail));

  let existing = await find();
  if (!existing) {
    const passwordHash = await deps.hasher.hash(password);
    const accountId = await deps.store.transaction((tx) =>
      tx.insert({
        email: email.data,
        normalizedEmail,
        displayName: input.displayName,
        passwordHash,
        now: deps.now(),
      }),
    );
    if (accountId !== null) {
      await deps.created(accountId);
      return { kind: "ready", accountId, created: true };
    }
    // Another run (or a sign-up) took the address between the two transactions: judge what is there.
    existing = await find();
    if (!existing) return { kind: "refused", reason: "not-ours" };
  }
  if (!existing.releaseCheck) return { kind: "refused", reason: "not-ours" };
  if (!(await deps.hasher.verify(existing.passwordHash, password)))
    return { kind: "refused", reason: "other-password" };
  return { kind: "ready", accountId: existing.id, created: false };
}
