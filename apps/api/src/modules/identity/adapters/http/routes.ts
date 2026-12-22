import { z } from "zod";
import { clearedSessionCookie, sessionCookie } from "../../../../platform/http/cookies.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type PublicContext } from "../../../../platform/http/route.ts";
import {
  changeEmail,
  cancelEmailChange,
  changePassword,
  confirmEmailChange,
  requestEmailChange,
  completePasswordReset,
  confirmStepUp,
  confirmEmail,
  confirmNotMe,
  notMeLinkState,
  passwordResetState,
  profileOf,
  refreshSession,
  requestPasswordReset,
  resendForLink,
  resendForRegistration,
  sessionStatus,
  signIn,
  signOut,
  signOutOthers,
  signUp,
  updateProfile,
  type NoSession,
  type Profile,
  type NewPasswordRefusal,
  type ResendResult,
} from "../../application/index.ts";
import {
  DEVICE_BROWSERS,
  DEVICE_SYSTEMS,
  emailSchema,
  localeSchema,
  nameSchema,
  passwordSchema,
  STEP_UP_ACTIONS,
  timeZoneSchema,
  type SessionEndShown,
} from "../../domain/index.ts";
import { identityDeps } from "./services.ts";

/**
 * Identity's public routes (ACC-01@PoC part a; ADR-0009). They work before any session or space, so they are
 * public routes of the module. Before the body is read: the rate limit per client address (60/min, NFR-14), the
 * Origin of a write (NFR-15 FR 5), the module's kill switch and the flag `identity.sign-in` (on only at «all»). Answers
 * never tell whether an address has an account (NFR-15 FR 1, 2).
 */
const MODULE = "identity";
const FLAG = "identity.sign-in";
const PUBLIC =
  "Sign-up, email confirmation, sign-in and password reset work before a session or a space exists (ACC-01)";

/** The session cookie: `__Secure-session` on HTTPS (cookies.ts, NFR-15 FR 5). */
export const SESSION_COOKIE = "session";

/** An opaque token of identity: 32 random bytes, base64url. */
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const captchaToken = z.string().min(1).max(2048).optional();
const BODY_LIMIT = 8 * 1024;

const resendResponse = z.object({
  status: z.literal("sent"),
  /** Seconds until «Надіслати ще раз» may be used again (ACC-01 FR 15). */
  resendAfterS: z.number().int().min(0),
});

function resendAnswer(result: ResendResult): z.input<typeof resendResponse> {
  if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
  if (result.kind === "wait") throw new ApiProblem("RATE_LIMITED", { retryAfterS: result.retryAfterS });
  return { status: "sent", resendAfterS: result.resendAfterS };
}

/** «Try again» after the breached-password base gave no answer: its breaker stays open this long (ARC-05 FR 3). */
const PASSWORD_CHECK_RETRY_S = 60;

/** The answer to a new password that was not taken (NFR-01 FR 6); the same at sign-up, reset and change. */
function refusedNewPassword(refusal: NewPasswordRefusal): ApiProblem {
  return refusal.kind === "password-breached"
    ? new ApiProblem("PASSWORD_BREACHED")
    : new ApiProblem("PASSWORD_CHECK_UNAVAILABLE", { retryAfterS: PASSWORD_CHECK_RETRY_S });
}

