/**
 * The text of a response body for a «does not contain» leak check (#563).
 *
 * A problem body carries a random hex `supportId` (the trace id, 32 hex characters), which holds any short
 * number by chance (`"10"`, `"77"`, `"430"`): a check on the raw body fails at random (#557). This returns the
 * raw body with only that value blanked: every other byte stays as the server sent it (no re-serialising, so
 * a large number or an escape is not changed), and a `supportId` that is not 32 hex characters is kept, so a
 * value leaked into that field is still caught. A body that is not JSON is checked the same way.
 *
 * Use it in every leak check on a response body: `expect(leakText(res.body)).not.toContain(value)`; the rule
 * in tools/test-guards/leak-checks.mjs flags `expect(<response>.body).not.toContain(...)`.
 */
const RANDOM_SUPPORT_ID = /"supportId":"[0-9a-f]{32}"/g;

export function leakText(body: string): string {
  return body.replace(RANDOM_SUPPORT_ID, '"supportId":""');
}

/**
 * A pattern for «this number leaked» in a response body or a stored payload (flaky-tests register, #881).
 *
 * `not.toContain("500")` fails at random: a uuid, a hex trace id or the milliseconds of a timestamp hold any
 * short number by chance. This matches the whole number only: not glued to a letter, a digit or a dot before it,
 * nor to a dash that follows a letter or a digit (so not inside a uuid, a hex run, a date or `.500Z`; a minus sign
 * before the value, as in `"-500.00"`, still matches), and not followed by a letter, a digit or a dash. A
 * fraction is allowed after it (`500` matches `500`, `"500"` and `500.00`), so every real serialisation of the
 * value is still caught. Use: `expect(leakText(res.body)).not.toMatch(leakNumber("500", "498"))`.
 */
export function leakNumber(...values: string[]): RegExp {
  const alternatives = values.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![0-9A-Za-z._])(?<![0-9A-Za-z]-)(?:${alternatives})(?:\\.\\d+)?(?![0-9A-Za-z_-])`);
}
