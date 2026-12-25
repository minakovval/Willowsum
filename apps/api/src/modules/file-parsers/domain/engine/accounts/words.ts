// Words that name an account in a column header, a line or a sheet name (ENG-05 FR 5, FR 8, FR 11), for the languages
// of phase 1. A new name or language is a new entry here, not new code.

/** A whole column header, lower case, that says the column names the own account of each row. */
export const ACCOUNT_HEADERS: ReadonlySet<string> = new Set([
  ..."account,account number,account no,account name,acct,acct no,your account,source account".split(","),
  ..."рахунок,номер рахунку,назва рахунку,мій рахунок,счет,номер счета".split(","),
  ..."auftragskonto,compte,numéro de compte,numero de compte,cuenta,número de cuenta,numero de cuenta".split(
    ",",
  ),
  ..."conto,numero conto,numer rachunku,rachunek,eigen rekening,účet".split(","),
]);

/** A header with such a word may name accounts, the own or another one: it only asks «one or several». */
export const ACCOUNT_STEMS =
  /account|acct|iban|рахун|сч[её]т|konto|compte|cuenta|conto|conta|rachun|rekening|účet/u;

/** A header with such a word never names the own account: another party, a card, a receipt, an operation. */
export const NOT_ACCOUNT = new RegExp(
  [
    "card|карт|karte|carte|tarjeta|carta|kart|receipt|чек|квитанц|cheque|check|beleg|reference|референс",
    "transaction|транзакц|операц|operation|counter|контрагент|payee|payer|recipient|beneficiary|sender",
    "отримувач|платник|получател|відправник|empfänger|bénéficiaire|destinat|merchant|partner|other|their",
    "currency|валют|währung|type|тип|balance|залишок|amount|сума|(?<![\\p{L}])(to|from)(?![\\p{L}])",
  ].join("|"),
  "u",
);

/** What a line says before an account: «Account: …», «Картка № …». */
export const LINE_LABEL = new RegExp(
  "^(account(?: ?(?:number|no|name))?|acct(?: no)?|iban|card(?: number)?|номер рахунку|назва рахунку|рахунок|" +
    "номер картки|картка|карта|kontonummer|konto|numéro de compte|compte|número de cuenta|cuenta|conto|" +
    "numer rachunku|rachunek|rekening|účet)(?![\\p{L}])\\s*\\.?\\s*([:№#]?)\\s*(.+)$",
  "iu",
);
export const CARD_WORD = /card|карт|karte|carte|tarjeta|carta/iu;

/** Words of a period in a sheet name, beside month names. */
export const PERIOD_WORDS: ReadonlySet<string> = new Set(
  "q h fy рік year квартал quarter півріччя".split(" "),
);