export const signUpRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/registrations",
  operationId: "signUp",
  summary: "Sign up with name, email and password",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["CAPTCHA_REQUIRED", "PASSWORD_BREACHED", "PASSWORD_CHECK_UNAVAILABLE"],
  request: {
    body: z.object({
      name: nameSchema,
      email: emailSchema,
      password: passwordSchema,
      /** The CAPTCHA widget's token (ACC-01 FR 12). */
      captchaToken,
      /**
       * The browser's locale (`navigator.language`, BCP 47): the format of dates and numbers (ACC-05 FR 3). Kept in its
       * canonical form on a new account; ignored for an address that already has a confirmed one.
       */
      locale: localeSchema.optional(),
      /** The browser's IANA time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`; ACC-05 FR 3). */
      timeZone: timeZoneSchema.optional(),
    }),
  },
  response: {
    status: 200,
    description:
      "Always «check your email», whether the address already has an account or not (ACC-01 FR 8); no session is created",
    schema: z.object({
      status: z.literal("check-email"),
      /** Opaque token of this sign-up for «Надіслати ще раз» and «Змінити email» (ACC-01 FR 13). */
      registrationToken: token,
      resendAfterS: z.number().int().min(0),
    }),
  },
  handler: async ({ body }, ctx) => {
    const result = await signUp(identityDeps(ctx), {
      name: body.name,
      email: body.email,
      password: body.password,
      captchaToken: body.captchaToken,
      clientAddress: ctx.http.clientAddress,
      locale: body.locale,
      timeZone: body.timeZone,
    });
    if (result.kind === "too-many") throw new ApiProblem("RATE_LIMITED", { retryAfterS: result.retryAfterS });
    if (result.kind === "captcha") throw new ApiProblem("CAPTCHA_REQUIRED");
    if (result.kind !== "check-email") throw refusedNewPassword(result);
    return {
      status: "check-email" as const,
      registrationToken: result.registrationToken,
      resendAfterS: result.resendAfterS,
    };
  },
});

export const resendRegistrationRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/registrations/resend",
  operationId: "resendRegistrationEmail",
  summary: "Send the letter of a sign-up again («Надіслати ще раз»)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object({ registrationToken: token }) },
  response: {
    status: 200,
    description:
      "The letter is on its way; the same for a new and a taken address. 429 with Retry-After within 60 s of the last letter or after 5 in an hour",
    schema: resendResponse,
  },
  handler: async ({ body }, ctx) =>
    resendAnswer(await resendForRegistration(identityDeps(ctx), body.registrationToken)),
});

export const changeEmailRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/registrations/change-email",
  operationId: "changeRegistrationEmail",
  summary: "Leave the «check your email» screen to sign up with another address («Змінити email»)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object({ registrationToken: token }) },
  response: {
    status: 200,
    description:
      "This sign-up's token and its confirmation link no longer work; an existing account is never changed. The client returns to the filled-in sign-up form",
    schema: z.object({ status: z.literal("closed") }),
  },
  handler: async ({ body }, ctx) => {
    if (!(await changeEmail(identityDeps(ctx), body.registrationToken))) throw new ApiProblem("NOT_FOUND");
    return { status: "closed" as const };
  },
});

export const confirmEmailRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/email-confirmations",
  operationId: "confirmEmail",
  summary: "Confirm the email address with the token of a confirmation link",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object({ token }) },
  response: {
    status: 200,
    description:
      "confirmed; expired (screen «Посилання недійсне» with «Надіслати ще раз»); already-used (sign-in page); invalid. Never a session",
    schema: z.object({ result: z.enum(["confirmed", "expired", "already-used", "invalid"]) }),
  },
  handler: async ({ body }, ctx) => ({ result: await confirmEmail(identityDeps(ctx), body.token) }),
});

export const resendConfirmationRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/email-confirmations/resend",
  operationId: "resendConfirmationEmail",
  summary: "A new confirmation link instead of an expired one («Надіслати ще раз» on «Посилання недійсне»)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object({ token }) },
  response: {
    status: 200,
    description:
      "A new link is on its way and the old ones no longer work; 429 with Retry-After as for any resend",
    schema: resendResponse,
  },
  handler: async ({ body }, ctx) => resendAnswer(await resendForLink(identityDeps(ctx), body.token)),
});

