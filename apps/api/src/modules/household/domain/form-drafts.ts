// Server drafts of unsaved forms (ACC-04@accounts FR 3): which forms may have one, and the limits of one.

/**
 * The forms whose draft the server takes: `true` — a form of one record, named `<form>:<record id>`; `false` — a form
 * without one. An allowlist: no sign-in or security form (password, email, step-up, «clear all data», «Це був не я») is
 * on it, so nothing typed there is ever stored. A new form is added here by the screen that saves it.
 */
export const DRAFT_FORMS: ReadonlyMap<string, boolean> = new Map([
  ["transaction.new", false],
  ["transaction.edit", true],
  ["transaction.split", true],
  ["account.new", false],
  ["account.edit", true],
  ["account.balance", true],
  ["category.new", false],
  ["category.edit", true],
  ["rule.new", false],
  ["rule.edit", true],
  ["budget.edit", false],
  ["goal.new", false],
  ["goal.edit", true],
  ["recurring.new", false],
  ["recurring.edit", true],
  ["space.settings", false],
]);

/** The deepest nesting of a payload: a form is flat or nearly so, and serialising a very deep one would overflow. */
export const DRAFT_PAYLOAD_MAX_DEPTH = 32;
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const RECORD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isDraftFormKey(key: string): boolean {
  const [form, id, ...rest] = key.split(":");
  const ofRecord = DRAFT_FORMS.get(form!);
  if (ofRecord === undefined || rest.length > 0) return false;
  return ofRecord ? id !== undefined && RECORD_ID_RE.test(id) : id === undefined;
}

/** The forms with an account number field; the accounts module refuses a full card number there (FIN-12). */
const ACCOUNT_NUMBER_FORMS: ReadonlySet<string> = new Set(["account.new", "account.edit"]);

/** A payment card number as `parseAccountNumber` (accounts) recognises one: 13–19 digits that pass the Luhn check. */
function isCardNumber(text: string): boolean {
  const digits = text.replace(/[\s-]/gu, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((total, digit, i) => {
    const n = Number(digit) * (i % 2 === 1 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}

/** A JSON number is tested as its text: the server takes any JSON object, not only what the form sends. */
function someText(value: unknown, test: (text: string) => boolean): boolean {
  if (typeof value === "string" || typeof value === "number") return test(String(value));
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some((v) => someText(v, test));
}

/** A full card number is never stored (FIN-12 FR 4), so an account form's draft may not hold one either. */
export function draftHasCardNumber(formKey: string, payload: Readonly<Record<string, unknown>>): boolean {
  return ACCOUNT_NUMBER_FORMS.has(formKey.split(":")[0]!) && someText(payload, isCardNumber);
}

function depthWithin(value: unknown, left: number): boolean {
  if (typeof value !== "object" || value === null) return true;
  return left > 0 && Object.values(value).every((v) => depthWithin(v, left - 1));
}

/** Checked before the payload is serialised. */
export function draftDepthAllowed(payload: Readonly<Record<string, unknown>>): boolean {
  return depthWithin(payload, DRAFT_PAYLOAD_MAX_DEPTH);
}
