// Words that say what a printed figure is compared with (ENG-07 FR 4), split from the lists of `table/figure-words.ts`.
// They prove nothing. Carried-forward and end-of-day phrases are left out: they stand on every page or day.
import { BALANCE_PHRASES, TOTAL_PHRASES } from "../table/figure-words.ts";
import { addedWords } from "../words/hints.ts";

// prettier-ignore
const OPENING = [
  "вхідний залишок", "початковий залишок", "залишок на початок", "залишок на початок періоду", "вхідне сальдо",
  "сальдо на початок", "opening balance", "beginning balance", "starting balance", "start balance",
  "previous balance", "solde initial", "solde précédent", "ancien solde", "solde d'ouverture", "anfangssaldo",
  "anfangsbestand", "alter kontostand", "saldo inicial", "saldo anterior", "saldo de apertura",
  "saldo de abertura", "saldo iniziale", "saldo precedente", "beginsaldo", "openingssaldo", "vorig saldo",
  "saldo początkowe", "saldo otwarcia", "počáteční zůstatek", "počiatočný zostatok", "sold inițial",
  "sold precedent", "nyitó egyenleg", "ingående saldo", "primosaldo", "inngående saldo", "alkusaldo",
  "αρχικό υπόλοιπο", "προηγούμενο υπόλοιπο", "öppningssaldo", "startsaldo", "åpningssaldo", "avaussaldo",
  "nyitóegyenleg",
];
// prettier-ignore
const CLOSING = [
  "вихідний залишок", "кінцевий залишок", "залишок на кінець", "залишок на кінець періоду", "вихідне сальдо",
  "сальдо на кінець", "closing balance", "ending balance", "end balance", "solde final", "nouveau solde",
  "solde de clôture", "endsaldo", "endbestand", "neuer kontostand", "saldo final", "saldo de cierre",
  "saldo finale", "eindsaldo", "nieuw saldo", "saldo końcowe", "saldo zamknięcia", "konečný zůstatek",
  "konečný zostatok", "sold final", "záró egyenleg", "utgående saldo", "ultimosaldo", "loppusaldo",
  "τελικό υπόλοιπο", "νέο υπόλοιπο", "avslutande saldo", "slutsaldo", "záróegyenleg",
];
const known = new Set([...BALANCE_PHRASES, ...addedWords("balance")]);
// Labels of figure lines only: unlike the dictionaries they say nothing of the records of a table.
// «Balance at the end (of the period)»: every form of the joining words, since a phrase is matched as a whole.
const balanceAt = (ends: readonly string[]) =>
  ends.flatMap((end) =>
    ["at", "at the", "as of", "as of the", "as at", "as at the"].map((joint) => `balance ${joint} ${end}`),
  );
// prettier-ignore
const OPENING_LABELS = [
  "saldo awal", "alter saldo", "eröffnungssaldo", "sold iniţial", ...balanceAt(["beginning", "start"]),
  "баланс на початок", "залишок коштів на початок", "saldo zu beginn", "kontostand zu beginn",
  "saldo al inicio", "saldo al inicio del periodo", "solde au début", "saldo na początek",
  "saldo na początek okresu",
];
// prettier-ignore
const CLOSING_LABELS = [
  "saldo akhir", "schlusssaldo", "neuer saldo", "slotsaldo", ...balanceAt(["end"]),
  "баланс на кінець", "залишок коштів на кінець", "saldo am ende", "kontostand am ende",
  "saldo al final", "saldo al final del periodo", "solde à la fin", "saldo na koniec", "saldo na koniec okresu",
];
/**
 * Lines that only inform: their numbers are compared with nothing (ENG-07 FR 4). The whole label must be one of these,
 * with a date after one of `AS_OF_PHRASES` and a currency at most.
 */