export const signInRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/sessions",
  operationId: "signIn",
  summary: "Sign in with email and password",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["INVALID_CREDENTIALS", "CAPTCHA_REQUIRED", "SIGN_IN_LOCKED", "PASSWORD_RESET_REQUIRED"],
  request: {
    body: z.object({
      // Any text: a malformed address is just a wrong one (one answer, ACC-01 FR 9).
      email: z.string().min(1).max(320),
      password: z.string().min(1).max(1024),
      captchaToken,
    }),
  },
  response: {
    status: 200,
    description:
      "signed-in: the session cookie is set; a device (user agent) not in the account's sign-in history gets a security letter with «Це був не я» (not on the account's first sign-in). email-not-confirmed: no session; «Надіслати лист ще раз» uses registrationToken. 403 PASSWORD_RESET_REQUIRED: the right password, but «Це був не я» requires a new one first",
    schema: z.object({
      status: z.enum(["signed-in", "email-not-confirmed"]),
      /** Only with email-not-confirmed. */
      registrationToken: token.optional(),
      resendAfterS: z.number().int().min(0).optional(),
    }),
  },
  handler: async ({ body }, ctx) => {
    const result = await signIn(identityDeps(ctx), {
      email: body.email,
      password: body.password,
      captchaToken: body.captchaToken,
      userAgent: ctx.http.userAgent,
      clientAddress: ctx.http.clientAddress,
    });
    switch (result.kind) {
      case "invalid":
        throw new ApiProblem("INVALID_CREDENTIALS");
      case "password-reset-required":
        throw new ApiProblem("PASSWORD_RESET_REQUIRED");
      case "locked":
        throw new ApiProblem("SIGN_IN_LOCKED", { retryAfterS: result.retryAfterS });
      case "captcha":
        throw new ApiProblem("CAPTCHA_REQUIRED");
      case "email-not-confirmed":
        return {
          status: "email-not-confirmed" as const,
          registrationToken: result.registrationToken,
          resendAfterS: result.resendAfterS,
        };
      case "signed-in":
        ctx.http.setCookie(
          sessionCookie(
            SESSION_COOKIE,
            result.sessionToken,
            { https: ctx.http.https },
            { maxAgeS: result.maxAgeS },
          ),
        );
        return { status: "signed-in" as const };
    }
  },
});

/** 401 for a cookie whose session has ended: SESSION_ENDED with the reason; the cookie is removed (ACC-04@PoC). */
function sessionGone(
  ctx: PublicContext,
  check: { kind: "ended"; reason: SessionEndShown } | { kind: "none" },
): never {
  if (check.kind === "none") throw new ApiProblem("UNAUTHENTICATED");
  ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
  throw new ApiProblem("SESSION_ENDED", { extensions: { sessionEndReason: check.reason } });
}

export const currentSessionRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/session",
  operationId: "getSession",
  summary: "The signed-in account of this browser",
  access: { public: PUBLIC, flag: FLAG },
  problems: ["UNAUTHENTICATED", "SESSION_ENDED"],
  response: {
    status: 200,
    description:
      "The account of the session. Reading does not extend the session (only POST /v1/session/refresh does). 401 SESSION_ENDED with sessionEndReason when this browser's session has ended (its cookie is removed); 401 UNAUTHENTICATED without a session",
    schema: z.object({ name: z.string(), email: z.string() }),
  },
  handler: async (_input, ctx) => {
    const value = ctx.http.sessionCookie(SESSION_COOKIE);
    if (value === undefined) throw new ApiProblem("UNAUTHENTICATED");
    const check = await sessionStatus(identityDeps(ctx), value);
    if (check.kind !== "alive") sessionGone(ctx, check);
    return { name: check.account.name, email: check.account.email };
  },
});

