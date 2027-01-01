// Data of currency names, signs and header words (ENG-05 FR 3) for the languages of phase 1 (Europe, USA, UK, Canada).
// A new name or language is a new entry here, not new code.

/** A name, lower case, that says one currency. */
export const CURRENCY_NAMES: Readonly<Record<string, readonly string[]>> = {
  EUR: ["euro", "euros", "євро", "евро", "ευρώ"],
  USD: [
    "us dollar",
    "us dollars",
    "u s dollar",
    "dollar américain",
    "dollars américains",
    "us dollar américain",
    "долар сша",
    "долари сша",
    "доларів сша",
    "dólar estadounidense",
    "dollaro statunitense",
  ],
  CAD: [
    "canadian dollar",
    "canadian dollars",
    "dollar canadien",
    "dollars canadiens",
    "канадський долар",
    "канадських доларів",
  ],
  AUD: ["australian dollar", "australian dollars", "australischer dollar"],
  GBP: [
    "pound sterling",
    "british pound",
    "british pounds",
    "pounds sterling",
    "livre sterling",
    "livres sterling",
    "britisches pfund",
    "фунт стерлінгів",
    "фунтів стерлінгів",
    "libra esterlina",
    "sterlina britannica",
  ],
  CHF: [
    "swiss franc",
    "swiss francs",
    "franc suisse",
    "francs suisses",
    "schweizer franken",
    "franco svizzero",
    "franco suizo",
    "швейцарський франк",
    "швейцарських франків",
  ],
  SEK: ["swedish krona", "swedish kronor", "svensk krona", "svenska kronor", "шведська крона"],
  NOK: ["norwegian krone", "norwegian kroner", "norske kroner", "норвезька крона"],
  DKK: ["danish krone", "danish kroner", "danske kroner", "данська крона"],
  ISK: ["icelandic krona", "íslensk króna"],
  PLN: ["złoty", "złotych", "złote", "zloty", "zł", "злотий", "злотих"],
  UAH: ["гривня", "гривні", "гривень", "гривна", "грн", "hryvnia", "hryvnias"],
  CZK: ["czech koruna", "česká koruna", "koruna česká", "kč", "чеська крона"],
  HUF: ["forint", "forintów", "форинт"],
  RON: ["romanian leu", "leu românesc", "lei românești"],
  JPY: ["japanese yen", "yen", "єна"],
  CNY: ["chinese yuan", "renminbi", "юань"],
};

const DOLLARS = ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN"];
const KRONES = ["SEK", "NOK", "DKK", "ISK"];
const POUNDS = ["GBP", "EGP", "GIP", "FKP", "SHP", "SSP", "LBP", "SYP"];
const FRANCS = ["CHF", "XOF", "XAF", "XPF"];

/** A name several currencies share: as weak as a sign. */
export const SHARED_NAMES: readonly (readonly [readonly string[], readonly string[]])[] = [
  [["dollar", "dollars", "dólar", "dólares", "dollaro", "dolar", "долар", "долари", "доларів"], DOLLARS],
  [
    ["krona", "kronor", "krone", "kroner", "króna", "крона", "крони", "крон"],
    [...KRONES, "CZK"],
  ],
  [["pound", "pounds", "pfund", "livre", "libra", "фунт", "фунтів"], POUNDS],
  [["franc", "francs", "franken", "franco", "франк", "франків"], FRANCS],
  [
    ["peso", "pesos"],
    ["MXN", "ARS", "CLP", "COP", "PHP"],
  ],
  [
    ["lei", "leu"],
    ["RON", "MDL"],
  ],
];

/** Short forms, only as a whole cell, with or without a final dot: as weak as a sign. */
export const SHORT_FORMS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Fr", FRANCS],
  ["sFr", FRANCS],
  ["SFr", FRANCS],
  ["Ft", ["HUF"]],
  ["лв", ["BGN"]],
  ["zl", ["PLN"]],
  ["Kc", ["CZK"]],
  ["TL", ["TRY"]],
  ["ден", ["MKD"]],
  ["дин", ["RSD"]],
  ["din", ["RSD"]],
]);

/**
 * Short forms that count in any letter case: with a final dot, or these that are no word or country code without one. A
 * bare «FR» or «ft» is a country, a day or a length.
 */
export const ANY_CASE_WITHOUT_DOT: ReadonlySet<string> = new Set(["sfr", "kc", "zl"]);

/**
 * Names and the sign word «kr» as banks print them beside a number, in the printed letter cases, with or without a final
 * dot. What each means is said by the names and signs here: this list only lets the number be read. Short forms stand
 * beside a number too. No single letter: it may be a direction mark or a thousand.
 */
export const NAMES_BESIDE: ReadonlySet<string> = new Set(
  "zł Zł ZŁ Kč KČ kr Kr KR lei Lei LEI грн Грн ГРН".split(" "),
);

/**
 * The letters a bank prints before «$» to say whose dollar it is. As weak as a sign, they prove no currency, but another
 * one does not fit: «CA$» is no money of an account in USD.
 */
export const DOLLAR_PREFIXES: ReadonlyMap<string, readonly string[]> = new Map([
  ["US", ["USD"]],
  ["CA", ["CAD"]],
  ["AU", ["AUD"]],
  ["NZ", ["NZD"]],
  ["HK", ["HKD"]],
  ["SG", ["SGD"]],
  ["MX", ["MXN"]],
  ["C", ["CAD", "NIO"]],
  ["A", ["AUD"]],
]);

