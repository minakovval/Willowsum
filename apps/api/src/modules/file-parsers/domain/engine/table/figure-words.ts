// Words of balances and totals (ENG-02 FR 6) as data: a region is added here, not in code. Phrases are written as
// printed, in lower case; case, spaces and punctuation of a file do not matter. A bare «balance» or «transfer» word is
// left out on purpose: it names operations too.

/** A record is a balance only when its whole description is one of these. */
// prettier-ignore
export const BALANCE_PHRASES: readonly string[] = [
  // uk
  "вхідний залишок", "вихідний залишок", "початковий залишок", "кінцевий залишок", "перенесений залишок",
  "залишок на початок", "залишок на кінець", "залишок на початок періоду", "залишок на кінець періоду",
  "залишок на початок дня", "залишок на кінець дня", "вхідне сальдо", "вихідне сальдо", "сальдо на початок",
  "сальдо на кінець",
  // en (UK, US, Canada)
  "opening balance", "closing balance", "beginning balance", "ending balance", "starting balance",
  "start balance", "end balance", "previous balance", "balance brought forward",
  "balance carried forward", "brought forward", "carried forward", "balance forward",
  // fr
  "solde initial", "solde final", "solde précédent", "ancien solde", "nouveau solde", "solde d'ouverture",
  "solde de clôture", "solde reporté", "report à nouveau",
  // de
  "anfangssaldo", "endsaldo", "anfangsbestand", "endbestand", "alter kontostand", "neuer kontostand",
  "saldovortrag",
  // es, pt, it
  "saldo inicial", "saldo final", "saldo anterior", "saldo de apertura", "saldo de cierre",
  "saldo de abertura", "saldo iniziale", "saldo finale", "saldo precedente",
  // nl, pl
  "beginsaldo", "eindsaldo", "openingssaldo", "vorig saldo", "nieuw saldo", "saldo początkowe",
  "saldo końcowe", "saldo otwarcia", "saldo zamknięcia", "saldo z przeniesienia", "saldo do przeniesienia",
  // cs, sk, ro, hu
  "počáteční zůstatek", "konečný zůstatek", "počiatočný zostatok", "konečný zostatok", "sold inițial",
  "sold final", "sold precedent", "nyitó egyenleg", "záró egyenleg",
  // sv, da, nb, fi
  "ingående saldo", "utgående saldo", "primosaldo", "ultimosaldo", "inngående saldo", "alkusaldo",
  "loppusaldo",
];

/** Balance words that are also a shop's name: the person says which, unless the balances do. */
export const DOUBTFUL_BALANCES: ReadonlySet<string> = new Set(["new balance"]);

// prettier-ignore
export const TOTAL_PHRASES: readonly string[] = [
  "разом", "всього", "усього", "підсумок", "підсумки", "оборот", "обороти", "total", "totals", "subtotal",
  "sub total", "grand total", "sous total", "totaux", "summe", "gesamt", "gesamtsumme", "zwischensumme",
  "totales", "totale", "totali", "totais", "totaal", "subtotaal", "razem", "suma", "ogółem", "celkem",
  "celkom", "součet", "összesen", "summa", "totalt", "i alt", "yhteensä",
];

/**
 * Words of a direction, by the side each one SUGGESTS for the holder of the account (ENG-03 FR 3, FR 5): a suggestion
 * orders the variants and proves nothing. One dictionary for totals and for the direction of an operation.
 */
// prettier-ignore
export const DIRECTION_WORDS: Readonly<Record<"in" | "out", readonly string[]>> = {
  in: [
    "надходження", "надходжень", "зарахування", "зарахувань", "кредит", "credit", "credits", "deposits", "income",
    "paid in", "money in", "in", "incoming", "received", "crédit", "crédits", "recettes", "haben", "einnahmen",
    "créditos", "abonos", "ingresos", "avere", "entrate", "accrediti", "uznania", "wpływy", "bij", "inkomsten",
  ],
  out: [
    "витрати", "витрат", "списання", "списань", "дебет", "debit", "debits", "withdrawals", "payments", "charges",
    "expense", "expenses", "spending", "paid out", "money out", "out", "outgoing", "débit", "débits", "dépenses",
    "soll", "ausgaben", "débitos", "cargos", "gastos", "dare", "uscite", "addebiti", "obciążenia", "wydatki", "af",
    "uitgaven",
  ],
};

/**
 * The marks that may stand beside a number («250,00 DR») or in a column of marks. An exact list: nothing else may be
 * read away from a number. «neutral»: the bank says the row is neither income nor expense (ENG-03 FR 6).
 */
// prettier-ignore
export const DIRECTION_MARKS: Readonly<Record<"in" | "out" | "neutral", readonly string[]>> = {
  in: ["cr", "h", "haben", "credit", "crédit", "kredit", "кредит"],
  out: ["dr", "s", "soll", "debit", "débit", "debet", "дебет"],
  neutral: ["neutral", "neutre", "neutro", "neutraal", "neutralny", "нейтральна"],
};

/** Names of a direction, a currency or a period: a total may carry them and stay a pure total. */
// prettier-ignore
export const TOTAL_QUALIFIERS: readonly string[] = [
  ...DIRECTION_WORDS.in, ...DIRECTION_WORDS.out,
  // currency
  "uah", "грн", "гривень", "eur", "euro", "euros", "usd", "dollars", "gbp", "cad", "chf", "pln", "zł", "czk",
  "kč", "sek", "nok", "dkk", "huf", "ron", "lei",
  // period and the words that join it
  "за", "період", "періоду", "місяць", "день", "рік", "операцій", "січень", "лютий", "березень", "квітень",
  "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень", "of", "for", "the",
  "period", "month", "day", "week", "year", "january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december", "de", "des", "del", "du", "la", "période", "mois",
  "janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre",
  "décembre", "der", "den", "zeitraum", "monat", "januar", "februar", "märz", "juni", "juli", "oktober",
  "dezember", "periodo", "za", "okres",
];