export const refreshSessionRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/session/refresh",
  operationId: "refreshSession",
  summary: "A user action in this browser: extend the session and rotate its token",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["UNAUTHENTICATED", "SESSION_ENDED"],
  response: {
    status: 200,
    description:
      "The client sends it for user actions only (click, input, navigation; ACC-04 business rules), never for background requests. The idle deadline moves for every tab of the browser and the session cookie gets a new token (NFR-01 FR 12); the 12 h end never moves. A token replaced less than 30 s ago (another tab's request on its way) extends the session without a new token; one replaced earlier ends the session (401 SESSION_ENDED, ended-elsewhere)",
    schema: z.object({
      status: z.literal("active"),
      /**
       * Seconds without a user action after which the session ends: 15 min by default, 5–60 min by the space's setting,
       * the strictest of the user's spaces (ACC-04@accounts FR 7).
       */
      idleTimeoutS: z.number().int().min(1),
      /** Seconds until the absolute end of the session (12 h after sign-in). */
      expiresInS: z.number().int().min(1),
    }),
  },
  handler: async (_input, ctx) => {
    const value = ctx.http.sessionCookie(SESSION_COOKIE);
    if (value === undefined) throw new ApiProblem("UNAUTHENTICATED");
    const result = await refreshSession(identityDeps(ctx), value);
    if (result.kind !== "refreshed") sessionGone(ctx, result);
    if (result.sessionToken !== null)
      ctx.http.setCookie(
        sessionCookie(
          SESSION_COOKIE,
          result.sessionToken,
          { https: ctx.http.https },
          { maxAgeS: result.maxAgeS },
        ),
      );
    return {
      status: "active" as const,
      idleTimeoutS: result.idleTimeoutS,
      expiresInS: result.maxAgeS,
    };
  },
});

export const signOutRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/session",
  operationId: "signOut",
  summary: "Sign out of this browser",
  access: { public: PUBLIC, flag: FLAG },
  response: {
    status: 200,
    description: "The session has ended and its cookie is removed (also when there was none)",
    schema: z.object({ status: z.literal("signed-out") }),
  },
  handler: async (_input, ctx) => {
    const value = ctx.http.sessionCookie(SESSION_COOKIE);
    if (value !== undefined) await signOut(identityDeps(ctx), value);
    ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
    return { status: "signed-out" as const };
  },
});

export const requestPasswordResetRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/password-resets",
  operationId: "requestPasswordReset",
  summary: "Ask for a password reset link by email («Відновлення пароля»)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object({ email: emailSchema }) },
  response: {
    status: 200,
    description:
      "Always «if the account exists, we sent a letter» (ACC-01 FR 10, NFR-15 FR 1): the same answer and time for an address with and without an account. An account gets a link valid 60 min that revokes its earlier links, at most one letter per 60 s and 5 per hour",
    schema: z.object({ status: z.literal("requested") }),
  },
  handler: async ({ body }, ctx) => {
    requestPasswordReset(identityDeps(ctx), body.email);
    return { status: "requested" as const };
  },
});

export const checkPasswordResetRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/password-resets/check",
  operationId: "checkPasswordReset",
  summary: "Whether a password reset link can still be used (before the new-password form is shown)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["RESET_LINK_INVALID"],
  request: { body: z.object({ token }) },
  response: {
    status: 200,
    description:
      "valid: the form for the new password may be shown. 410 RESET_LINK_INVALID: «Посилання недійсне» (used, replaced, older than 60 min or unknown). Changes nothing",
    schema: z.object({ status: z.literal("valid") }),
  },
  handler: async ({ body }, ctx) => {
    if ((await passwordResetState(identityDeps(ctx), body.token)) !== "valid")
      throw new ApiProblem("RESET_LINK_INVALID");
    return { status: "valid" as const };
  },
});

export const completePasswordResetRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/password-resets/complete",
  operationId: "completePasswordReset",
  summary: "Set a new password with a password reset link",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["RESET_LINK_INVALID", "PASSWORD_BREACHED", "PASSWORD_CHECK_UNAVAILABLE"],
  request: {
    body: z.object({
      token,
      /** At least 12 characters, no composition rules (ACC-01 business rules). */
      password: passwordSchema,
    }),
  },
  response: {
    status: 200,
    description:
      "The password is changed, every session of the account has ended (this browser's cookie is removed too; no new session), the address counts as confirmed and a security notice is on its way. 410 RESET_LINK_INVALID when the link can no longer be used",
    schema: z.object({ status: z.literal("password-changed") }),
  },
  handler: async ({ body }, ctx) => {
    const result = await completePasswordReset(identityDeps(ctx), {
      token: body.token,
      password: body.password,
    });
    if (result.kind === "invalid") throw new ApiProblem("RESET_LINK_INVALID");
    if (result.kind !== "changed") throw refusedNewPassword(result);
    ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
    return { status: "password-changed" as const };
  },
});

