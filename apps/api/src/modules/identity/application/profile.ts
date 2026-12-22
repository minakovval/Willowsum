import {
  afterFailure,
  normalizeEmail,
  normalizePassword,
  passwordChangedInProfileLetter,
  passwordResetLink,
  secondsUntil,
  SIGN_IN_FAILURE_WINDOW_MS,
  signInGate,
  STEP_UP_TTL_MS,
  stepUpLockedLetter,
  stepUpUsable,
  type SessionEndShown,
  type SignInGuard,
  type StepUpAction,
} from "../domain/index.ts";
import { newPasswordRefusal, type NewPasswordRefusal } from "./new-password.ts";
import type { MailMessage } from "../../../platform/adapters/mail/index.ts";
import { checkSession, idleLimitOf } from "./accounts.ts";
import type { AccountRow, IdentityDeps, IdentityTx } from "./ports.ts";

/**
 * The profile and the password change of ACC-05@PoC part a (FR 1, 3, 4, 5; NFR-01@PoC FR 12, 13; NFR-15@PoC FR 4).
 * Every use case acts on the account of the session cookie only: no route takes an account id, so another person's
 * profile can be neither read nor changed. The email change is in email-change.ts.
 *
 * Step-up is the current password typed right before the action: a one-time confirmation for the session and the
 * action, valid 5 min (STEP_UP_TTL_MS). A wrong password counts with the failed sign-ins of the account's address
 * (5 in 15 min); the one that reaches the limit locks sign-in as a failed sign-in would, ends this session and
 * sends a security letter. Lock order as in sign-in, reset and «Це був не я»: the sign-in guard, then the account,
 * then its sessions, then a link or a confirmation.
 */

/** A session that is not alive: the routes answer 401 SESSION_ENDED (with the reason) or UNAUTHENTICATED. */
export type NoSession =
  { readonly kind: "ended"; readonly reason: SessionEndShown } | { readonly kind: "none" };

export interface Profile {
  readonly name: string;
  readonly email: string;
  readonly locale: string | null;
  readonly timeZone: string | null;
  /** The new address that waits for its confirmation link to be opened (ACC-05 FR 4), or null. */
  readonly pendingEmail: string | null;
}

/** «Профіль» (ACC-05 FR 1): name and email (read only), the format and time zone taken at sign-up. */
export async function profileOf(
  deps: IdentityDeps,
  token: string,
): Promise<{ readonly kind: "profile"; readonly profile: Profile } | NoSession> {
  const now = deps.now();
  const idleMs = await idleLimitOf(deps, token, now);
  return deps.store.transaction(async (tx) => {
    const check = await checkSession(deps, tx, token, now, idleMs);
    if (check.kind !== "alive") return check;
    const account = await tx.findAccount(check.account.accountId);
    if (!account) return { kind: "none" } as const;
    return {
      kind: "profile",
      profile: {
        name: account.displayName,
        email: account.email,
        locale: account.locale,
        timeZone: account.timeZone,
        pendingEmail: await tx.pendingEmail(account.id, now),
      },
    } as const;
  });
}

/**
 * «Зберегти» on «Профіль» (ACC-05 FR 1, AC1): the new name of the session's account. Other tabs and devices read it
 * at their next load (FR 2). One audit entry per change, with the values masked.
 */
export async function updateProfile(
  deps: IdentityDeps,
  token: string,
  change: { readonly name: string },
): Promise<{ readonly kind: "profile"; readonly profile: Profile } | NoSession> {
  const now = deps.now();
  const idleMs = await idleLimitOf(deps, token, now);
  const result = await deps.store.transaction(async (tx) => {
    const check = await checkSession(deps, tx, token, now, idleMs);
    if (check.kind !== "alive") return check;
    const account = await tx.findAccount(check.account.accountId, "update");
    if (!account) return { kind: "none" } as const;
    const changed = account.displayName !== change.name;
    if (changed) await tx.setDisplayName(account.id, change.name, now);
    return {
      kind: "profile",
      changed,
      accountId: account.id,
      profile: {
        name: change.name,
        email: account.email,
        locale: account.locale,
        timeZone: account.timeZone,
        pendingEmail: await tx.pendingEmail(account.id, now),
      },
    } as const;
  });
  if (result.kind !== "profile") return result;
  if (result.changed) await deps.audit.displayNameChanged(result.accountId);
  return { kind: "profile", profile: result.profile };
}

