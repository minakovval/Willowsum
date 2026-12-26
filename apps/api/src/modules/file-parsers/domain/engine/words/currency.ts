// Whether a column name says «currency» (ENG-06 FR 2): whatever its cells hold is then about one. It only makes the
// search more careful, so these words are not those of `CURRENCY_WORDS`, which prove the code after them. Linear in the
// length of the name.
import { CURRENCY_WORDS } from "../currency/words.ts";
import { stripInvisible } from "../text/clean.ts";
import { rolesOfHeader } from "./roles.ts";

const OTHER_FORMS: ReadonlySet<string> = new Set([
  // pl, cs, sk: «kod waluty», «kód měny», «kód meny».
  ...["waluty", "měny", "meny"],
  // ro: «codul valutei», «codul monedei».
  ...["valutei", "monedei"],
  // el, fi: «κωδικός νομίσματος», «valuutan koodi».
  ...["νομίσματος", "valuutan"],
  // fr, es, it: plurals.
  ...["devises", "divisas", "valute"],
  // de, sv, da, no, nl: joined names that end in no word for «currency».
  ...[
    "währungskürzel",
    "währungskennzeichen",
    "währungseinheit",
    "valutaslag",
    "valutasort",
    "munteenheid",
    "whrg",
  ],
  ...["waehrungskuerzel", "waehrungskennzeichen", "waehrungseinheit"],
  // Abbreviations of a header.
  ...["ccy", "curr", "cur", "whg", "wal", "вал"],
]);

const isName = (word: string): boolean =>
  CURRENCY_WORDS.has(word) ||
  OTHER_FORMS.has(word) ||
  rolesOfHeader(word).some(({ role }) => role === "currency");

/** `normalize` is quadratic on a long run of combining marks, so a longer name is read only from its start. */
const MAX_NAME_CHARS = 1_000;

const COMPOUND = /(?:währung|waehrung|valuta|valuutta)$/u;
const CODE = /(?:code|kod|kód|kode|koodi)$/u;

const saysCurrency = (word: string): boolean => {
  if (isName(word) || COMPOUND.test(word)) return true;
  const stem = word.replace(CODE, "");
  // «Währungscode» joins its parts with an «s».
  return stem !== word && (isName(stem) || (stem.endsWith("s") && isName(stem.slice(0, -1))));
};

export const namesCurrency = (header: string): boolean =>
  (
    stripInvisible(header.slice(0, MAX_NAME_CHARS))
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}+/gu) ?? []
  ).some(saysCurrency);
