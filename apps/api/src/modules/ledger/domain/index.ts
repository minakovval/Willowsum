// Domain layer of ledger: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  ACCOUNT_TYPES,
  assertBalanced,
  LedgerError,
  MAX_POSTINGS,
  POSTING_LEGS,
  naturalBalance,
  refKey,
  reversalOf,
  SERVICE_ACCOUNTS,
  type AccountRef,
  type AccountType,
  type Posting,
  type PostingLeg,
  type ServiceAccount,
} from "./postings.ts";
export {
  conversionDifference,
  conversionsFor,
  EVENT_TYPES,
  MAX_LEGS,
  postingsFor,
  RULES_VERSION,
  type EntryConversion,
  type EventLeg,
  type LedgerEvent,
  type LedgerEventType,
} from "./rules.ts";
export {
  balanceMovements,
  dailyMovements,
  type AccountMovements,
  type BalanceMovement,
  type DayMovement,
  type PostingSides,
} from "./balances.ts";
