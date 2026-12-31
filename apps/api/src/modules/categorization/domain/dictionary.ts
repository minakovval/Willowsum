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
 * Keywords of a merchant's name (the dictionary of FR 4 beside the codes), by category key: entries are split by «|»
 * and read by the same rule as the text (`wordsOf`), so «H&M» or «Нова» match as printed. An entry is one word or a
 * phrase of whole words, never a part of a word («Silpo» is not «Silpotech»); of the entries in a text the longest
 * phrase wins («Uber Eats» over «Uber»), then the earlier entry. A shop that sells everything (a marketplace, a variety
 * store, a big tech brand) is left out: the product does not guess.
 */
const KEYWORDS: readonly (readonly [string, string])[] = [
  [
    "groceries",
    `silpo|сільпо|atb|атб|novus|новус|супермаркет
    |varus|варус|auchan|ашан|metro cash|метро кеш|eko market|eco market|ekomarket|еко маркет|екомаркет
    |vostorg|восторг|kaufland|кауфланд
    |mercadona|меркадона|carrefour|карфур|lidl|лідл|alcampo|eroski|hipercor|supercor|ahorramas|bonpreu|aldi|condis
    |dia supermercado|supermercado dia|supermercados dia|supermercado consum|consum cooperativa`,
  ],
  ["pharmacy", "аптека|pharmacy|farmacia"],
  ["household-supplies", "watsons|ватсонс|eva beauty"],
  [
    "fuel",
    "okko|окко|wog|вог|азс|upg|socar|сокар|укрнафта|ukrnafta|repsol|cepsa|galp|petronor|ballenoil|plenoil|shell station|carrefour gasolinera",
  ],
  [
    "transport",
    "uber|убер|bolt|ubertrip|uklon|уклон|cabify|freenow|free now|renfe|metro de madrid|метрополітен|emt madrid|tmb barcelona|укрзалізниця|ukrzaliznytsia|flixbus|blablacar",
  ],
  [
    "food-delivery",
    "glovo|глово|glovoapp|wolt|uber eats|uber eat|ubereats|убер ітс|bolt food|boltfood|болт фуд|just eat|deliveroo",
  ],
  [
    "subscriptions",
    `netflix|spotify|youtube|youtubepremium|ютуб|icloud|google one|openai|chatgpt|amazon prime|prime video
    |disney plus|disneyplus|microsoft 365|office 365|hbo max|megogo|мегого|sweet tv|deezer|dropbox|adobe
    |claude ai|anthropic|notion labs`,
  ],
  [
    "mobile",
    "kyivstar|київстар|vodafone|водафон|lifecell|лайфселл|movistar|yoigo|pepephone|orange espana|orange espagne",
  ],
  [
    "cafes",
    `ресторан|кав'ярня|cafe|coffee|mcdonald's|mcdonalds|mc donald's|макдональдз|макдональдс|макдоналдз
    |kfc|кфс|starbucks|старбакс|burger king|бургер кінг|пузата хата|puzata hata|aroma kava|арома кава
    |domino's pizza|dominos pizza|telepizza|tim hortons`,
  ],
  [
    "utilities",
    "iberdrola|endesa|naturgy|aigues de barcelona|canal de isabel ii|yasno|дтек|dtek|нафтогаз|naftogaz|київводоканал",
  ],
  ["beauty", "sephora|сефора|druni"],
  ["clothing", "primark|h&m|nike|найк|adidas|адідас|bershka|uniqlo|lc waikiki|massimo dutti|zara com"],
  ["sport", "decathlon|декатлон|sport life|спортлайф|basic fit"],
  [
    "home",
    "ikea|ікеа|jysk|комфі|foxtrot|фокстрот|mediamarkt|media markt|leroy merlin|леруа мерлен|епіцентр|epicentr|epicentrk|zara home",
  ],
  [
    "travel",
    "booking com|airbnb|ryanair|wizz|wizzair|wizz air|easyjet|vueling|air europa|lufthansa|expedia|trip com",
  ],
  [
    "entertainment",
    "playstation|xbox|nintendo|steamgames|steam games|steam purchase|multiplex|мультиплекс|планета кіно|planeta kino|cinesa|yelmo cines|ticketmaster",
  ],
  // IMP-01 FR 17: the bank's own interest operation of a loan (or a card) — an expense in «Відсотки за кредитами».
  ["loan-interest", "відсотки|відсотків|interest"],
];

