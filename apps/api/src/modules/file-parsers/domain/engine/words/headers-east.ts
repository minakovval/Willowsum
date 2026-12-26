// Header and state words of statement columns (east), as data: what each word can stand for, not what it means here.
// A change of words needs a new `version` (the pinned list of the tests says which language and which words).
import * as S from "./sources.ts";
import type { Dictionary } from "./types.ts";

// prettier-ignore
export const EAST_DICTIONARIES = {
  pl: {
    version: "2026-12-26", sources: [S.pl1, S.gc_pl, S.pl2],
    headers: {
      date: ["data", "data operacji", "data transakcji"], booking: ["data księgowania"],
      value: ["data waluty"], amount: ["kwota", "kwota operacji"], credit: ["uznania", "wpływy", "uznanie"],
      debit: ["obciążenia", "wydatki", "obciążenie"], balance: ["saldo", "saldo po operacji",
      "saldo po transakcji"], description: ["opis", "tytuł", "opis operacji", "szczegóły"],
      counterparty: ["kontrahent", "odbiorca", "nadawca", "dane kontrahenta"], currency: ["waluta"],
      fee: ["prowizja", "opłata"], state: ["status"], type: ["typ", "typ transakcji", "rodzaj transakcji"],
      account: ["konto", "numer konta", "numer rachunku", "rachunek", "iban"], card: ["karta", "numer karty"],
      reference: ["numer referencyjny", "numer transakcji", "referencja"],
    },
    states: {
      pending: ["oczekująca", "oczekujące", "w realizacji"], booked: ["zaksięgowana", "zaksięgowane",
      "zrealizowana"], declined: ["odrzucona", "odrzucone"], cancelled: ["anulowana", "anulowane"],
    },
    unverified: ["anulowana", "anulowane", "iban", "kontrahent", "numer rachunku", "numer referencyjny",
    "oczekujące", "odrzucona", "odrzucone", "referencja", "uznanie", "w realizacji", "zaksięgowana",
    "zaksięgowane", "zrealizowana"],
  },
  cs: {
    version: "2026-12-26", sources: [S.od_cs, S.me_cs, S.cs2],
    headers: {
      date: ["datum", "datum transakce"], booking: ["datum zaúčtování", "datum zúčtování", "zaúčtováno"],
      value: ["datum valuty", "valuta"], amount: ["částka", "objem", "suma"], credit: ["příjem", "kredit",
      "dal"], debit: ["výdaj", "debet", "má dáti"], balance: ["zůstatek", "účetní zůstatek"],
      description: ["popis", "poznámka", "zpráva pro příjemce"], counterparty: ["protiúčet",
      "název protiúčtu", "příjemce", "plátce"], currency: ["měna"], fee: ["poplatek"], state: ["stav"],
      type: ["typ", "typ transakce"], account: ["účet", "číslo účtu", "iban"], card: ["karta", "číslo karty"],
      reference: ["reference", "id operace", "variabilní symbol", "vs"],
    },
    states: {
      pending: ["čekající", "zpracovává se", "nevyřízeno"], booked: ["zaúčtováno", "dokončeno"],
      declined: ["zamítnuto", "odmítnuto"], cancelled: ["zrušeno", "stornováno"],
    },
    unverified: ["datum transakce", "datum zúčtování", "debet", "dokončeno", "iban", "karta", "nevyřízeno",
    "odmítnuto", "stornováno", "suma", "valuta", "zamítnuto", "zpracovává se", "účetní zůstatek", "čekající",
    "číslo karty"],
  },
  sk: {
    version: "2026-12-26", sources: [S.gc_sk, S.me_sk, S.od_sk],
    headers: {
      date: ["dátum", "dátum transakcie"], booking: ["dátum zaúčtovania", "dátum zúčtovania",
      "dátum účtovania"], value: ["dátum valuty"], amount: ["suma", "čiastka"], credit: ["príjem", "kredit"],
      debit: ["výdavok", "debet"], balance: ["zostatok", "účtovný zostatok"], description: ["popis",
      "poznámka", "informácia pre príjemcu"], counterparty: ["protiúčet", "príjemca", "platiteľ",
      "názov protiúčtu"], currency: ["mena"], fee: ["poplatok"], state: ["stav"], type: ["typ"],
      account: ["účet", "číslo účtu", "iban"], card: ["karta", "číslo karty"], reference: ["referencia",
      "variabilný symbol"],
    },
    states: {
      pending: ["čakajúce", "spracováva sa"], booked: ["zaúčtované", "dokončené"], declined: ["zamietnuté",
      "odmietnuté"], cancelled: ["zrušené", "stornované"],
    },
    unverified: ["dokončené", "dátum zúčtovania", "dátum účtovania", "iban", "informácia pre príjemcu",
    "karta", "názov protiúčtu", "odmietnuté", "protiúčet", "spracováva sa", "stornované", "variabilný symbol",
    "zamietnuté", "účtovný zostatok", "čakajúce", "čiastka", "číslo karty"],
  },
  ro: {
    version: "2026-12-26", sources: [S.od_ro, S.mm_ro, S.ro_min],
    headers: {
      date: ["data", "data tranzacției"], booking: ["data procesării", "data contabilizării",
      "data înregistrării"], value: ["data valutei", "data valorii"], amount: ["suma", "sumă"],
      credit: ["credit", "încasări", "suma creditată"], debit: ["debit", "plăți", "suma debitată"],
      balance: ["sold", "sold disponibil", "sold contabil"], description: ["descriere", "detalii",
      "detalii tranzacție", "explicație"], counterparty: ["beneficiar", "ordonator", "partener"],
      currency: ["monedă", "valută"], fee: ["comision"], state: ["stare", "status"], type: ["tip",
      "tip tranzacție"], account: ["cont", "număr cont", "iban"], card: ["card", "număr card"],
      reference: ["referință", "referința"],
    },
    states: {
      pending: ["în așteptare", "în procesare"], booked: ["contabilizat", "finalizată", "efectuată"],
      declined: ["respinsă", "refuzată"], cancelled: ["anulată", "anulat"],
    },
    unverified: ["anulată", "contabilizat", "data contabilizării", "data procesării", "data tranzacției",
    "data valorii", "data valutei", "data înregistrării", "efectuată", "explicație", "finalizată",
    "număr cont", "referința", "refuzată", "respinsă", "sold contabil", "sold disponibil", "status",
    "suma creditată", "suma debitată", "tip tranzacție", "în așteptare", "în procesare"],
  },
  hu: {
    version: "2026-12-26", sources: [S.gc_hu, S.hu1, S.od_hu],
    headers: {
      date: ["dátum", "tranzakció dátuma"], booking: ["könyvelés dátuma", "könyvelési dátum"],
      value: ["értéknap"], amount: ["összeg", "tranzakció összege"], credit: ["jóváírás"],
      debit: ["terhelés"], balance: ["egyenleg", "könyvelt egyenleg"], description: ["közlemény", "leírás",
      "megjegyzés"], counterparty: ["partner", "partner neve", "kedvezményezett neve", "ellenoldali név"],
      currency: ["pénznem", "devizanem", "deviza"], fee: ["díj", "jutalék", "költség"], state: ["állapot",
      "státusz"], type: ["típus", "tranzakció típusa", "forgalom típusa"], account: ["számla", "számlaszám",
      "iban"], card: ["kártya", "kártyaszám"], reference: ["hivatkozás", "referencia", "azonosító"],
    },
    states: {
      pending: ["függőben", "feldolgozás alatt", "függő"], booked: ["könyvelt", "teljesített"],
      declined: ["elutasított"], cancelled: ["törölt", "sztornózott", "visszavont"],
    },
    unverified: ["elutasított", "feldolgozás alatt", "forgalom típusa", "függő", "függőben", "iban", "kártya",
    "kártyaszám", "könyvelt egyenleg", "sztornózott", "teljesített", "törölt", "visszavont"],
  },
  el: {
    version: "2026-12-26", sources: [S.gc_el, S.el2, S.od_el],
    headers: {
      date: ["ημερομηνία", "ημερομηνία συναλλαγής", "ημ νία"], booking: ["ημερομηνία καταχώρησης",
      "ημερομηνία λογιστικοποίησης"], value: ["ημερομηνία αξίας", "valeur"], amount: ["ποσό",
      "ποσό συναλλαγής", "αξία"], credit: ["πίστωση"], debit: ["χρέωση"], balance: ["υπόλοιπο", "λογιστικό υπόλοιπο"],
      description: ["περιγραφή", "αιτιολογία"], counterparty: ["δικαιούχος", "αντισυμβαλλόμενος", "όνομα"],
      currency: ["νόμισμα"], fee: ["προμήθεια", "έξοδα"], state: ["κατάσταση"], type: ["τύπος", "είδος"],
      account: ["λογαριασμός", "αριθμός λογαριασμού", "iban"], card: ["κάρτα", "αριθμός κάρτας"],
      reference: ["αναφορά", "κωδικός αναφοράς"],
    },
    states: {
      pending: ["εκκρεμεί", "σε εκκρεμότητα", "σε επεξεργασία"], booked: ["ολοκληρώθηκε", "καταχωρημένη"],
      declined: ["απορρίφθηκε"], cancelled: ["ακυρώθηκε", "ακυρωμένη"],
    },
    unverified: ["iban", "valeur", "αξία", "ακυρωμένη", "απορρίφθηκε", "αριθμός κάρτας", "εκκρεμεί",
    "ημερομηνία καταχώρησης", "ημερομηνία λογιστικοποίησης", "κάρτα", "κωδικός αναφοράς",
    "λογιστικό υπόλοιπο", "σε εκκρεμότητα", "σε επεξεργασία"],
  },
  uk: {
    version: "2026-12-26", sources: [S.gc_uk, S.me_uk, S.uk_mono],
    headers: {
      date: ["дата", "дата операції", "дата i час операції",
      "дата і час операції"], booking: ["дата проведення", "дата списання"],
      value: ["дата валютування"], amount: ["сума", "сума операції", "сума в валюті картки"],
      credit: ["зарахування", "надходження", "кредит"], debit: ["списання", "витрата", "дебет"],
      balance: ["залишок", "залишок після операції", "баланс"], description: ["опис", "опис операції",
      "деталі операції", "призначення платежу"], counterparty: ["контрагент", "отримувач", "платник",
      "кореспондент"], currency: ["валюта"], fee: ["комісія", "сума комісій"], state: ["статус", "стан"],
      type: ["тип", "тип операції"], account: ["рахунок", "номер рахунку", "iban"], card: ["картка",
      "номер картки"], reference: ["референс", "номер документа", "id операції"],
    },
    states: {
      pending: ["в обробці", "очікує"], booked: ["проведено", "виконано"], declined: ["відхилено",
      "відмовлено"], cancelled: ["скасовано"],
    },
    unverified: ["iban", "id операції", "в обробці", "виконано", "відмовлено", "відхилено",
    "дата валютування", "дата операції", "дата списання", "дата і час операції", "залишок", "картка", "кореспондент",
    "номер документа", "номер картки", "опис операції", "отримувач", "очікує", "призначення платежу",
    "проведено", "референс", "стан", "сума операції"],
  },
} as const satisfies Readonly<Record<string, Dictionary>>;