export const checkNotMeLinkRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/not-me-links/check",
  operationId: "checkNotMeLink",
  summary: "What the «Це був не я» page shows before the confirmation",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["NOT_ME_LINK_INVALID"],
  request: { body: z.object({ token }) },
  response: {
    status: 200,
    description:
      "valid: the sign-in of the new-device letter (time, browser and system, masked client address) and the account's email; the page asks to confirm. 410 NOT_ME_LINK_INVALID: «Посилання недійсне» (used, older than 7 days or unknown). Changes nothing",
    schema: z.object({
      status: z.literal("valid"),
      email: z.string(),
      signedInAt: z.iso.datetime(),
      device: z.object({ browser: z.enum(DEVICE_BROWSERS), os: z.enum(DEVICE_SYSTEMS) }),
      /** E.g. `89.64.•••.12`; location comes with a GeoIP database (NFR-15 FR 29). */
      address: z.string(),
    }),
  },
  handler: async ({ body }, ctx) => {
    const state = await notMeLinkState(identityDeps(ctx), body.token);
    if (state.kind !== "valid") throw new ApiProblem("NOT_ME_LINK_INVALID");
    return {
      status: "valid" as const,
      email: state.email,
      signedInAt: new Date(state.signedInAt).toISOString(),
      device: state.device,
      address: state.addressMasked,
    };
  },
});

export const confirmNotMeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/not-me-links/confirm",
  operationId: "confirmNotMe",
  summary: "«Це був не я»: end every session and require a new password",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["NOT_ME_LINK_INVALID"],
  request: { body: z.object({ token }) },
  response: {
    status: 200,
    description:
      "Every session of the account has ended (this browser's cookie is removed too), every sign-in is refused until the password is changed, and a password reset link is on its way to the account's email. 410 NOT_ME_LINK_INVALID when the link was used, is older than 7 days or unknown",
    schema: z.object({ status: z.literal("secured") }),
  },
  handler: async ({ body }, ctx) => {
    if ((await confirmNotMe(identityDeps(ctx), body.token)).kind !== "secured")
      throw new ApiProblem("NOT_ME_LINK_INVALID");
    ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
    return { status: "secured" as const };
  },
});

/**
 * The profile and the password change (ACC-05@PoC part a). Public routes of identity like `GET /v1/session`: they act
 * on the account of the session cookie, which only identity can read, and take no account id. Behind the release flag
 * `identity.profile` (requires `identity.sign-in`).
 */
const PROFILE_FLAG = "identity.profile";
const PROFILE_PUBLIC =
  "The profile and the password change act on the session cookie's own account, which only identity reads (ACC-05)";
const SESSION_PROBLEMS = ["UNAUTHENTICATED", "SESSION_ENDED"] as const;

const profileSchema = z.object({
  name: z.string(),
  /** The sign-in address; changed only by `POST /v1/profile/email` and its letters (ACC-05 FR 4). */
  email: z.string(),
  /** The format of dates and numbers from the browser at sign-up (BCP 47), or null: then the browser's own. */
  locale: z.string().nullable(),
  /** The IANA time zone from the browser at sign-up, or null: then the browser's own. */
  timeZone: z.string().nullable(),
  /** The new address that waits for its confirmation link («Очікування підтвердження email»), or null. */
  pendingEmail: z.string().nullable(),
});

function sessionToken(ctx: PublicContext): string {
  const value = ctx.http.sessionCookie(SESSION_COOKIE);
  if (value === undefined) throw new ApiProblem("UNAUTHENTICATED");
  return value;
}

function profileAnswer(ctx: PublicContext, result: { kind: "profile"; profile: Profile } | NoSession) {
  if (result.kind !== "profile") sessionGone(ctx, result);
  return result.profile as z.input<typeof profileSchema>;
}

