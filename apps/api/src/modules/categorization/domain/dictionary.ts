/**
 * The built-in dictionary of BUD-01@PoC FR 4 («вбудований словник ключових слів і кодів MCC») and the bank's own category
 * (AC1, AC9–AC11): pure tables from a code or a text to the stable key of a system category (module categories'
 * catalogue; keys are never renamed). No I/O, no guessing beyond the tables: what is not listed is «Без категорії».
 */

/** A label without case, diacritics, apostrophe variants and extra spaces (the same text compares equal). */
export function dictionaryText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .replace(/[’ʼ‘`´]/gu, "'")
    .toLocaleLowerCase("uk")
    .trim()
    .replace(/\s+/gu, " ");
}

/** Merchant category codes (ISO 18245) as ranges `[from, to, key]`; the first range that holds the code decides. */
const MCC_RANGES: readonly (readonly [number, number, string])[] = [
  [5411, 5412, "groceries"],
  [5422, 5422, "groceries"],
  [5441, 5441, "groceries"],
  [5451, 5451, "groceries"],
  [5462, 5462, "groceries"],
  [5499, 5499, "groceries"],
  [5811, 5814, "cafes"],
  [5912, 5912, "pharmacy"],
  [4111, 4112, "transport"],
  [4121, 4121, "transport"],
  [4131, 4131, "transport"],
  [4784, 4784, "parking-roads"],
  [7523, 7523, "parking-roads"],
  [5541, 5542, "fuel"],
  [5983, 5983, "fuel"],
  [7512, 7512, "travel"],
  [7531, 7549, "car-service"],
  [5511, 5599, "car-service"],
  [4814, 4814, "mobile"],
  [4900, 4900, "utilities"],
  [4899, 4899, "subscriptions"],
  [5815, 5818, "subscriptions"],
  [4722, 4722, "travel"],
  [3000, 3299, "travel"],
  [4511, 4511, "travel"],
  [7011, 7011, "travel"],
  [3500, 3999, "travel"],
  [8011, 8099, "healthcare"],
  [8062, 8062, "healthcare"],
  [7230, 7299, "beauty"],
  [7941, 7941, "sport"],
  [7997, 7997, "sport"],
  [5941, 5941, "sport"],
  [7832, 7832, "entertainment"],
  [7922, 7922, "entertainment"],
  [7993, 7996, "entertainment"],
  [7999, 7999, "entertainment"],
  [8211, 8299, "education"],
  [5611, 5699, "clothing"],
  [5137, 5139, "clothing"],
  [5945, 5945, "children"],
  [5995, 5995, "pets"],
  [742, 742, "pets"],
  [5942, 5943, "hobbies"],
  [5947, 5947, "gifts"],
  [8398, 8398, "charity"],
  [9311, 9311, "taxes"],
  [9222, 9222, "fines"],
  [6012, 6012, "bank-fees"],
  [5200, 5251, "home"],
  [5712, 5722, "home"],
  [1520, 1799, "repairs"],
  [5039, 5072, "repairs"],
  // Single codes added by their ISO 18245 meaning (IMP-08, owner 2026-12-30).
  [4812, 4812, "mobile"],
  [4816, 4816, "internet"],
  [4789, 4789, "transport"],
  [4119, 4119, "healthcare"],
  [5975, 5976, "healthcare"],
  [4411, 4411, "travel"],
  [4582, 4582, "travel"],
  [7519, 7519, "travel"],
  [7829, 7829, "entertainment"],
  [7841, 7841, "entertainment"],
  [7929, 7929, "entertainment"],
  [7932, 7933, "entertainment"],
  [7991, 7991, "entertainment"],
  [5940, 5940, "sport"],
  [7992, 7992, "sport"],
  [5977, 5977, "beauty"],
  [780, 780, "garden"],
  [5261, 5261, "garden"],
  [5733, 5733, "hobbies"],
  [5946, 5946, "hobbies"],
  [5949, 5949, "hobbies"],
  [5970, 5970, "hobbies"],
  [5992, 5992, "gifts"],
  [5122, 5122, "pharmacy"],
  [8351, 8351, "children"],
  [6513, 6513, "rent"],
  [7622, 7623, "repairs"],
  [7629, 7629, "repairs"],
  [7641, 7641, "repairs"],
];

/** BUD-01 FR 4: the system category key of a merchant category code (four digits); null — not in the dictionary. */
export function keyOfMcc(mcc: string | null | undefined): string | null {
  if (mcc === null || mcc === undefined || !/^\d{4}$/.test(mcc)) return null;
  const code = Number(mcc);
  for (const [from, to, key] of MCC_RANGES) if (code >= from && code <= to) return key;
  return null;
}

/**
 * The bank's own category as banks print it (AC9, AC10: «Супермаркети»), by the text of the label, to the key; the
 * names of the system categories themselves (Ukrainian, English) are included, so a bank that names the category the
 * same way maps to it. Compared with `dictionaryText`.
 */
const BANK_LABELS: Readonly<Record<string, string>> = {
  супермаркети: "groceries",
  продукти: "groceries",
  "продукти харчування": "groceries",
  groceries: "groceries",
  supermarkets: "groceries",
  "кафе і ресторани": "cafes",
  "кафе та ресторани": "cafes",
  ресторани: "cafes",
  кафе: "cafes",
  restaurants: "cafes",
  "restaurants and cafes": "cafes",
  "доставка їжі": "food-delivery",
  "food delivery": "food-delivery",
  транспорт: "transport",
  "громадський транспорт": "transport",
  transport: "transport",
  таксі: "transport",
  taxi: "transport",
  пальне: "fuel",
  азс: "fuel",
  fuel: "fuel",
  автомобіль: "car-service",
  авто: "car-service",
  "сервіс авто": "car-service",
  "паркування і дороги": "parking-roads",
  комуналка: "utilities",
  комунальні: "utilities",
  "комунальні послуги": "utilities",
  utilities: "utilities",
  оренда: "rent",
  rent: "rent",
  ремонт: "repairs",
  дім: "home",
  "дім і ремонт": "repairs",
  "зв'язок": "mobile",
  "мобільний зв'язок": "mobile",
  mobile: "mobile",
  інтернет: "internet",
  internet: "internet",
  підписки: "subscriptions",
  subscriptions: "subscriptions",
  аптека: "pharmacy",
  аптеки: "pharmacy",
  pharmacy: "pharmacy",
  "здоров'я": "healthcare",
  медицина: "healthcare",
  health: "healthcare",
  healthcare: "healthcare",
  спорт: "sport",
  sport: "sport",
  краса: "beauty",
  "краса і догляд": "beauty",
  beauty: "beauty",
  освіта: "education",
  education: "education",
  діти: "children",
  children: "children",
  одяг: "clothing",
  "одяг і взуття": "clothing",
  clothing: "clothing",
  "домашні тварини": "pets",
  тварини: "pets",
  pets: "pets",
  подарунки: "gifts",
  gifts: "gifts",
  благодійність: "charity",
  charity: "charity",
  розваги: "entertainment",
  entertainment: "entertainment",
  подорожі: "travel",
  travel: "travel",
  хобі: "hobbies",
  hobbies: "hobbies",
  податки: "taxes",
  taxes: "taxes",
  комісії: "bank-fees",
  "комісії банку": "bank-fees",
  fees: "bank-fees",
  штрафи: "fines",
  fines: "fines",
  зарплата: "salary",
  salary: "salary",
  кешбек: "cashback",
  cashback: "cashback",
};

/** BUD-01 FR 4, AC9, AC10: the system category key of the bank's own category label; null — none or not known. */
export function keyOfBankCategory(label: string | null | undefined): string | null {
  if (label === null || label === undefined) return null;
  const text = dictionaryText(label);
  return Object.hasOwn(BANK_LABELS, text) ? BANK_LABELS[text]! : null;
}

/**
 * Keywords of a merchant's name (the dictionary of FR 4 beside the codes): a word of the text decides, the first
 * entry that is in the text wins. Words, not substrings, so «Silpo» does not match «Silpotech».
 */
const KEYWORDS: readonly (readonly [string, string])[] = [
  ["silpo", "groceries"],
  ["сільпо", "groceries"],
  ["atb", "groceries"],
  ["атб", "groceries"],
  ["novus", "groceries"],
  ["новус", "groceries"],
  ["супермаркет", "groceries"],
  ["аптека", "pharmacy"],
  ["pharmacy", "pharmacy"],
  ["okko", "fuel"],
  ["wog", "fuel"],
  ["азс", "fuel"],
  ["uber", "transport"],
  ["bolt", "transport"],
  ["netflix", "subscriptions"],
  ["spotify", "subscriptions"],
  ["kyivstar", "mobile"],
  ["київстар", "mobile"],
  ["vodafone", "mobile"],
  ["lifecell", "mobile"],
  ["ресторан", "cafes"],
  ["кав'ярня", "cafes"],
  ["cafe", "cafes"],
  ["coffee", "cafes"],
  // IMP-01 FR 17: the bank's own interest operation of a loan (or a card) — an expense in «Відсотки за кредитами».
  ["відсотки", "loan-interest"],
  ["відсотків", "loan-interest"],
  ["interest", "loan-interest"],
];

/** The key of the interest of a loan: only a charge (a negative amount) is one; a credited interest is income. */
export const LOAN_INTEREST_KEY = "loan-interest";

/** BUD-01 FR 4: the system category key of a keyword of the merchant's text; null — none. */
export function keyOfKeyword(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const words = new Set(dictionaryText(text).split(/[^\p{L}\p{N}']+/u));
  for (const [word, key] of KEYWORDS) if (words.has(word)) return key;
  return null;
}

/**
 * IMP-01 FR 17: as `keyOfKeyword` for an imported row of the given signed amount and account — «відсотки» in the text
 * is loan interest only for a charge (a negative amount) on an account of the kind «Кредит»; elsewhere the keyword gives
 * none. Callers use this, never `keyOfKeyword`, for an imported row.
 */
export function keyOfImportKeyword(
  text: string | null | undefined,
  amount: string | null | undefined,
  loanAccount: boolean,
): string | null {
  const key = keyOfKeyword(text);
  return key === LOAN_INTEREST_KEY && !(loanAccount && (amount ?? "").trim().startsWith("-")) ? null : key;
}
