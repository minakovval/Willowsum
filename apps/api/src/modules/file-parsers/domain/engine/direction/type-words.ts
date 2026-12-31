// Words a column of operation types is printed with, beside the direction words (ENG-03 FR 5). They are read only as
// values of such a column: a word here never stands for a total, a header or a mark beside a number. The side is a hint
// that orders the variants of a type's own question and proves nothing; `either` has none.
import { sideOfWord, type Side } from "./words.ts";

// prettier-ignore
const TYPE_WORDS: Readonly<Record<Side | "either", readonly string[]>> = {
  in: [
    // uk
    "дохід", "доходи", "поповнення", "повернення", "кешбек", "зачислення", "зарахування",
    // en
    "deposit", "incomes", "refund", "refunds", "return", "returns", "top up", "top-up", "cashback",
    // fr, de, es, pt, it
    "dépôt", "dépôts", "recette", "revenu", "revenus", "remboursement", "einnahme", "einzahlung", "einzahlungen",
    "gutschrift", "gutschriften", "erstattung", "rückerstattung", "ingreso", "abono", "depósito", "depósitos",
    "reembolso", "entrada", "recebimento", "entrata", "accredito", "versamento", "rimborso", "deposito",
    // pl, nl, cs, sk
    "wpływ", "uznanie", "wpłata", "wpłaty", "zwrot", "inkomst", "storting", "bijschrijving", "terugbetaling",
    "ontvangst", "vklad", "vratka",
    // ro, hu, el, sv, da, nb, fi
    "încasare", "depunere", "rambursare", "befizetés", "visszatérítés", "κατάθεση", "återbetalning",
    "indbetaling", "refusion", "innbetaling", "refusjon", "talletus", "palautus",
  ],
  out: [
    // uk
    "витрата", "видаток", "видатки", "оплата", "оплати", "покупка", "покупки", "купівля", "зняття", "сплата",
    "комісія", "комісії",
    // en: «sale» is what a card statement calls the holder's own purchase, «payment» is what the holder pays
    "payment", "purchase", "purchases", "sale", "sales", "withdrawal", "charge", "fee", "fees",
    // fr, de, es, pt, it
    "dépense", "paiement", "paiements", "achat", "achats", "retrait", "retraits", "frais", "ausgabe", "zahlung",
    "zahlungen", "kauf", "käufe", "auszahlung", "auszahlungen", "abbuchung", "gebühr", "gebühren", "gasto", "cargo",
    "pago", "pagos", "compra", "compras", "retiro", "retirada", "comisión", "saída", "pagamento", "pagamenti",
    "levantamento", "uscita", "addebito", "acquisto", "acquisti", "prelievo", "commissione",
    // pl, nl, cs, sk
    "wydatek", "obciążenie", "płatność", "płatności", "zakup", "zakupy", "opłata", "uitgave", "betaling",
    "betalingen", "aankoop", "opname", "afschrijving", "kosten", "platba", "nákup", "výběr", "výber",
    // ro, hu, el, sv, da, nb, fi
    "plată", "cumpărare", "retragere", "vásárlás", "készpénzfelvétel", "πληρωμή", "αγορά", "ανάληψη", "betalning",
    "köp", "køb", "kjøp", "udbetaling", "utbetaling", "maksu", "osto", "nosto",
  ],
  either: [
    "переказ", "перекази", "продаж", "transfer", "transfers", "virement", "virements", "überweisung",
    "transferencia", "bonifico", "przelew", "wypłata", "overschrijving",
  ],
};

const BY_WORD: ReadonlyMap<string, Side | null> = new Map(
  (["in", "out", "either"] as const).flatMap((side) =>
    TYPE_WORDS[side].map((word): [string, Side | null] => [word, side === "either" ? null : side]),
  ),
);

const plain = (text: string): string => text.trim().toLowerCase();

/** Whether the text is a whole word of a type or of a direction. */
export const isTypeWord = (text: string): boolean => BY_WORD.has(plain(text)) || sideOfWord(text) !== null;

/** The side a type value suggests for the holder of the account; null when the word names none or is unknown. */
export function sideOfType(text: string): Side | null {
  const side = BY_WORD.get(plain(text)) ?? sideOfWord(text);
  return side === "neutral" ? null : side;
}