export const getProfileRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/profile",
  operationId: "getProfile",
  summary: "The profile of the signed-in account («Профіль»)",
  access: { public: PROFILE_PUBLIC, flag: PROFILE_FLAG },
  problems: [...SESSION_PROBLEMS],
  response: {
    status: 200,
    description:
      "Name, email, a waiting new address, the format and time zone taken from the browser at sign-up (ACC-05 FR 1, 3). Read at every load, never cached (FR 2). Reading does not extend the session",
    schema: profileSchema,
  },
  handler: async (_input, ctx) => profileAnswer(ctx, await profileOf(identityDeps(ctx), sessionToken(ctx))),
});

export const updateProfileRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/profile",
  operationId: "updateProfile",
  summary: "Save the profile («Зберегти»): the name",
  access: { public: PROFILE_PUBLIC, flag: PROFILE_FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: [...SESSION_PROBLEMS],
  request: {
    // Strict: a request that names the email (or anything else) is refused, never partly applied (ACC-05 FR 4, AC6).
    body: z.strictObject({ name: nameSchema }),
  },
  response: {
    status: 200,
    description:
      "The saved profile. Other tabs and devices show it at their next load or focus (ACC-05 FR 2). 400 VALIDATION_FAILED for an email or any other field: the email is changed by `POST /v1/profile/email` only",
    schema: profileSchema,
  },
  handler: async ({ body }, ctx) =>
    profileAnswer(ctx, await updateProfile(identityDeps(ctx), sessionToken(ctx), { name: body.name })),
});

export const signOutOthersRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/session/others",
  operationId: "signOutOtherSessions",
  summary: "Sign out of every other device («Вийти з усіх інших пристроїв»)",
  access: { public: PROFILE_PUBLIC, flag: PROFILE_FLAG },
  problems: [...SESSION_PROBLEMS],
  response: {
    status: 200,
    description:
      "Every session of the account but this one has ended (ACC-04 FR 1); their next request answers 401 SESSION_ENDED, ended-elsewhere. There is no list of sessions",
    schema: z.object({ status: z.literal("signed-out-others") }),
  },
  handler: async (_input, ctx) => {
    const result = await signOutOthers(identityDeps(ctx), sessionToken(ctx));
    if (result.kind !== "done") sessionGone(ctx, result);
    return { status: "signed-out-others" as const };
  },
});

export const stepUpRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/session/step-up",
  operationId: "confirmStepUp",
  summary: "Step-up: confirm a sensitive action with the current password",
  access: { public: PROFILE_PUBLIC, flag: PROFILE_FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: [...SESSION_PROBLEMS, "STEP_UP_PASSWORD_INVALID", "SIGN_IN_LOCKED"],
  request: {
    body: z.strictObject({
      /** The one action the confirmation is for (ACC-05 FR 5: the password change). */
      action: z.enum(STEP_UP_ACTIONS),
      password: z.string().min(1).max(1024),
    }),
  },
  response: {
    status: 200,
    description:
      "A one-time confirmation of this session for the action, valid 5 min; no code by email (NFR-01 FR 13). 403 STEP_UP_PASSWORD_INVALID: «Пароль неправильний», counted with the failed sign-ins (5 in 15 min). 429 SIGN_IN_LOCKED with Retry-After: sign-in is locked — when this attempt reached the limit, this session has ended (its cookie is removed), the next sign-in needs a CAPTCHA and a security letter is on its way",
    schema: z.object({
      stepUpToken: token,
      /** Seconds the confirmation stays valid (300). */
      expiresInS: z.number().int().min(1),
    }),
  },
  handler: async ({ body }, ctx) => {
    const result = await confirmStepUp(identityDeps(ctx), sessionToken(ctx), body);
    switch (result.kind) {
      case "confirmed":
        return { stepUpToken: result.stepUpToken, expiresInS: result.expiresInS };
      case "wrong-password":
        throw new ApiProblem("STEP_UP_PASSWORD_INVALID");
      case "locked":
        if (result.sessionEnded)
          ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
        throw new ApiProblem("SIGN_IN_LOCKED", { retryAfterS: result.retryAfterS });
      default:
        return sessionGone(ctx, result);
    }
  },
});

