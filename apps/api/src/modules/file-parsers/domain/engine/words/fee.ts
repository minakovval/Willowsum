// A fee named by a joined word («Bankgebühr», «pankkikulut»): a stem at the end of a word (ENG-06 FR 2), not a list of
// words. A name only finds a column; whether its money is taken off, the chain or the person says. Linear in the length
// of the name.
import { isCurrencyCode } from "@willowsum/domain-kernel";

import { stripInvisible } from "../text/clean.ts";

/**
 * A fee by itself in any compound («gebühr», «avgift», «gebyr»). The others name costs or payments of any kind
 * («Reisekosten», «ruokakulut», «ösztöndíj», «coffee»), so they count only after a word of banking.
 */
const COMPOUND = new RegExp(
  "(?:" +
    [
      "gebühr(?:en)?",
      "gebuehr(?:en)?",
      "avgift(?:er|en)?",
      "gebyr(?:er|et)?",
      "(?:bank|konto|rekening|transactie|transaktions?|service|administratie|bearbeitungs|überweisungs|buchungs|opname|wissel|transfer|karten)kosten",
      // Not «entgelt» after any word: «Arbeitsentgelt» is a salary.
      "(?:bank|konto|kontoführungs|buchungs|überweisungs|bearbeitungs|transaktions|service|karten|abhebungs|lastschrift|dauerauftrags|fremdwährungs|auslandseinsatz)(?:entgelte?|spesen)",
      "(?:bank|transaktions|überweisungs|bearbeitungs|karten|abhebungs|wechsel)provision(?:en)?",
      "(?:kontoführungs|fremdwährungs|auslandseinsatz|überweisungs)kosten",
      "bankkostnad(?:er|en)?",
      "pankkipalvelu(?:maksu|maksut)",
      "(?:pankki|palvelu|tili|siirto|käsittely|toimitus|kortti)(?:kulut|maksut)",
      "(?:tilinhoito|käsittely)maksu",
      "(?:bank|tranzakciós|kezelési|számlavezetési|átutalási)(?:díj|költség)",
      "(?:bank|service|transaction|transfer|atm|card)fees?",
    ].join("|") +
    ")$|^(?:entgelte?|spesen|provision(?:en)?)$",
  "u",
);

/** As `rolesOfHeader`: a longer cell is no header. */
const MAX_HEADER_LENGTH = 1_000;

const wordsOf = (header: string): string[] =>
  header.length > MAX_HEADER_LENGTH
    ? []
    : (stripInvisible(header)
        .normalize("NFKC")
        .toLowerCase()
        .match(/\p{L}+/gu) ?? []);

/** Whether a word of the name is a joined name of a fee: beside other words it may be a sum with the fee. */
export const hasCompoundFee = (header: string): boolean =>
  wordsOf(header).some((word) => COMPOUND.test(word));

/** Whether the name is a joined name of a fee and, at most, its currency. */
export function isCompoundFee(header: string): boolean {
  const words = wordsOf(header).filter((word) => word !== "in" && !isCurrencyCode(word.toUpperCase()));
  return words.length > 0 && words.every((word) => COMPOUND.test(word));
}