/** A sign proves nothing, not even one only one currency prints: it orders the variants. */
export const SIGNS: Readonly<Record<string, readonly string[]>> = {
  $: DOLLARS,
  kr: KRONES,
  "¥": ["JPY", "CNY"],
  "£": POUNDS,
  "€": ["EUR"],
  "₴": ["UAH"],
  "₹": ["INR"],
  "₺": ["TRY"],
  "₽": ["RUB"],
  "₪": ["ILS"],
  "₩": ["KRW", "KPW"],
  "₫": ["VND"],
  "₱": ["PHP"],
  "₦": ["NGN"],
  "₸": ["KZT"],
  "₾": ["GEL"],
  "฿": ["THB"],
};

/** Codes that are also words or names: in running text they count only where a currency is expected. */
export const WORD_CODES: ReadonlySet<string> = new Set(
  "ALL AMD ANG COP CVE ERN ETH LAK BAM BOB BTN CHE CUP GEL KGS LBP MAD MOP MUR NAD PEN RON SAR SCR SOL SOS STN SVC TOP TRY".split(
    " ",
  ),
);

/** The word before a name or a word-like code that says a currency follows. */
export const CURRENCY_WORDS: ReadonlySet<string> = new Set(
  "currency currencies валюта валюти валюті devise währung divisa valuta waluta moeda měna pénznem".split(
    " ",
  ),
);
/** In a column header «in <code>» also does. */
export const IN_WORDS: ReadonlySet<string> = new Set(["in", "en", "в", "у", "w"]);

/** Header phrases. They never prove: they only put the account column first among the variants. */
export const ACCOUNT_HEADERS: readonly string[] = [
  "billing",
  "account currency",
  "card currency",
  "валюті рахунку",
  "валюта рахунку",
  "валюті картки",
  "валюта картки",
  "devise du compte",
  "kontowährung",
  "valuta del conto",
  "divisa de la cuenta",
  "waluta rachunku",
];
/** These say «not the debited amount» even of the only column. */
export const ORIGINAL_HEADERS: readonly string[] = [
  "original",
  "foreign",
  "вихідна",
  "d'origine",
  "originale",
  "fremdwährung",
  "devise étrangère",
  "divisa extranjera",
  "valuta estera",
  "waluta obca",
];
/** These name the purchase only beside another amount column: many banks head their only column so. */
export const PURCHASE_HEADERS: readonly string[] = [
  "сума операції",
  "валюта операції",
  "валюті операції",
  "transaction currency",
  "transaction amount",
  "purchase amount",
  "сума покупки",
  "валюта покупки",
  "purchase currency",
  "merchant currency",
  "local currency",
  "валюта транзакції",
  "валюті транзакції",
  "transaktionswährung",
  "devise de la transaction",
  "devise de l'opération",
  "moneda de la operación",
  "divisa de la operación",
  "valuta operazione",
  "valuta transazione",
  "waluta transakcji",
  "waluta operacji",
];
/** The starts of the words of a cashback or a reward, a money beside the purchase that is never the purchase. */
export const CASHBACK_STEMS: readonly string[] = [
  "cashback",
  "reward",
  "bonus",
  "кешбек",
  "кешбэк",
  "кэшбэк",
  "кэшбек",
  "бонус",
];
/** A name with one of these too speaks of an operation: it may head the purchase («Operation amount incl. cashback»). */
export const OPERATION_STEMS: readonly string[] = [
  ...["operation", "transaction", "purchase", "payment", "achat", "opération", "kauf", "umsatz"],
  ...[
    "compra",
    "operación",
    "transacc",
    "acquisto",
    "operazione",
    "transazione",
    "zakup",
    "operacj",
    "transakcj",
  ],
  ...["операц", "транзакц", "покупк", "оплат", "платеж", "платіж"],
];
/** Words that say the money is counted with or without the cashback: such a name may head the purchase. */
export const CASHBACK_QUALIFIERS: readonly string[] = [
  ...["with", "without", "incl", "including", "excl", "excluding", "before", "after"],
  ...["ohne", "sans", "sin", "senza", "bez", "без", "з", "із", "с"],
  ...["урахуванням", "врахуванням", "учетом", "учётом"],
];
export const CONVERTED_HEADER =
  /(?:^|\s)(?:sum|amount|total|сума|betrag|montant|importe)\s+(?:in|en|в|у)\s+([a-z]{3})(?![\p{L}])/u;

/** The usual currency of a country of phase 1: it only orders the variants. */
export const COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    "AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" ").map((c) => [c, "EUR"]),
  ),
  US: "USD",
  CA: "CAD",
  GB: "GBP",
  CH: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  IS: "ISK",
  PL: "PLN",
  CZ: "CZK",
  HU: "HUF",
  RO: "RON",
  UA: "UAH",
};
/** Offered when the file gives nothing to order by. */
export const COMMON_CODES: readonly string[] = [
  "EUR",
  "USD",
  "GBP",
  "CAD",
  "CHF",
  "UAH",
  "PLN",
  "SEK",
  "NOK",
  "DKK",
];
