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

/** The largest payload, in bytes of its JSON (UTF-8). */
export const DRAFT_PAYLOAD_MAX_BYTES = 32 * 1024;
/** The deepest nesting of a payload: a form is flat or nearly so, and serialising a very deep one would overflow. */
export const DRAFT_PAYLOAD_MAX_DEPTH = 32;
/** Drafts of one account in one space; the next one replaces the oldest. */
export const DRAFTS_MAX = 20;
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const RECORD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isDraftFormKey(key: string): boolean {
  const [form, id, ...rest] = key.split(":");
  const ofRecord = DRAFT_FORMS.get(form!);
  if (ofRecord === undefined || rest.length > 0) return false;
  return ofRecord ? id !== undefined && RECORD_ID_RE.test(id) : id === undefined;
}

function depthWithin(value: unknown, left: number): boolean {
  if (typeof value !== "object" || value === null) return true;
  return left > 0 && Object.values(value).every((v) => depthWithin(v, left - 1));
}

/** The payload's JSON, or null when it is too deep or too large. */
export function draftPayloadJson(payload: Readonly<Record<string, unknown>>): string | null {
  if (!depthWithin(payload, DRAFT_PAYLOAD_MAX_DEPTH)) return null;
  const json = JSON.stringify(payload);
  return Buffer.byteLength(json, "utf8") <= DRAFT_PAYLOAD_MAX_BYTES ? json : null;
}
