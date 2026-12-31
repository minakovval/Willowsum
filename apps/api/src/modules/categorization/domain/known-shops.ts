import { keyOfImportKeyword, keywordWords } from "./dictionary.ts";
import { shopKey } from "./known-shop-key.ts";
import { BLOCKED_EXACT, BLOCKED_SHOPS } from "./known-shops-hand.ts";
import directory from "./known-shops.json" with { type: "json" };

/**
 * BUD-14@main-flows: the directory of known shops built into the product — the generated file (`shops:update`,
 * name-suggestion-index) with the hand-kept blocked names over it — and the look-up of a statement row in it. Pure: the
 * names of a space's merchants go nowhere. Bank categories and MCC come before it (`applyImportCategories`).
 */

interface Shop {
  /** The system category's key, or null: the name is known and gives nothing. */
  readonly key: string | null;
  /** Counts only as the whole merchant name. */
  readonly exact: boolean;
}

function buildIndex(): ReadonlyMap<string, Shop> {
  const exact = new Set<string>([...directory.exact, ...BLOCKED_EXACT.map(shopKey)]);
  const index = new Map<string, Shop>();
  const add = (name: string, key: string | null) => index.set(name, { key, exact: exact.has(name) });
  for (const [key, names] of Object.entries(directory.categories)) for (const name of names) add(name, key);
  for (const name of directory.none) add(name, null);
  for (const name of BLOCKED_SHOPS) add(shopKey(name), null);
  return index;
}

const INDEX = buildIndex();
const MAX_WORDS = Math.max(...[...INDEX.keys()].map((name) => name.split(" ").length));
const DIGITS = /^\p{N}+$/u;

/**
 * What the directory says of a row of expense: the category key, null (a known name that gives nothing, keywords
 * included) or undefined (not in the directory, or a longer keyword phrase knows better: «Amazon Prime», «Carrefour
 * gasolinera»). `texts` are the ways the merchant's name is read, the cleaned one first (the raw text keeps a number
 * that belongs to a name, «Аптека 911»). A name matches a text that equals it, numbers aside, or starts with it as whole
 * words (never an `exact` name), the longest name winning; the first text that holds a known name decides. The amount is
 * a decimal string: only its sign is read.
 */
export function lookUpShop(
  texts: string | readonly (string | null | undefined)[] | null,
  amount: string,
): string | null | undefined {
  if (!/^-.*[1-9]/u.test(amount.trim())) return undefined;
  for (const text of typeof texts === "string" ? [texts] : (texts ?? [])) {
    if (!text) continue;
    const words = shopKey(text).split(" ");
    for (let n = Math.min(words.length, MAX_WORDS); n > 0; n--) {
      const shop = INDEX.get(words.slice(0, n).join(" "));
      if (shop && (!shop.exact || words.slice(n).every((word) => DIGITS.test(word))))
        return keywordWords(text) > n ? undefined : shop.key;
    }
  }
  return undefined;
}

/** The category key of the known shop a row of expense names, or null. */
export function keyOfKnownShop(
  texts: string | readonly (string | null | undefined)[] | null,
  amount: string,
): string | null {
  return lookUpShop(texts, amount) ?? null;
}

/**
 * The category key an imported row's merchant gives: the directory, then — unless it knows the name — the keywords.
 * `cleaned` is the merchant's cleaned name, `counterparty` the text as the bank wrote it.
 */
export function keyOfMerchant(
  cleaned: string | null | undefined,
  counterparty: string | null,
  amount: string,
  loanAccount: boolean,
): string | null {
  if (counterparty === null) return null;
  const shop = lookUpShop([cleaned, counterparty], amount);
  return shop === undefined ? keyOfImportKeyword(counterparty, amount, loanAccount) : shop;
}
