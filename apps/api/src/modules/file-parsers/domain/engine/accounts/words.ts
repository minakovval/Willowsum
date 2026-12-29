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
  /account|acct|(?<![\p{L}])a\/c(?![\p{L}])|iban|(?<!роз)рахун|(?<!ра)сч[её]т|konto|compte|cuenta|conto|conta(?!ct)|rachun|rekening|účet/iu;

/** In a line, the number after such a word is not an account's: a balance, an amount, a reference. */
export const FIGURE_OF_ANOTHER_KIND =
  /(?:balance|залишок|остаток|saldo|solde|kontostand|amount|сума|reference|ref|референс|receipt|квитанція)(?![\p{L}])[\s.:№#]*[-+]?\d(?:[ ,.']?\d)*/giu;

/** A header with such a word never names the own account: another party, a card, a receipt, an operation. */
export const NOT_ACCOUNT = new RegExp(
  [
    "card|карт|karte|carte|tarjeta|carta|kart|receipt|чек|квитанц|cheque|check(?!ing)|beleg|reference|референс",
    "transaction|транзакц|операц|operation|counter|контрагент|payee|payer|recipient|beneficiary|sender",
    "отримувач|платник|получател|відправник|empfänger|bénéficiaire|destinat|merchant|partner|other|their",
    "gegenkonto|tegenrekening|contact|holder|inhaber|titular|власник|владелец",
    "currency|валют|währung|type|тип|balance|kontostand|saldo|solde|залишок|остаток|amount|сума|(?<![\\p{L}])(to|from)(?![\\p{L}])",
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
/** Whole words only: a person called Ricardo or a branch in Cardiff names no card. */
export const CARD_WORD =
  /(?<!\p{L})(?:(?:credit|debit|kredit|master|bank|giro)?(?:cards?|karten?)|cartes?|tarjetas?|carta|карт(?:а|и|у|ою|ы|ой|ка|ки|ку|кою|ці|ок))(?!\p{L})/iu;

/** Words of a period in a sheet name, beside month names. */
export const PERIOD_WORDS: ReadonlySet<string> = new Set(
  "q h fy рік year квартал quarter півріччя".split(" "),
);

/** A header that says its values are numbers or codes: «1200.01» or «20-10-05» under it is no sum and no date. */
export const NUMBER_HEADER =
  /numm|num[eé]r|n[uú]mer|номер|(?<!\p{L})(?:no|nr|id|iban|code|код|sub)(?!\p{L})/u;

/** Whole headers that say only «account»: values like sums or dates under them may still be numbers of accounts. */
export const BARE_ACCOUNT: ReadonlySet<string> = new Set("konto,conta,счёт,rekening,a/c".split(","));

/** Whole headers without an account word that may still name one: they only ask «one or several». */
export const MAY_NAME_ACCOUNTS: ReadonlySet<string> = new Set([
  ..."wallet,гаманець,кошелек,кошелёк,portefeuille,cartera,portafoglio,portfel,geldbörse".split(","),
  ..."account type,тип рахунку,тип счета,тип счёта,kontotyp,type de compte,tipo de cuenta".split(","),
  ..."tipo di conto,rodzaj rachunku,typ účtu".split(","),
  ..."product,продукт,produkt,produit,producto,prodotto".split(","),
  // IMP-06@main-flows FR 1: a table's «Source» names the account the row belongs to.
  ..."source,source of funds,джерело,джерело коштів,источник,рах".split(","),
]);

/** A wallet beside other words of a header: «Wallet name», «Мій гаманець». */
export const WALLET_WORD = /(?<!\p{L})(?:wallet|гаман(?:ець|ця)|кошел[её]к|кошелька)(?!\p{L})/u;

/**
 * With such a word a header of a card or a wallet says something else of the operation: whose it is, its kind, another
 * party's, a sum.
 */
export const NOT_OWN_CARD = new RegExp(
  [
    "type|тип|holder|inhaber|titular|власник|владелец|counter|контрагент|payee|payer|recipient|beneficiary|sender|merchant",
    "отримувач|платник|получател|відправник|отправител|empfänger|bénéficiaire|destinat|partner|other|their",
    "transaction|транзакц|операц|operation|receipt|чек|квитанц|reference|референс|currency|валют|währung",
    "balance|saldo|solde|залишок|остаток|amount|сума|сумма|betrag|montant|fee|комісі|комисси",
    "(?<![\\p{L}])to(?![\\p{L}])",
  ].join("|"),
  "u",
);

/** The card an operation was made with: the word of an operation says nothing of another party here. */
export const CARD_OF_OPERATION =
  /^(?:(?:номер )?карт(?:ка|ки|а|ы) (?:операції|операции|транзакції|транзакции)|transaction card(?: number| no)?)$/u;

/** Card headers beside the ones the dictionaries know as a card. */
export const CARD_HEADERS: ReadonlySet<string> = new Set(
  "card,card name,card number,картка,карта,номер картки,номер карты".split(","),
);

/** A column of money with such a word is a figure of the operation, not an account of a wide table. */
export const OTHER_FIGURES: readonly string[] = [
  ..."fee,fees,commission,комісія,комиссия,tax,taxes,vat,gst,hst,pst,tva,mwst,iva,пдв,ндс".split(","),
  ..."mcc,rate,курс,points,cashback,кешбек,кэшбэк,rewards,miles,бали,бонуси,bonus".split(","),
  ..."quantity,qty,кількість,количество,reference,ref,tip,tips,interest,відсотки,проценты".split(","),
  ..."discount,знижка,скидка,price,ціна,цена,value,gross,net,brutto,netto,limit,ліміт,лимит".split(","),
  ..."original,converted,spent,received,in,out,balance,залишок,остаток,баланс,sum,разом".split(","),
  // The two directions of one account, and the parts of a loan payment.
  ..."приход,расход,видаток,прибуток,списано,зараховано,ud,ind".split(","),
  ..."purchases,refunds,payment,escrow".split(","),
  ..."amount,сума,сумма,betrag,montant,importe,importo,valor,wartość,kwota,částka,summa,belopp,beløp".split(
    ",",
  ),
];

/**
 * A whole header, lower case, of a measure of goods, with its unit or without. Never one word of a longer name: «Weight
 * loss» may be an account. Not «time», «volume» (a turnover) or «peso» (a currency).
 */
export const MEASURE_HEADER = new RegExp(
  "^(?:lit(?:re|er)s?|літри|літрів|литры|литров|litros|litri|litry|weight|вага|вес|gewicht|poids|waga|hmotnost)" +
    "(?:[\\s,(]+(?:kg|g|lbs?|l|кг|г|л)[.)]*)?$",
  "u",
);

/** A heading of these words alone names a section of one account: a direction or a state of its operations. */
export const SECTION_WORDS: readonly string[] = [
  ..."deposits,withdrawals,payments,purchases,credits,debits,charges,fees,checks,transfers".split(","),
  ..."transactions,operations,activity,history,statement,summary,details,continued,continuation".split(","),
  ..."and,other,additions,subtractions,electronic,card,cards,account,your,my,the".split(","),
  ..."операції,виписка,продовження,зарахування,надходження,списання,витрати".split(","),
];
