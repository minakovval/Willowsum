/**
 * Step-up (NFR-01@PoC FR 13; NFR-15@PoC FR 4): the current password typed right before a sensitive action. In this
 * release it is the only kind (no code by email, no passkey); its consumer is «clear all data». The password change is not one:
 * it takes the current password in its own request and no confirmation replaces it (ACC-05 FR 5). A confirmation works once, for the session and the action it was given for, for 5 minutes.
 */
export const STEP_UP_TTL_MS = 5 * 60_000;

/** The actions a confirmation can be given for (`password-change` stays given and stored as before, but the password change does not accept it). A confirmation names exactly one. */
export const STEP_UP_ACTIONS = ["password-change", "clear-data"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

export interface StepUpConfirmation {
  readonly sessionId: string;
  readonly action: StepUpAction;
  readonly expiresAt: number;
  readonly usedAt: number | null;
}

/** May the confirmation authorise `use.action` in `use.sessionId` at `use.now`? Used, another session or action, or 5 min old → no. */
export function stepUpUsable(
  confirmation: StepUpConfirmation,
  use: { readonly sessionId: string; readonly action: StepUpAction; readonly now: number },
): boolean {
  return (
    confirmation.usedAt === null &&
    confirmation.sessionId === use.sessionId &&
    confirmation.action === use.action &&
    use.now < confirmation.expiresAt
  );
}
