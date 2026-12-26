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
/** Only phrases the dictionaries have. */
export const OPENING_PHRASES = OPENING.filter((phrase) => known.has(phrase));
export const CLOSING_PHRASES = CLOSING.filter((phrase) => known.has(phrase));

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
export const TURNOVER_WORDS = [...TOTAL_PHRASES, ...addedWords("total"), "turnover", "turnovers"].filter(
  (words) => !SUBTOTALS.has(words),
);
export const COUNT_WORDS = ["кількість", "count", "number", "anzahl", "nombre", "número", "liczba"];
/** Cases of the direction words that a heading of a turnover uses. */
export const MORE_IN = ["кредиту", "кредитом"];
export const MORE_OUT = ["дебету", "дебетом"];
/** Words that join the others and change nothing. */
// prettier-ignore
export const JOINING_WORDS = [
  "по", "за", "на", "of", "for", "the", "as", "at", "on", "станом", "період", "періоду", "period", "операцій",
  "операції", "transactions", "operations",
];
