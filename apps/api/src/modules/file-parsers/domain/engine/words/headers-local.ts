// Header and state words of statement columns (local), as data: what each word can stand for, not what it means here.
// A change of words needs a new `version` (the pinned list of the tests says which language and which words).
import * as S from "./sources.ts";
import type { Dictionary } from "./types.ts";

// prettier-ignore
export const LOCAL_DICTIONARIES = {
  "en-GB": {
    version: "2026-12-26", sources: [S.en_bex, S.multi_leger, S.bank2ynab],
    headers: {
      date: ["date"], booking: ["posting date"], amount: ["amount"], credit: ["paid in", "credit amount"],
      debit: ["paid out", "debit amount"], balance: ["balance"], description: ["transaction description",
      "memo", "narrative"], counterparty: ["counter party", "name"], currency: ["currency"],
      type: ["transaction type"], account: ["sort code", "account number"], reference: ["cheque number"],
    },
    states: {},
    unverified: ["cheque number"],
  },
  "en-US": {
    version: "2026-12-26", sources: [S.us1, S.bank2ynab],
    headers: {
      date: ["transaction date"], booking: ["posting date", "post date"], amount: ["amount"],
      credit: ["credit"], debit: ["debit"], balance: ["balance", "running bal"], description: ["description",
      "memo"], counterparty: ["payee"], type: ["type", "details", "category"], reference: ["check or slip",
      "check number"],
    },
    states: {},
    unverified: ["check number", "running bal"],
  },
  "en-CA": {
    version: "2026-12-26", sources: [S.ca1, S.bank2ynab],
    headers: {
      date: ["transaction date"], amount: ["cad$", "usd$"], balance: ["balance"],
      description: ["description 1", "description 2"], type: ["account type"], account: ["account number"],
      reference: ["cheque number"],
    },
    states: {},
    unverified: [],
  },
  "fr-CA": {
    version: "2026-12-26", sources: [S.frca1],
    headers: {
      date: ["date"], amount: ["montant"], credit: ["dépôt"], debit: ["retrait"], balance: ["solde"],
      description: ["description"], fee: ["frais"], account: ["folio"],
    },
    states: {},
    unverified: [],
  },
} as const satisfies Readonly<Record<string, Dictionary>>;
