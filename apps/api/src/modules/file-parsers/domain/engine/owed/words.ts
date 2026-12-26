// Words that speak of a debt or a purchase (ENG-05 FR 7) as data: a language is added here, not in code. Written in
// lower case; case, accents, punctuation and spaces of a file do not matter, and only whole words count.

export type LineSign = "credit-limit" | "minimum-payment" | "debt-line";

// «debito» and «débito» are left out: they name a debit and a debit card too.
// prettier-ignore
export const LINE_PHRASES: Readonly<Record<LineSign, readonly string[]>> = {
  "credit-limit": [
    "кредитний ліміт", "кредитного ліміту", "ліміт кредиту", "credit limit", "credit line", "available credit",
    "limit de crédit", "limite de crédit", "plafond de crédit", "marge de crédit", "kreditlimit", "kreditrahmen",
    "kreditlinie", "verfügungsrahmen", "límite de crédito", "limite di credito", "massimale di credito",
    "limite de crédito", "plafond de crédito", "kredietlimiet", "bestedingslimiet", "limit kredytowy",
    "úvěrový limit", "úverový limit", "kreditgräns", "kreditgrænse", "kredittgrense", "kredittramme", "luottoraja",
    "hitelkeret", "limita de credit", "limită de credit", "πιστωτικό όριο", "кредитен лимит", "kreditni limit",
    "kreditno ograničenje", "kredito limitas", "kredītlimits", "krediidilimiit",
  ],
  "minimum-payment": [
    "мінімальний платіж", "мінімального платежу", "мінімальна сума платежу", "обов'язковий платіж", "обов’язковий платіж", "minimum payment",
    "minimum amount due", "min payment", "payment due", "paiement minimum", "minimum à payer", "mindestbetrag", "mindestzahlung",
    "mindestrate", "pago mínimo", "pagamento minimo", "pagamento mínimo", "minimumbedrag", "minimale betaling",
    "minimalna spłata", "kwota minimalna", "minimální splátka", "minimálna splátka", "lägsta belopp",
    "minimibelopp", "minste beløp", "minimumsbeløb", "vähimmäismaksu", "minimum fizetendő", "plată minimă",
    "suma minimă", "ελάχιστη καταβολή", "минимална вноска", "minimalna uplata", "minimalno plačilo",
    "minimali įmoka", "minimālais maksājums", "minimaalne makse",
  ],
  "debt-line": [
    "борг", "боргу", "заборгованість", "заборгованості", "заборгованістю", "debt", "amount owed", "balance owed", "balance owing",
    "outstanding balance", "dette", "montant dû", "solde dû", "encours", "schulden", "schuldsaldo", "schuld",
    "deuda", "saldo deudor", "debito residuo", "saldo a debito", "dívida", "saldo devedor", "zadłużenie", "dług", "dluh",
    "dlužná částka", "dlh", "dlžná suma", "skuld", "gjeld", "gæld", "velka", "tartozás", "datorie", "χρέος",
    "οφειλή", "дълг", "задължение", "dug", "dugovanje", "dolg", "skola", "įsiskolinimas", "parāds", "võlg",
    "võlgnevus",
  ],
};

// prettier-ignore
export const PURCHASE_PHRASES: readonly string[] = [
  "покупка", "покупки", "купівля", "купівлі", "придбання", "purchase", "purchases", "pos", "point of sale", "card payment", "achat", "achats",
  "paiement carte", "paiement par carte", "kauf", "einkauf", "einkäufe", "kartenzahlung", "compra", "compras", "pago con tarjeta",
  "acquisto", "acquisti", "pagamento pos", "aankoop", "betaalautomaat", "zakup", "zakupy", "płatność kartą", "nákup", "platba kartou",
  "köp", "kortköp", "køb", "kjøp", "varekjøp", "ostos", "korttiosto", "vásárlás", "cumpărare", "αγορά", "ost",
  "kupnja", "kupovina", "nakup", "pirkimas", "pirkums",
];

/** Phrases that say something else without their accents: «solde du mois» is no debt. */
export const ACCENT_MATTERS: ReadonlySet<string> = new Set(["montant dû", "solde dû"]);
