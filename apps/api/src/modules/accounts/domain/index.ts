// Domain layer of accounts: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  ACCOUNT_KINDS,
  ACCOUNT_NAME_MAX,
  ACCOUNT_SOURCES,
  ACCOUNT_STATUSES,
  checkNewAccount,
  CURRENCIES_MAX,
  DEFAULT_ACCOUNT_KIND,
  EARLIEST_DATE,
  groupOf,
  INSTITUTION_NAME_MAX,
  institutionKey,
  institutionOf,
  ledgerTypeOf,
  maskedNumber,
  noteText,
  NOTE_MAX,
  openingAmount,
  openingEventAmount,
  OWNER_SHARE,
  parseAccountNumber,
  parseAnnualRate,
  parseTypedAmount,
  sameNumber,
  shownBalance,
  type AccountGroup,
  type AccountKind,
  type AccountNumber,
  type FieldIssue,
  type Institution,
  type LiabilityTermsDraft,
  type NewAccount,
  type NewAccountInput,
  type OpeningBalance,
} from "./accounts.ts";
export { daysBetween, depositAccrual, type DepositAccrual, type DepositTerms } from "./deposit.ts";
export { inMoneyTogether, netByCurrency, wholePercents } from "./summary.ts";
export {
  ACCOUNT_STATES,
  accountState,
  countsInGroup,
  countsInNetWorth,
  displayChange,
  type AccountState,
  type DisplayChange,
  type DisplayFlags,
} from "./state.ts";
export {
  balanceUpdatePlan,
  closingDateIssue,
  statementPlan,
  typedBalance,
  type AdjustmentPlan,
  type ClosingDateIssue,
  type LiveAdjustment,
} from "./manage.ts";
export { accountName, fieldsForKind, kindChange, type KindChange, type KindFields } from "./settings.ts";
export {
  checkDetails,
  detailFieldsOf,
  parseCardExpiry,
  type DetailField,
  type DetailsChange,
  type DetailsInput,
} from "./details.ts";
export {
  joinIssues,
  splitAccountName,
  splitIssue,
  undoable,
  undoableUntil,
  WALLET_MOVE_UNDO_MS,
} from "./wallet-moves.ts";
export {
  checkAddedCurrency,
  freePosition,
  removalIssue,
  type AddedCurrencyInput,
  type RemovalIssue,
} from "./wallets.ts";
export {
  BANK_COUNTRY,
  bankInstitution,
  displayNameOf,
  importNbuBanks,
  parseBankRegistry,
  searchBanks,
  type Bank,
  type BankRegistry,
  type BankRegistrySource,
  type NbuImport,
} from "./banks.ts";
export {
  choiceNotOffered,
  MERGE_MOVED_EVENTS,
  MERGE_UNMOVABLE_EVENTS,
  mergePlan,
  openingChoicesFor,
  otherEntriesRefusal,
  OPENING_CHOICES,
  openingsDiffer,
  type MergeCurrency,
  type MergeOpening,
  type MergeRefusal,
  type MergeSide,
  type OpeningChoice,
} from "./merge.ts";
export {
  BALANCE_HISTORY_POINTS_MAX,
  BALANCE_RANGES,
  balanceHistoryDates,
  DEFAULT_BALANCE_RANGE,
  type BalanceHistoryStep,
  type BalanceRange,
} from "./balance-history.ts";
export {
  ORDER_ACCOUNTS_MAX,
  orderPlan,
  type OrderedAccount,
  type OrderPlan,
  type PositionChange,
} from "./order.ts";
