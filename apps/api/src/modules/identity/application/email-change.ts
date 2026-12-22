import type { MailMessage } from "../../../platform/adapters/mail/index.ts";
import {
  CONFIRMATION_TTL_MS,
  emailChangeConfirmationLetter,
  emailChangedLetter,
  emailConfirmLink,
  emailSchema,
  emailTakenLetter,
  MAIL_WINDOW_MS,
  mailWaitS,
  normalizeEmail,
  passwordResetLink,
} from "../domain/index.ts";
import { checkSession, idleLimitOf, mailLimit } from "./accounts.ts";
import type { IdentityDeps, IdentityTx } from "./ports.ts";
import { verifyCurrentPassword, type NoSession } from "./profile.ts";

/**
 * The email change of ACC-05@accounts (FR 4; NFR-01@accounts FR 12): asked in the profile with the current
 * password, made by the link sent to the new address. The old address is told; the 72 h cancellation (FR 5) is not
 * built yet, so the flag `identity.email-change` stays off.
 *
 * Nothing tells the requester whether the new address belongs to someone: the request answers the same, stores the
 * same row and locks the same rows; only the letter differs. Whether the address is free is decided again when the
 * link is opened. Lock order: the sign-in guard, the account, its sessions, the request.
 */

export type RequestEmailChangeResult =
  | { readonly kind: "check-new-mailbox" }
  | { readonly kind: "invalid-email" }
  | { readonly kind: "same-email" }
  | { readonly kind: "wrong-password" }
  | { readonly kind: "locked"; readonly retryAfterS: number; readonly sessionEnded: boolean }
  | { readonly kind: "too-many"; readonly retryAfterS: number }
  | NoSession;

/** «Надіслати посилання» (AC5, AC6, AC11, AC14, AC15, EC2). */
export async function requestEmailChange(
  deps: IdentityDeps,
  token: string,
  input: { readonly email: string; readonly currentPassword: string },
): Promise<RequestEmailChangeResult> {
  const idleMs = await idleLimitOf(deps, token, deps.now(), true);
  const first = await deps.store.transaction((tx) => checkSession(deps, tx, token, deps.now(), idleMs));
  if (first.kind !== "alive") return first;
  // The person's own input only (AC6): nothing about other accounts, so no password is needed and no letter goes.
  const parsed = emailSchema.safeParse(input.email);
  if (!parsed.success) return { kind: "invalid-email" };
  const newNormalized = normalizeEmail(parsed.data);
  const currentNormalized = normalizeEmail(first.account.email);
  if (newNormalized === currentNormalized) return { kind: "same-email" };
  const key = deps.secrets.digest(currentNormalized);
  const confirmToken = deps.secrets.token();
  type Outcome =
    | RequestEmailChangeResult
    | { kind: "locked-now"; retryAfterS: number; letter: MailMessage }
    | { kind: "stored"; letter: MailMessage | null }
    | { kind: "address-changed" };
  const outcome = await deps.store.transaction(async (tx): Promise<Outcome> => {
    const guard = await tx.lockGuard(key);
    const account = await tx.findAccount(first.account.accountId, "update");
    const now = deps.now();
    const check = await checkSession(deps, tx, token, now, idleMs, true);
    if (check.kind !== "alive") return check;
    if (!account || check.account.accountId !== account.id) return { kind: "none" };
    // The address changed since the first read: the locked guard is the old address's, so nothing is counted on it.
    if (normalizeEmail(account.email) !== currentNormalized) return { kind: "address-changed" };
    const verdict = await verifyCurrentPassword(deps, tx, {
      guard,
      key,
      account,
      sessionId: check.session.id,
      now,
      password: input.currentPassword,
    });
    if (verdict.kind !== "ok") return verdict;
    // 1 request a minute, 5 an hour per account (the module's letter limit).
    const wait = mailWaitS(await tx.emailChangeTimes(account.id, now - MAIL_WINDOW_MS), now);
    if (wait > 0) return { kind: "too-many", retryAfterS: wait };
    // Only the latest link works.
    await tx.revokePendingEmailChanges(account.id, now);
    await tx.insertEmailChange({
      accountId: account.id,
      oldEmail: account.email,
      oldNormalized: normalizeEmail(account.email),
      newEmail: parsed.data,
      newNormalized,
      confirmDigest: deps.secrets.digest(confirmToken),
      confirmExpiresAt: now + CONFIRMATION_TTL_MS,
      now,
    });
    const holder = await tx.findAccountByEmail(newNormalized);
    const taken = holder !== null && holder.id !== account.id;
    const scope = taken ? "attempt-mail" : "confirmation-mail";
    const recipient = deps.secrets.digest(newNormalized);
    const limited = (await mailLimit(tx, scope, recipient, now)) > 0;
    // The family's list (ACC-01 FR 16) holds for a changed address too, or a change would get past it. The answer
    // is the same; nothing goes to the address.
    let letter: MailMessage | null = null;
    if (!limited && deps.signUpAllowed(newNormalized))
      letter = {
        to: taken ? holder!.email : parsed.data,
        ...(taken
          ? emailTakenLetter(holder!.displayName, passwordResetLink(deps.webOrigin))
          : emailChangeConfirmationLetter(
              account.displayName,
              emailConfirmLink(deps.webOrigin, confirmToken),
            )),
      };
    if (letter) await tx.addEvent(scope, recipient, now);
    return { kind: "stored", letter };
  });
  if (outcome.kind === "address-changed") return requestEmailChange(deps, token, input);
  if (outcome.kind === "locked-now") {
    await deps.journal.record({
      kind: "sign-in-locked",
      accountId: first.account.accountId,
      reason: "step-up",
    });
    deps.sendLater(outcome.letter);
    return { kind: "locked", retryAfterS: outcome.retryAfterS, sessionEnded: true };
  }
  if (outcome.kind !== "stored") return outcome;
  if (outcome.letter) deps.sendLater(outcome.letter);
  return { kind: "check-new-mailbox" };
}

