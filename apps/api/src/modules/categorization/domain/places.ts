import { keyOfBankCategory, keyOfMcc } from "./dictionary.ts";
import { shopKey } from "./known-shop-key.ts";
import { keyOfMerchant, lookUpShop } from "./known-shops.ts";
import { NEVER_NAMES, PLAIN_PHRASES } from "./known-shops-hand.ts";

/**
 * BUD-14@main-flows FR 11: what module categorization asks of the base of places (tools/places), the last source of an
 * imported expense's category, and how it reads the answer. Pure.
 */

/** The product's own list: a currency → the countries (ISO 3166-1) that pay in it; one not listed names no country. */
const PAYING = Object.fromEntries(
  `EUR:AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK AD MC SM VA ME XK AX BL GF GP MF MQ PM RE TF YT
USD:US AS BQ EC FM GU IO MH MP PA PR PW SV TC TL UM VG VI
GBP:GB GG IM JE|CHF:CH LI|DKK:DK FO GL|NOK:NO SJ|SEK:SE|PLN:PL|CZK:CZ|HUF:HU|RON:RO|MDL:MD|UAH:UA|GEL:GE|AMD:AM|AZN:AZ
ALL:AL|BAM:BA|MKD:MK|RSD:RS|ISK:IS|TRY:TR|ILS:IL PS|JOD:JO|AED:AE|SAR:SA|QAR:QA|KWD:KW|BHD:BH|OMR:OM|EGP:EG|MAD:MA EH
TND:TN|DZD:DZ|ZAR:ZA LS NA SZ|KES:KE|TZS:TZ|UGX:UG|NGN:NG|GHS:GH|MUR:MU|XOF:BF BJ CI GW ML NE SN TG|XAF:CF CG CM GA GQ TD
XCD:AG AI DM GD KN LC MS VC|XPF:NC PF WF|CAD:CA|MXN:MX|BRL:BR|ARS:AR|CLP:CL|COP:CO|PEN:PE|UYU:UY|PYG:PY|BOB:BO
DOP:DO|CRC:CR|GTQ:GT|JMD:JM|CUP:CU|AUD:AU CC CX KI NF NR TV|NZD:NZ CK NU PN TK|JPY:JP|CNY:CN|HKD:HK|MOP:MO|TWD:TW
KRW:KR|SGD:SG BN|MYR:MY|THB:TH|VND:VN|IDR:ID|PHP:PH|KHR:KH|LAK:LA|MNT:MN|INR:IN BT|LKR:LK|NPR:NP|PKR:PK|BDT:BD|MVR:MV
KZT:KZ|KGS:KG|UZS:UZ|TJS:TJ`
    .split(/\||\n/u)
    .map((line) => [line.slice(0, 3), line.slice(4).split(" ")]),
) as Readonly<Record<string, readonly string[]>>;

/** Every country of the list above. */
export const PAYING_COUNTRIES: ReadonlySet<string> = new Set(Object.values(PAYING).flat());

export const countriesOfCurrency = (currency: string): readonly string[] => PAYING[currency] ?? [];

/** Generic words, everyday phrases and people's names of the directory: never looked up. */
const GENERIC = new Set([...NEVER_NAMES, ...PLAIN_PHRASES].map(shopKey));

/** MCC of money sent or taken in cash: the text is a person or a bank, not a place of a purchase. */
export const MONEY_MOVED = new Set(["4829", "6010", "6011", "6012", "6051", "6536", "6537", "6538", "6540"]);

/**
 * The names of a row to ask the base for, the cleaned one first; none when the directory or the keywords speak for the
 * row (a name the directory knows and gives nothing included), when its MCC or bank category names a category (the
 * space may have none such any more: the base does not stand in), when it moves money, is not an expense or when a name
 * is generic.
 */
export function namesForPlaces(
  cleaned: string | null | undefined,
  counterparty: string | null,
  amount: string,
  loanAccount: boolean,
  { mcc, bankCategory }: { readonly mcc?: string | null; readonly bankCategory?: string | null } = {},
): readonly string[] {
  if (counterparty === null || !/^-.*[1-9]/u.test(amount.trim())) return [];
  if (MONEY_MOVED.has(mcc ?? "") || keyOfMcc(mcc) !== null) return [];
  if (keyOfBankCategory(bankCategory ?? null) !== null) return [];
  if (lookUpShop([cleaned, counterparty], amount) === null) return [];
  if (keyOfMerchant(cleaned, counterparty, amount, loanAccount) !== null) return [];
  const names = byShopKey([cleaned ?? "", counterparty]);
  return names.some((name) => GENERIC.has(shopKey(name))) ? [] : names;
}

/** The names the base tells apart: the first of those with an equal key («KOSZYK», «Koszyk»), none with an empty one. */
export const byShopKey = (names: readonly string[]): readonly string[] => {
  const keys = names.map(shopKey);
  return names.filter((_, i) => keys[i] !== "" && keys.indexOf(keys[i]!) === i);
};

/** The category every place of the name has, or null: several categories, or one not named, decide nothing. */
export function keyOfPlaces(categories: readonly string[]): string | null {
  const [first, ...rest] = categories;
  return first !== undefined && first !== "other" && rest.every((key) => key === first) ? first : null;
}