// prettier-ignore
export const INFORMATIONAL_PHRASES = [
  "credit limit", "available balance", "available funds", "indebtedness", "кредитний ліміт", "доступний залишок",
  "доступний баланс", "доступні кошти", "заборгованість", "сума заборгованості", "kreditlimit",
  "verfügbarer saldo", "verfügbarer betrag", "limite de crédit", "solde disponible", "límite de crédito",
  "saldo disponible", "limit kredytowy", "saldo dostępne", "dostępne środki", "zadłużenie", "limite di credito",
  "saldo disponibile", "saldo disponível",
];
// prettier-ignore
export const AS_OF_PHRASES = [
  "as of", "as at", "on", "станом на", "на", "am", "au", "al", "na dzień", "em",
];
/** Only phrases the dictionaries have, and the labels of figure lines. */
export const OPENING_PHRASES = [...OPENING.filter((phrase) => known.has(phrase)), ...OPENING_LABELS];
export const CLOSING_PHRASES = [...CLOSING.filter((phrase) => known.has(phrase)), ...CLOSING_LABELS];
/** «Booked», as an adjective of a balance: beside an opening, a closing or a balance word it changes nothing. */
// prettier-ignore
export const BOOKED_WORDS = [
  "contabile", "contable", "contábil", "contabil", "contabilístico", "comptable", "ledger", "book", "booked",
  "księgowe", "księgowy", "účetní", "účtovný", "обліковий",
];
/** «In Euro»: before the name or the code of a currency these say no direction. */
export const CURRENCY_PREPOSITIONS = ["in", "en"];

/**
 * A balance that does not say which end of the statement it is: only a date beside it tells (ENG-07 FR 4). Available
 * balances and limits are left out: their words are unknown here, so such a label names nothing. A bare «sold» is left
 * out too: in English it is the text of a sale, whose row would then be compared with nothing and lost.
 */
// prettier-ignore
export const DATED_BALANCE_PHRASES = [
  "залишок", "залишок коштів", "сальдо", "обліковий залишок", "balance", "account balance", "ledger balance",
  "book balance", "booked balance", "saldo", "saldo contable", "saldo contabile", "saldo contábil",
  "saldo contabilístico", "saldo księgowe", "solde", "solde comptable", "kontostand", "buchsaldo", "zůstatek",
  "účetní zůstatek", "zostatok", "účtovný zostatok", "sold la", "sold la data", "sold contabil", "egyenleg", "boekingssaldo",
];

/** Totals of a part of the table: they are never the turnover of the whole file. */
const SUBTOTALS = new Set([
  "subtotal",
  "sub total",
  "sous total",
  "zwischensumme",
  "subtotaal",
  "mezisoučet",
]);
/** Heads of a turnover: the total words and «turnover». */
export const TURNOVER_WORDS = [
  ...TOTAL_PHRASES,
  ...addedWords("total"),
  "turnover",
  "turnovers",
  "mutasi",
  "összes",
].filter((words) => !SUBTOTALS.has(words));
// prettier-ignore
export const COUNT_WORDS = [
  "кількість", "count", "number", "anzahl", "nombre", "número", "numero", "liczba", "aantal", "quantidade",
  "počet", "număr", "numărul", "száma",
];
/** What a count of all operations must name: a bare «number» may be that of a statement or an account. */
// prettier-ignore
export const OPERATION_NOUNS = [
  "операцій", "transactions", "operations", "transaktionen", "buchungen", "transacciones", "operaciones",
  "transazioni", "operazioni", "opérations", "transakcji", "operacji", "transacties", "movimientos",
  "movimenti", "movimentos", "umsätze", "transações", "operações", "boekingen", "mutaties", "transakcí",
  "transakcií", "operací", "operácií", "tranzacții", "tranzacţii", "operațiuni", "tranzakciók", "tételek",
];
/** In the singular only beside «count»: «transaction number» is the number of one transaction. */
export const SINGLE_OPERATION_NOUNS = ["transaction", "operation"];
export const ALL_COUNT_WORDS = ["загальна"];
/** A turnover by direction with no word of a total: only in a line that holds no date. */
export const BARE_TURNOVERS_IN = ["money in", "paid in"];
export const BARE_TURNOVERS_OUT = ["money out", "paid out"];
/** «Charges» are fees as often as purchases: their total is compared with nothing. */
export const NOT_TOTALLED = ["charges"];
/** Cases of the direction words that a heading of a turnover uses. */
// prettier-ignore
export const MORE_IN = [
  "кредиту", "кредитом", "зараховано", "gutschriften", "uznań", "bijgeschreven", "kredit", "jóváírások",
];
// prettier-ignore
export const MORE_OUT = [
  "дебету", "дебетом", "списано", "belastungen", "obciążeń", "afgeschreven", "debet", "terhelések", "plăţi",
];
/** Words that join the others and change nothing. */
// prettier-ignore
export const JOINING_WORDS = [
  "по", "за", "на", "of", "for", "the", "as", "at", "on", "станом", "період", "періоду", "period", "операцій",
  "операції", "transactions", "operations", "de", "d", "am", "al", "au", "des", "der", "di",
];