export const changePasswordRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/profile/password",
  operationId: "changePassword",
  summary: "Change the password in the profile (with the current password)",
  access: { public: PROFILE_PUBLIC, flag: PROFILE_FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: [
    ...SESSION_PROBLEMS,
    "STEP_UP_PASSWORD_INVALID",
    "SIGN_IN_LOCKED",
    "PASSWORD_BREACHED",
    "PASSWORD_CHECK_UNAVAILABLE",
  ],
  request: {
    body: z.strictObject({
      /** The new password: at least 12 characters, no composition rules (ACC-05 FR 5); 400 too_small otherwise. */
      password: passwordSchema,
      /**
       * The current password typed in the same dialog; an earlier step-up confirmation does not replace it. Optional
       * only in the contract (ARC-07 FR 3: a new required request field is not a compatible change); the handler
       * answers 400 VALIDATION_FAILED without it, before any hashing, guard lock or counting.
       */
      currentPassword: z.string().min(1).max(1024).optional(),
      /**
       * Deprecated (ARC-07 FR 3, 2026-12-10): the former step-up confirmation. Accepted and ignored — it never
       * authorises the change and never replaces `currentPassword`.
       */
      stepUpToken: token.optional().meta({ deprecated: true, "x-deprecated-since": "2026-12-10" }),
    }),
  },
  response: {
    status: 200,
    description:
      "The password is changed, every other session of the account has ended (this one goes on), earlier reset links no longer work and a security letter is on its way (ACC-05 FR 5, ACC-04 FR 6). 403 STEP_UP_PASSWORD_INVALID: «Пароль неправильний» (general, no hint), counted with the failed sign-ins (5 in 15 min), nothing changed. 429 SIGN_IN_LOCKED with Retry-After: sign-in is locked, nothing changed — when this attempt reached the limit, this session has ended (its cookie is removed), the next sign-in needs a CAPTCHA and a security letter is on its way",
    schema: z.object({ status: z.literal("password-changed") }),
  },
  handler: async ({ body }, ctx) => {
    if (body.currentPassword === undefined)
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: "currentPassword", issue: "invalid_type" }],
      });
    const result = await changePassword(identityDeps(ctx), sessionToken(ctx), {
      currentPassword: body.currentPassword,
      password: body.password,
    });
    switch (result.kind) {
      case "changed":
        return { status: "password-changed" as const };
      case "wrong-password":
        throw new ApiProblem("STEP_UP_PASSWORD_INVALID");
      case "locked":
        if (result.sessionEnded)
          ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
        throw new ApiProblem("SIGN_IN_LOCKED", { retryAfterS: result.retryAfterS });
      case "password-breached":
      case "password-check-unavailable":
        throw refusedNewPassword(result);
      default:
        return sessionGone(ctx, result);
    }
  },
});

const EMAIL_FLAG = "identity.email-change";
const EMAIL_LINK_PUBLIC =
  "The links of the email change are opened from a mailbox, on any device, without a session (ACC-05 FR 4, 5)";

