/**
 * BUD-14@main-flows: names that give no category and stop a shorter one (and the keywords of the dictionary), spelled
 * as statements print them: app stores, marketplaces and universal stores sell everything. The names that do give a
 * category are the generated file and the keyword tables (dictionary.ts).
 */
export const BLOCKED_SHOPS: readonly string[] = [
  ...["apple com bill", "app store", "google play"],
  ...["amazon", "rozetka", "розетка", "prom", "prom ua", "olx", "aliexpress"],
  ...["аврора", "avrora", "el corte ingles", "costco"],
];

/** Blocked names that are ordinary words: only as the whole merchant name. */
export const BLOCKED_EXACT: readonly string[] = ["prom"];
