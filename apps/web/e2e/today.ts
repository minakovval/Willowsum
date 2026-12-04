/**
 * Mirrors the API's `SPACE_DEFAULT_TIME_ZONE` (household domain, `spaces.ts`); ARC-07 forbids a client importing API code.
 * `apps/web/src/space/e2e-world-today.test.ts` checks that the two agree.
 */
const SPACE_DEFAULT_TIME_ZONE_MIRROR = "UTC";

/**
 * Today's date of the e2e world, `YYYY-MM-DD`: the day the API counts for the space the world signs up
 * (`SPACE_DEFAULT_TIME_ZONE`, UTC; ARC-03@PoC FR 7), never a zone of the test's own — between 22:00 and 24:00 UTC
 * Europe/Kyiv is already on the next day (#1010).
 */
export const worldToday = (instant: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: SPACE_DEFAULT_TIME_ZONE_MIRROR }).format(instant);

/**
 * «Сьогодні» of the modules that still count the Kyiv day, `YYYY-MM-DD`: budget, accounts, cashflow, debt-payoff and
 * liabilities (`adapters/http/services.ts`, `deps.today`: «the profile's time zone is not known to this module yet»), unlike
 * the space's `today(space)` (goals, transactions). A spec whose periods or `firstPeriod` those modules judge takes its
 * day from here, never mixed with `worldToday` in one run (the last day of a month 22:00–24:00 UTC is already the 1st
 * there); drop it with the modules' switch to the space's day.
 */
export const budgetModuleToday = (instant: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(instant);