export type Verdict =
  | { readonly kind: "ok" }
  | { readonly kind: "wrong-password" }
  | { readonly kind: "locked"; readonly retryAfterS: number; readonly sessionEnded: false }
  | { readonly kind: "locked-now"; readonly retryAfterS: number; readonly letter: MailMessage };

/**
 * The current password against the account's hash, inside the caller's transaction, with the guard of the account's
 * address already locked (step-up and the password change share it). While sign-in is locked the password is not
 * checked. A wrong one is a failed sign-in of the address (5 in 15 min); the one that reaches the limit locks
 * sign-in, ends the session `sessionId` and prepares the security letter (sent by the caller after the commit). A
 * right one clears the counter and the CAPTCHA mark, as a sign-in with it does.
 */
export async function verifyCurrentPassword(
  deps: IdentityDeps,
  tx: IdentityTx,
  a: {
    readonly guard: SignInGuard;
    readonly key: Buffer;
    readonly account: AccountRow;
    readonly sessionId: string;
    readonly now: number;
    readonly password: string;
  },
): Promise<Verdict> {
  const { guard, key, account, sessionId, now } = a;
  const gate = signInGate(guard, now);
  if (gate.kind === "locked") return { kind: "locked", retryAfterS: gate.retryAfterS, sessionEnded: false };
  if (!(await deps.hasher.verify(account.passwordHash, normalizePassword(a.password)))) {
    await tx.addEvent("sign-in-failure", key, now);
    const failures = (await tx.eventTimes("sign-in-failure", key, now - SIGN_IN_FAILURE_WINDOW_MS)).length;
    const lock = afterFailure(failures, now);
    if (!lock) return { kind: "wrong-password" };
    await tx.setGuard(key, lock, now);
    await tx.clearEvents("sign-in-failure", key);
    await tx.endSession(sessionId, now, "step-up-locked");
    return {
      kind: "locked-now",
      retryAfterS: secondsUntil(lock.lockedUntil!, now),
      letter: {
        to: account.email,
        ...stepUpLockedLetter(account.displayName, passwordResetLink(deps.webOrigin)),
      },
    };
  }
  await tx.clearEvents("sign-in-failure", key);
  if (guard.captchaRequired) await tx.setGuard(key, { lockedUntil: null, captchaRequired: false }, now);
  return { kind: "ok" };
}

export type StepUpResult =
  | { readonly kind: "confirmed"; readonly stepUpToken: string; readonly expiresInS: number }
  /** The general «Пароль неправильний»: no hint, no count of attempts left. */
  | { readonly kind: "wrong-password" }
  /** Sign-in is locked: by this attempt (`sessionEnded`: this session ended, a letter went) or already before it. */
  | { readonly kind: "locked"; readonly retryAfterS: number; readonly sessionEnded: boolean }
  | NoSession;

/**
 * Step-up by the current password (NFR-01 FR 13, NFR-15 FR 4, AC2): a confirmation for `action` in this session.
 * While sign-in of the address is locked the password is not checked and the session stays: the lock was reached
 * elsewhere. The CAPTCHA mark of a lockout is not asked here (the session already passed sign-in).
 */
