import { shopKey } from "./known-shop-key.ts";
import { HAND_EXACT, HAND_SHOPS } from "./known-shops-hand.ts";
import directory from "./known-shops.json" with { type: "json" };

/**
 * BUD-14@main-flows: the directory of known shops built into the product — the generated file (`shops:update`,
 * name-suggestion-index) with the hand-kept list over it — and the look-up of a statement row in it. Pure: the names of
 * a space's merchants go nowhere. Bank categories and MCC come before it, the keywords after it
 * (`applyImportCategories`).
 */

interface Shop {
  /** The system category's key, or null: the name is known and gives nothing. */
  readonly key: string | null;
  /** Counts only as the whole merchant name. */
  readonly exact: boolean;
}

function buildIndex(): ReadonlyMap<string, Shop> {
  const exact = new Set<string>([...directory.exact, ...HAND_EXACT.map(shopKey)]);
  const index = new Map<string, Shop>();
  const add = (name: string, key: string | null) => index.set(name, { key, exact: exact.has(name) });
  for (const [key, names] of Object.entries(directory.categories)) for (const name of names) add(name, key);
  for (const name of directory.none) add(name, null);
  for (const [key, names] of HAND_SHOPS) for (const name of names) add(shopKey(name), key);
  return index;
}

const INDEX = buildIndex();
const MAX_WORDS = Math.max(...[...INDEX.keys()].map((name) => name.split(" ").length));

/**
 * The category key of the known shop a row of expense names, or null. `texts` are the ways the merchant's name is
 * read, the cleaned one first (the raw text keeps a number that belongs to a name, «Аптека 911»). A name matches a text
 * that equals it or starts with it as whole words, the longest name winning; the first text that holds a known name
 * decides. The amount is a decimal string: only its sign is read.
 */
export function keyOfKnownShop(
  texts: string | readonly (string | null | undefined)[] | null,
  amount: string,
): string | null {
  if (!/^-.*[1-9]/u.test(amount.trim())) return null;
  for (const text of typeof texts === "string" ? [texts] : (texts ?? [])) {
    if (!text) continue;
    const words = shopKey(text).split(" ");
    for (let n = Math.min(words.length, MAX_WORDS); n > 0; n--) {
      const shop = INDEX.get(words.slice(0, n).join(" "));
      if (shop && (!shop.exact || n === words.length)) return shop.key;
    }
  }
  return null;
}
