// Application layer of accounts: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export {
  accountView,
  createAccount,
  createFileAccount,
  createdAccountView,
  findDuplicate,
  NUMBER_FIELD,
  type AccountAudit,
  type AccountsDeps,
  type AccountsTx,
  type AccountView,
  type Caller,
  type CreateResult,
  type CreatedAccount,
  accountCreatedValues,
  type Duplicate,
  type DuplicateCandidate,
  type NumberSeal,
  type StoredAccount,
  type StoredOwner,
  type StoredSubaccount,
  type StoredWalletMove,
} from "./accounts.ts";
export { netWorthHoldings, type Holdings } from "./net-worth.ts";
export {
  accountsPage,
  accountsSummary,
  type AccountListItem,
  type AccountsListTx,
  type AccountsSummary,
  type ConvertedAmount,
  type CurrencyShare,
  type ListPosition,
  type ReportedSum,
} from "./summary.ts";
export {
  balanceNow,
  closeAccount,
  closingPreview,
  settlePending,
  deleteAdjustment,
  reconcileStatement,
  rollbackStatement,
  statementAdjustment,
  statementState,
  type StatementState,
  reopenAccount,
  updateBalance,
  setOpeningBalance,
  balanceStateOf,
  type SaidEarlier,
  openingBalanceOf,
  restoreOpeningBalance,
  removeImportedAccount,
  type CurrencyBalance,
  type ManageRefusal,
  type Settled,
  type Settlement,
  type StatementInput,
  type StatementAdjustment,
  type StatementResult,
  type StatementRollbackInput,
  type StatementRollbackResult,
} from "./manage.ts";
export type { AdjustmentView } from "./adjustments.ts";
export {
  settingsHandOff,
  SETTINGS_FIELDS,
  updateAccountSettings,
  type SettingsInput,
  type SettingsResult,
} from "./settings.ts";
export { updateAccountDetails, type DetailsResult } from "./details.ts";
export { updateAccountDisplay, type DisplayInput, type DisplayResult } from "./display.ts";
export { reorderAccounts, type ReorderResult } from "./order.ts";
export {
  addCurrency,
  ensureWallets,
  removeCurrency,
  removeImportedWallet,
  walletsKeptByAccounts,
  type CurrencyRefusal,
  type CurrencyResult,
} from "./currencies.ts";
export type { LoanInterest, PendingPostings, WalletUsage } from "./accounts.ts";
export {
  applyHandOff,
  applyMoves,
  handOffKey,
  openedSubaccounts,
  openSubaccount,
  type AccountKinds,
  type AuditChange,
  type AuditValue,
  type CurrencyHandOff,
  type HandOffMove,
  type HandOffStatus,
  type ManageActor,
  type ManagedHandOff,
  type MergedHandOff,
  type MergeTransactions,
  type WalletMovedHandOff,
  type HandOff,
  type HandOffAudit,
  type HandOffDeps,
  type HandOffSubaccount,
} from "./hand-off.ts";
export { mergeAccounts, type MergeResult } from "./merge.ts";
export {
  joinAccount,
  splitWallet,
  undoWalletMove,
  type JoinResult,
  type SplitResult,
  type UndoResult,
  type WalletMoveRefusal,
} from "./wallet-moves.ts";
export { balanceHistory, type BalanceHistory } from "./history.ts";
export {
  creditCards,
  saveCardStatement,
  type CardStatementView,
  type CreditCardsView,
  type CreditCardView,
  type SaveStatementResult,
} from "./credit-cards.ts";
export { balanceBeforeDay } from "./start-balance.ts";