export async function confirmStepUp(
  deps: IdentityDeps,
  token: string,
  input: { readonly action: StepUpAction; readonly password: string },
): Promise<StepUpResult> {
  // The guard and the account are locked before the session, as a reset and «Це був не я» lock them: first find them.
  const idleMs = await idleLimitOf(deps, token, deps.now(), true);
  const first = await deps.store.transaction((tx) => checkSession(deps, tx, token, deps.now(), idleMs));
  if (first.kind !== "alive") return first;
  const addressSeen = normalizeEmail(first.account.email);
  const key = deps.secrets.digest(addressSeen);
  type Outcome =
    | StepUpResult
    | { kind: "locked-now"; retryAfterS: number; letter: MailMessage }
    | { kind: "address-changed" };
  const outcome = await deps.store.transaction(async (tx): Promise<Outcome> => {
    const guard = await tx.lockGuard(key);
    const account = await tx.findAccount(first.account.accountId, "share");
    const now = deps.now();
    const check = await checkSession(deps, tx, token, now, idleMs, true);
    if (check.kind !== "alive") return check;
    if (!account || check.account.accountId !== account.id) return { kind: "none" };
    // The address changed since the first read: the locked guard is the old address's, so nothing is counted on it.
    if (normalizeEmail(account.email) !== addressSeen) return { kind: "address-changed" };
    const verdict = await verifyCurrentPassword(deps, tx, {
      guard,
      key,
      account,
      sessionId: check.session.id,
      now,
      password: input.password,
    });
    if (verdict.kind !== "ok") return verdict;
    const stepUpToken = deps.secrets.token();
    await tx.insertStepUp({
      sessionId: check.session.id,
      action: input.action,
      tokenDigest: deps.secrets.digest(stepUpToken),
      now,
      expiresAt: now + STEP_UP_TTL_MS,
    });
    return { kind: "confirmed", stepUpToken, expiresInS: STEP_UP_TTL_MS / 1000 };
  });
  if (outcome.kind === "address-changed") return confirmStepUp(deps, token, input);
  if (outcome.kind !== "locked-now") return outcome;
  // After the commit: the letter and the journal's entry only for a lock that happened (#209).
  await deps.journal.record({
    kind: "sign-in-locked",
    accountId: first.account.accountId,
    reason: "step-up",
  });
  deps.sendLater(outcome.letter);
  return { kind: "locked", retryAfterS: outcome.retryAfterS, sessionEnded: true };
}

export type ChangePasswordResult =
  | { readonly kind: "changed" }
  /** The general «Пароль неправильний»: the current password is wrong; counted with the failed sign-ins. */
  | { readonly kind: "wrong-password" }
  /** Sign-in is locked: by this attempt (`sessionEnded`: this session ended, a letter went) or already before it. */
  | { readonly kind: "locked"; readonly retryAfterS: number; readonly sessionEnded: boolean }
  | NewPasswordRefusal
  | NoSession;

/**
 * The password change in the profile (ACC-05 FR 5, AC5, business rule; NFR-01 FR 12): the request carries the current
 * password typed in the same dialog; it is checked in the same transaction that stores the new one. An earlier
 * step-up confirmation does not replace it. A wrong current password counts with the failed sign-ins (5 in 15 min);
 * the one that reaches the limit changes nothing, ends this session, locks sign-in and sends a security letter.
 * On success every other session of the account ends at once (this one goes on), the account's reset links stop
 * working and a security letter goes to its address. The new password is hashed before the checks, so a wrong
 * current password costs the same time as a right one.
 */
