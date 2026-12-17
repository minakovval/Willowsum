import type { ApiClient, operations } from "@willowsum/api-contract";
import type { MessageKey } from "@willowsum/i18n";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";

/**
 * IMP-02@main-flows FR 2, AC2: «Винести в окремий рахунок», «Приєднати рахунок як гаманець» and «Скасувати» (7 days) of the
 * accounts module (#1855). The screen computes nothing with money: the server moves the wallet, its transactions and
 * its balance; the web only asks and shows the answer.
 */
export type SplitResult = Json<operations["splitAccountWallet"]>;
export type Failed = Exclude<Outcome<unknown>, { ok: true }>;

export const splitWallet = (api: ApiClient, accountId: string, code: string): Promise<Outcome<SplitResult>> =>
  outcome(
    api.POST("/v1/accounts/{accountId}/wallets/{code}/split", { params: { path: { accountId, code } } }),
  );

/** The account `accountId` gets the other account as a wallet; the other one is closed. */
export const joinAccount = (api: ApiClient, accountId: string, otherId: string): Promise<Outcome<unknown>> =>
  outcome(
    api.POST("/v1/accounts/{accountId}/join", {
      params: { path: { accountId } },
      body: { accountId: otherId },
    }),
  );

export const undoWalletMove = (api: ApiClient, moveId: string): Promise<Outcome<unknown>> =>
  outcome(api.POST("/v1/accounts/wallet-moves/{moveId}/undo", { params: { path: { moveId } } }));

/** The reasons the server refuses a join with (400 `issues` of the field `accountId`, `domain/wallet-moves.ts`). */
const JOIN_ISSUE = {
  same_account: "importAccounts.wallets.error.sameAccount",
  not_current: "importAccounts.wallets.error.notCurrent",
  multi_currency: "importAccounts.wallets.error.multiCurrency",
  same_currency: "importAccounts.wallets.error.sameCurrency",
  too_many: "importAccounts.wallets.error.tooMany",
  owners_differ: "importAccounts.wallets.error.ownersDiffer",
} as const satisfies Record<string, MessageKey>;

/** What went wrong, as a message of the step: by the problem's code, then by the join's reason; never a raw code. */
export function refusalKey(o: Failed): MessageKey {
  if (o.kind === "network") return "importAccounts.wallets.error.network";
  const issue = (o.problem.errors ?? []).find((i) => i.issue in JOIN_ISSUE)?.issue as
    keyof typeof JOIN_ISSUE | undefined;
  if (issue) return JOIN_ISSUE[issue];
  switch (o.problem.code) {
    case "ACCOUNT_MAIN_CURRENCY":
      return "importAccounts.wallets.error.mainCurrency";
    case "ACCOUNT_CLOSED":
      return "importAccounts.wallets.error.closed";
    case "ACCOUNT_POSTINGS_PENDING":
      return "importAccounts.wallets.error.pending";
    case "ACCOUNT_WALLET_MOVE_EXPIRED":
      return "importAccounts.wallets.error.expired";
    case "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE":
      return "importAccounts.wallets.error.notUndoable";
    case "PLAN_LIMIT_REACHED":
      return "importAccounts.wallets.error.plan";
    case "FORBIDDEN":
      return "importAccounts.wallets.error.forbidden";
    case "NOT_FOUND":
      return "importAccounts.wallets.error.notFound";
    case "RATE_LIMITED":
      return "importAccounts.wallets.error.rate";
    default:
      return "importAccounts.wallets.error.other";
  }
}