/**
 * Words that are also everyday words or people's names («Eva López», «orange juice»): they name the shop only when
 * they are the whole text apart from purely numeric words («DIA 3421»). Elsewhere only a phrase above matches them.
 */
const WHOLE_NAMES: readonly (readonly [string, string])[] = [
  ["groceries", "dia|consum|fora|фора"],
  ["household-supplies", "eva|єва|prostor|простор|rossmann"],
  ["mobile", "orange"],
  ["fuel", "shell|bp"],
  ["clothing", "zara|зара"],
  ["travel", "booking"],
  ["home", "comfy"],
  ["entertainment", "steam"],
  ["subscriptions", "disney|claude|notion|audible"],
];

/** The names of both tables as written: the directory of known shops must not give one of them another key. */
export const KEYWORD_ENTRIES: readonly string[] = [...KEYWORDS, ...WHOLE_NAMES].flatMap(([, names]) =>
  names.split("|").map((name) => name.trim()),
);

/** The category keys the names give: each must be in module categories' catalogue. */
export const KEYWORD_CATEGORY_KEYS: readonly string[] = [...KEYWORDS, ...WHOLE_NAMES].map(([key]) => key);

/** The words of a text as the dictionary compares them; «H&M» stays one word (the initials «H M» are not the shop). */
function wordsOf(text: string): string[] {
  return dictionaryText(text)
    .replace(/(?<![\p{L}\p{N}])h&m(?![\p{L}\p{N}])/gu, "handm")
    .split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w !== "");
}

/** Phrase (words joined by one space) to its key and its place in the table. */
function phrases(
  table: readonly (readonly [string, string])[],
): ReadonlyMap<string, { key: string; at: number }> {
  const out = new Map<string, { key: string; at: number }>();
  for (const [key, entries] of table)
    for (const entry of entries.split("|")) {
      const phrase = wordsOf(entry).join(" ");
      if (phrase !== "" && !out.has(phrase)) out.set(phrase, { key, at: out.size });
    }
  return out;
}

const PHRASES = phrases(KEYWORDS);
const WHOLE = phrases(WHOLE_NAMES);
const LONGEST_PHRASE = Math.max(...[...PHRASES.keys()].map((p) => p.split(" ").length));

/** The key of the interest of a loan: only a charge (a negative amount) is one; a credited interest is income. */
export const LOAN_INTEREST_KEY = "loan-interest";

/** The longest phrase of the table among the words (of equal ones the earlier entry), with its length. */
function longestPhrase(words: readonly string[]): { key: string; words: number } | null {
  for (let length = Math.min(LONGEST_PHRASE, words.length); length > 0; length--) {
    let found: { key: string; at: number } | undefined;
    for (let from = 0; from + length <= words.length; from++) {
      const match = PHRASES.get(words.slice(from, from + length).join(" "));
      if (match !== undefined && (found === undefined || match.at < found.at)) found = match;
    }
    if (found !== undefined) return { key: found.key, words: length };
  }
  return null;
}

/** How many words the longest keyword phrase of the text has; 0 — no phrase. */
export function keywordWords(text: string): number {
  return longestPhrase(wordsOf(text))?.words ?? 0;
}

/** BUD-01 FR 4: the system category key of a keyword of the merchant's text; null — none. */
export function keyOfKeyword(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const words = wordsOf(text);
  const whole = WHOLE.get(words.filter((w) => !/^\p{N}+$/u.test(w)).join(" "));
  if (whole !== undefined) return whole.key;
  return longestPhrase(words)?.key ?? null;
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