export async function changePassword(
  deps: IdentityDeps,
  token: string,
  input: { readonly currentPassword: string; readonly password: string },
): Promise<ChangePasswordResult> {
  const idleMs = await idleLimitOf(deps, token, deps.now(), true);
  const first = await deps.store.transaction((tx) => checkSession(deps, tx, token, deps.now(), idleMs));
  if (first.kind !== "alive") return first;
  const addressSeen = normalizeEmail(first.account.email);
  const key = deps.secrets.digest(addressSeen);
  // NFR-01 FR 6: a refused new password changes nothing and the current one is not checked or counted.
  const refusal = await newPasswordRefusal(deps, input.password);
  if (refusal) return refusal;
  const passwordHash = await deps.hasher.hash(normalizePassword(input.password));
  type Outcome =
    | ChangePasswordResult
    | { kind: "locked-now"; retryAfterS: number; letter: MailMessage }
    | { kind: "done"; account: { id: string; email: string; displayName: string } }
    | { kind: "address-changed" };
  const outcome = await deps.store.transaction(async (tx): Promise<Outcome> => {
    // The guard, then the account, then its session, as sign-in, reset and «Це був не я» lock them.
    const guard = await tx.lockGuard(key);
    const account = await tx.findAccount(first.account.accountId, "update");
    const now = deps.now();
    const check = await checkSession(deps, tx, token, now, idleMs, true);
    if (check.kind !== "alive") return check;
    if (!account || check.account.accountId !== account.id) return { kind: "none" };
    // The address changed since the first read: the locked guard is the old address's, so nothing is counted on it.
    if (normalizeEmail(account.email) !== addressSeen) return { kind: "address-changed" };
    const verdict = await verifyCurrentPassword(deps, tx, {
      guard,
      key,
      account,
      sessionId: check.session.id,
      now,
      password: input.currentPassword,
    });
    if (verdict.kind !== "ok") return verdict;
    await tx.setPassword(account.id, passwordHash, now);
    await tx.revokePasswordResets(account.id, now);
    // A change of address that still waits was asked for under the old password: it goes with it.
    await tx.revokePendingEmailChanges(account.id, now);
    // ACC-04 FR 6, NFR-01 FR 12: every other session of the account ends now; this one goes on.
    await tx.endOtherSessions(account.id, check.session.id, now, "password-change");
    return { kind: "done", account };
  });
  if (outcome.kind === "address-changed") return changePassword(deps, token, input);
  if (outcome.kind === "locked-now") {
    await deps.journal.record({
      kind: "sign-in-locked",
      accountId: first.account.accountId,
      reason: "step-up",
    });
    deps.sendLater(outcome.letter);
    return { kind: "locked", retryAfterS: outcome.retryAfterS, sessionEnded: true };
  }
  if (outcome.kind !== "done") return outcome;
  await deps.audit.passwordChanged(outcome.account.id);
  // ACC-05 FR 5: the security letter; it links only to the reset page, never with a token.
  deps.sendLater({
    to: outcome.account.email,
    ...passwordChangedInProfileLetter(outcome.account.displayName, passwordResetLink(deps.webOrigin)),
  });
  return { kind: "changed" };
}

export type SpendStepUpResult =
  | { readonly kind: "used"; readonly accountId: string }
  /** No usable confirmation of this session for the action: missing, used, older than 5 min, or of another session or action. */
  | { readonly kind: "step-up-required" }
  | NoSession;

/**
 * Spends the session's step-up confirmation for `action` (NFR-01 FR 13): once, under the row lock, so two requests with
 * one confirmation make one action. The caller's own action runs after this returns `used`.
 */
export async function spendStepUpToken(
  deps: IdentityDeps,
  token: string,
  input: { readonly action: StepUpAction; readonly stepUpToken: string },
): Promise<SpendStepUpResult> {
  const digest = deps.secrets.digest(input.stepUpToken);
  const idleMs = await idleLimitOf(deps, token, deps.now(), true);
  return deps.store.transaction(async (tx): Promise<SpendStepUpResult> => {
    const now = deps.now();
    const check = await checkSession(deps, tx, token, now, idleMs, true);
    if (check.kind !== "alive") return check;
    const confirmation = await tx.findStepUp(digest, true);
    if (
      !confirmation ||
      !stepUpUsable(confirmation, { sessionId: check.session.id, action: input.action, now })
    )
      return { kind: "step-up-required" };
    await tx.spendStepUpToken(confirmation.id, now);
    return { kind: "used", accountId: check.account.accountId };
  });
}
