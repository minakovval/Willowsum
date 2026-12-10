/**
 * The fictional answers of the API for the shots (S1): the page never reaches a real server. Every answer is a constant
 * here (no clock, no random): a person, a space and empty lists. Richer fictional data for a page is added to `ANSWERS`
 * by the PR that needs it; an address with no answer gets 404 `NOT_FOUND`, and the page shows its own error state.
 */
export const PERSON = { id: "00000000-0000-4000-8000-000000000001", name: "Олена Синтетична", email: "olena@example.test" };

const problem = (status, code) => ({ status, body: { type: "about:blank", title: code, status, code } });

/** `[method, pattern of the path, answer]`; the first match wins. */
export const ANSWERS = [
  ["GET", /^\/v1\/session$/, { status: 200, body: { account: PERSON, user: PERSON, expiresAt: "2026-12-10T21:00:00.000Z" } }],
  ["POST", /^\/v1\/session\/refresh$/, { status: 204 }],
  ["GET", /^\/v1\//, { status: 200, body: { items: [], data: [], total: 0, nextCursor: null } }],
];

/** The answer for a request; no match → 404. */
export function answerFor(method, pathname) {
  for (const [m, re, answer] of ANSWERS) if (m === method && re.test(pathname)) return answer;
  return problem(404, "NOT_FOUND");
}
