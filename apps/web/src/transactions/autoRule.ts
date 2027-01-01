/**
 * BUD-14@poc FR 20: the rule of a merchant that a manual change of a category makes by itself — what the server says it
 * did with the rule, the message about it and «Відмінити» of that message. Shared by the details and «До розбору».
 */
import { useSyncExternalStore } from "react";
import type { Translate } from "@willowsum/i18n";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { outcome } from "../auth/api.ts";
import { RULES_CHANGED } from "../rules/suggestions/acceptedNotice.ts";

export type AutoRule = NonNullable<
  paths["/v1/transactions/{transactionId}/category"]["put"]["responses"]["200"]["content"]["application/json"]["autoRule"]
>;

/** A rule that was created or changed: the only kind there is something to say and to undo about. */
export type MadeRule = AutoRule & {
  readonly result: "created" | "updated";
  readonly ruleId: string;
  readonly change: NonNullable<AutoRule["change"]>;
};

export const madeRule = (rule: AutoRule | undefined): MadeRule | null =>
  rule && (rule.result === "created" || rule.result === "updated") && rule.ruleId && rule.change
    ? (rule as MadeRule)
    : null;

export const rulesChanged = (): void => void window.dispatchEvent(new Event(RULES_CHANGED));

/** About this many characters of a merchant stand in the message; a longer name is cut with «…». */
const MERCHANT_SHOWN = 40;

const shortMerchant = (name: string): string => {
  const chars = Array.from(name);
  return chars.length > MERCHANT_SHOWN ? `${chars.slice(0, MERCHANT_SHOWN).join("").trimEnd()}…` : name;
};

export const autoRuleText = (t: Translate, rule: MadeRule, category: string): string =>
  t(rule.result === "created" ? "autoRule.created" : "autoRule.updated", {
    merchant: shortMerchant(rule.change.merchant),
    category,
  });

/**
 * «Відмінити»: a created rule is deleted, a changed one gets its category (and its switch) back. Only while the rule is
 * still the version the change left: otherwise the server refuses (409) and nothing of the person's edit is lost.
 */
export async function undoAutoRule(api: ApiClient, rule: MadeRule): Promise<boolean> {
  const { version, previousCategoryId, previousEnabled } = rule.change;
  const path = { ruleId: rule.ruleId };
  const o =
    rule.result === "created"
      ? await outcome(
          api.DELETE("/v1/category-rules/{ruleId}", { params: { path, query: { ifVersion: version } } }),
        )
      : await outcome(
          api.PATCH("/v1/category-rules/{ruleId}", {
            params: { path },
            body: {
              ifVersion: version,
              ...(previousCategoryId === null ? {} : { categoryId: previousCategoryId }),
              ...(previousEnabled === null ? {} : { enabled: previousEnabled }),
            },
          }),
        );
  if (o.ok) rulesChanged();
  return o.ok;
}

export type AutoRuleNotice =
  { readonly kind: "made"; readonly rule: MadeRule; readonly category: string } | { readonly kind: "limit" };

/**
 * The message of the details: the page reloads after a saved category, so the message lives outside it (the host of the
 * app draws it). One at a time; a new one replaces the older.
 */
let current: { readonly notice: AutoRuleNotice; readonly serial: number } | null = null;
let serial = 0;
const listeners = new Set<() => void>();

export const announceAutoRule = (notice: AutoRuleNotice | null): void => {
  current = notice ? { notice, serial: ++serial } : null;
  listeners.forEach((l) => l());
};

/** Counts the ended sessions: an answer that comes after the end belongs to the previous account. */
let session = 0;
export const autoRuleSession = (): number => session;
/** A session ended (ACC-04@PoC AC3, FR 3): the message names a merchant and a category of the ended session. */
export function forgetAutoRule(): void {
  session += 1;
  announceAutoRule(null);
}

export const useAutoRuleNotice = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
