import { spaceDefaultToday } from "../../api/src/modules/household/domain/spaces.ts";

/**
 * Today's date of the e2e world, `YYYY-MM-DD`: the day the API counts for the space the world signs up
 * (`SPACE_DEFAULT_TIME_ZONE`, UTC; ARC-03@PoC FR 7), never a zone of the test's own — between 22:00 and 24:00 UTC
 * Europe/Kyiv is already on the next day (#1010).
 */
export const worldToday = (instant: Date = new Date()): string => spaceDefaultToday(instant);

/**
 * «Сьогодні» of the budget module's period comparison, `YYYY-MM-DD`: that module still counts the Kyiv day
 * (`budget/adapters/http/services.ts`, `deps.today`: «the profile's time zone is not known to this module yet»), unlike the
 * space's `today(space)`. Only a test that reads the budget's own window uses it; drop it with the module's switch to
 * the space's day.
 */
export const budgetModuleToday = (instant: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(instant);
