// Application layer of identity: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export {
  changeEmail,
  confirmEmail,
  RESEND_AFTER_S,
  resendForLink,
  refreshSession,
  resendForRegistration,
  sessionAccount,
  sessionStatus,
  signIn,
  signOut,
  signOutOthers,
  signUp,
} from "./accounts.ts";
export { dailyCleanup, endAllSessions, DEADLOCK_RETRIES, DELETE_BATCH } from "./maintenance.ts";
export { journaledStore } from "./journal.ts";
export { ensureSmokeAccount } from "./smoke-account.ts";
export type { SmokeAccountDeps, SmokeAccountResult, SmokeAccountTx } from "./smoke-account.ts";
export type { DailyCleanupReport } from "./maintenance.ts";
export { confirmNotMe, notMeLinkState } from "./not-me.ts";
export type { ConfirmNotMeResult, NotMeLinkState } from "./not-me.ts";
export { completePasswordReset, passwordResetState, requestPasswordReset } from "./password-reset.ts";
export { changePassword, confirmStepUp, profileOf, updateProfile, spendStepUpToken } from "./profile.ts";
export type { ChangePasswordResult, NoSession, Profile, StepUpResult, SpendStepUpResult } from "./profile.ts";
export type { CompleteResetResult, ResetLinkState } from "./password-reset.ts";
export type {
  ConfirmResult,
  RefreshResult,
  ResendResult,
  SessionAccount,
  SessionCheck,
  SignInResult,
  SignUpResult,
} from "./accounts.ts";
export type * from "./ports.ts";
export type { NewPasswordRefusal } from "./new-password.ts";
export { cancelEmailChange, confirmEmailChange, requestEmailChange } from "./email-change.ts";
export type { EmailLinkResult, RequestEmailChangeResult } from "./email-change.ts";