export const requestEmailChangeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/profile/email",
  operationId: "requestEmailChange",
  summary: "Ask to change the email («Змінити email»), with the current password",
  access: { public: PROFILE_PUBLIC, flag: EMAIL_FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: [
    ...SESSION_PROBLEMS,
    "EMAIL_INVALID",
    "EMAIL_UNCHANGED",
    "STEP_UP_PASSWORD_INVALID",
    "SIGN_IN_LOCKED",
  ],
  request: {
    body: z.strictObject({
      /** The new address; checked by the use case, so its refusal has its own code (ACC-05 AC6). */
      email: z.string().max(1024),
      currentPassword: z.string().min(1).max(1024),
    }),
  },
  response: {
    status: 200,
    description:
      "«Перевірте нову скриньку»: the same whether the new address is free or belongs to another account; the change is made only by the link sent to it, valid 24 h, and until then sign-in uses the old address (ACC-05 FR 4). A new request ends the earlier link. 400 EMAIL_INVALID or EMAIL_UNCHANGED: nothing is sent. 403 STEP_UP_PASSWORD_INVALID and 429 SIGN_IN_LOCKED as at the password change. 429 RATE_LIMITED: 1 request a minute, 5 an hour",
    schema: z.object({ status: z.literal("check-new-mailbox") }),
  },
  handler: async ({ body }, ctx) => {
    const result = await requestEmailChange(identityDeps(ctx), sessionToken(ctx), {
      email: body.email,
      currentPassword: body.currentPassword,
    });
    switch (result.kind) {
      case "check-new-mailbox":
        return { status: "check-new-mailbox" as const };
      case "invalid-email":
        throw new ApiProblem("EMAIL_INVALID");
      case "same-email":
        throw new ApiProblem("EMAIL_UNCHANGED");
      case "wrong-password":
        throw new ApiProblem("STEP_UP_PASSWORD_INVALID");
      case "too-many":
        throw new ApiProblem("RATE_LIMITED", { retryAfterS: result.retryAfterS });
      case "locked":
        if (result.sessionEnded)
          ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
        throw new ApiProblem("SIGN_IN_LOCKED", { retryAfterS: result.retryAfterS });
      default:
        return sessionGone(ctx, result);
    }
  },
});

export const confirmEmailChangeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/email-changes/confirm",
  operationId: "confirmEmailChange",
  summary: "Make the email change with the link sent to the new address",
  access: { public: EMAIL_LINK_PUBLIC, flag: EMAIL_FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["EMAIL_LINK_INVALID"],
  request: { body: z.strictObject({ token }) },
  response: {
    status: 200,
    description:
      "The email is changed and the old address got the cancel link, valid 72 h. POST only: a mail scanner that fetches the link changes nothing. 410 EMAIL_LINK_INVALID: «Посилання недійсне» — used, replaced, cancelled, older than 24 h, unknown, or the address is no longer free",
    schema: z.object({ status: z.literal("email-changed") }),
  },
  handler: async ({ body }, ctx) => {
    const result = await confirmEmailChange(identityDeps(ctx), body.token);
    if (result.kind !== "done") throw new ApiProblem("EMAIL_LINK_INVALID");
    return { status: "email-changed" as const };
  },
});

export const cancelEmailChangeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/email-changes/cancel",
  operationId: "cancelEmailChange",
  summary: "Undo an email change with the link sent to the old address",
  // Not behind the email change's own flag: a cancel link already sent must work when the change is switched off.
  access: { public: EMAIL_LINK_PUBLIC, flag: FLAG },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["EMAIL_LINK_INVALID"],
  request: { body: z.strictObject({ token }) },
  response: {
    status: 200,
    description:
      "The old email is back, every session of the account has ended (this browser's cookie is removed), the next sign-in needs a new password, and its reset link is on its way to the old address (ACC-05 FR 5). 410 EMAIL_LINK_INVALID: «Посилання недійсне» — used, older than 72 h, ended by an earlier cancellation or unknown",
    schema: z.object({ status: z.literal("email-restored") }),
  },
  handler: async ({ body }, ctx) => {
    const result = await cancelEmailChange(identityDeps(ctx), body.token);
    if (result.kind !== "done") throw new ApiProblem("EMAIL_LINK_INVALID");
    ctx.http.setCookie(clearedSessionCookie(SESSION_COOKIE, { https: ctx.http.https }));
    return { status: "email-restored" as const };
  },
});

export const identityRoutes = [
  signUpRoute,
  resendRegistrationRoute,
  changeEmailRoute,
  confirmEmailRoute,
  resendConfirmationRoute,
  signInRoute,
  currentSessionRoute,
  refreshSessionRoute,
  signOutRoute,
  signOutOthersRoute,
  requestPasswordResetRoute,
  checkPasswordResetRoute,
  completePasswordResetRoute,
  checkNotMeLinkRoute,
  confirmNotMeRoute,
  getProfileRoute,
  updateProfileRoute,
  stepUpRoute,
  changePasswordRoute,
  requestEmailChangeRoute,
  confirmEmailChangeRoute,
  cancelEmailChangeRoute,
];
