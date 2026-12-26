// The tables of rules of the engine: only their version and sources (ENG-12 FR 6). The contents stay with the
// readers that use them (domain-kernel currency.ts, ../../calendars.ts, ../../values.ts).

export interface ReferenceTable {
  /**
   * The edition of the source the contents were checked against: its date or release number. A change of the
   * contents within the same edition adds «.2», «.3»…
   */
  readonly version: string;
  /** Keys of the pages listed in SOURCES.md: the server never opens them. */
  readonly sources: readonly string[];
}

/** ISO 4217 «list one»: the fiat currencies and the precious metals, and where ours differ from it, with the reason. */
const currencies = {
  version: "2026-09-17",
  sources: ["six_list_one"],
  /** In the list, not accepted by us. */
  leftOut: {
    XAD: "Arab Accounting Dinar, a unit of account",
    XDR: "special drawing right of the IMF, a unit of account",
    XUA: "ADB unit of account",
    XSU: "Sucre, a unit of account",
    XBA: "bond market composite unit",
    XBB: "bond market monetary unit",
    XBC: "bond market unit of account 9",
    XBD: "bond market unit of account 17",
    XTS: "reserved for testing",
    XXX: "no currency",
  },
  /** Accepted by us, no longer in the list. */
  kept: {
    ANG: "replaced by XCG: historical amounts stay readable",
    BGN: "replaced by EUR: historical amounts stay readable",
    HRK: "replaced by EUR on 2023-01-01: old balances only (ACC-06)",
  },
} as const satisfies ReferenceTable & Record<string, unknown>;

export const REFERENCE_TABLES = {
  currencies,
  /** Not a part of ISO 4217, so it has a version and a source of its own. */
  crypto: { version: "1", sources: ["nfr06"] },
  /** The digits of other scripts read as 0–9. */
  digits: { version: "17.0.0", sources: ["unicode_digits"] },
  hijri: { version: "78.3", sources: ["icu_islamic"] },
  jalali: { version: "78.3", sources: ["icu_persian"] },
  /** Japanese eras and the offsets of the Buddhist and Minguo years. */
  eras: { version: "48", sources: ["cldr_calendars"] },
} as const satisfies Readonly<Record<string, ReferenceTable>>;

export type ReferenceTableName = keyof typeof REFERENCE_TABLES;