export type EmailLinkResult = { readonly kind: "done" } | { readonly kind: "invalid" };

/** Two accounts reached for one address at once: the other one has it. Nothing of the transaction stayed. */
const addressTaken = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "23505";

/** Every letter and link that reached the address the account leaves must stop working. */
async function revokeAddressLinks(tx: IdentityTx, accountId: string, now: number): Promise<void> {
  await tx.revokePasswordResets(accountId, now);
  await tx.revokeConfirmations(accountId, now);
  await tx.supersedeRegistrations(accountId, now);
  await tx.revokeNotMeLinks(accountId, now);
}

/** The link of the letter to the new address (AC10). The sessions go on. */
export async function confirmEmailChange(deps: IdentityDeps, token: string): Promise<EmailLinkResult> {
  const digest = deps.secrets.digest(token);
  let done;
  try {
    done = await deps.store.transaction(async (tx) => {
      const seen = await tx.findEmailChange(digest);
      if (!seen) return null;
      const account = await tx.findAccount(seen.accountId, "update");
      const change = await tx.findEmailChange(digest, true);
      const now = deps.now();
      if (!account || !change) return null;
      if (change.confirmedAt !== null || change.revokedAt !== null || change.confirmExpiresAt <= now)
        return null;
      if (normalizeEmail(account.email) !== change.oldNormalized) return null;
      // Decided again here: the address may have been taken since the request.
      const holder = await tx.findAccountByEmail(change.newNormalized);
      if ((holder !== null && holder.id !== account.id) || !deps.signUpAllowed(change.newNormalized)) {
        await tx.revokeEmailChange(change.id, now);
        return null;
      }
      await tx.setEmail(account.id, change.newEmail, change.newNormalized, now);
      await tx.markEmailChanged(change.id, now);
      await revokeAddressLinks(tx, account.id, now);
      return { account, change };
    });
  } catch (error) {
    if (!addressTaken(error)) throw error;
    // The rollback kept the request: end it here, or a link just called invalid could work later.
    await deps.store.transaction(async (tx) => {
      const change = await tx.findEmailChange(digest, true);
      if (change && change.confirmedAt === null) await tx.revokeEmailChange(change.id, deps.now());
    });
    done = null;
  }
  if (!done) return { kind: "invalid" };
  // First the letter: a failing audit must not leave the old address unaware (#225).
  deps.sendLater({ to: done.change.oldEmail, ...emailChangedLetter(done.account.displayName) });
  await deps.audit.emailChanged(done.account.id, done.change.oldEmail, done.change.newEmail);
  return { kind: "done" };
}
