import type { ReactNode } from "react";
import { formatPercent, type Locale, type Translate } from "@willowsum/i18n";
import type { DataListField, DataListRecord } from "@willowsum/ui";
import { accountSettingsPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { Debt } from "./api.ts";
import { formatMonth, money } from "./format.ts";
import { DebtName, PaidBar } from "./parts.tsx";

const KINDS = ["loan", "credit-card"] as const;

/**
 * DAT-01@accounts FR 1: the schema of the list «Борги» (the list key `liabilities`): its columns and filters. The
 * optional columns are the user's own to add (FR 11).
 */
export function debtFields(t: Translate): DataListField[] {
  return [
    { key: "name", label: t("debts.col.debt"), required: true, sortable: true, width: "26%" },
    {
      key: "kind",
      label: t("debts.col.kind"),
      sortable: true,
      optional: true,
      filter: KINDS.map((k) => ({ value: k, label: t(`debts.kind.${k}`) })),
    },
    { key: "balance", label: t("debts.col.balance"), type: "amount", sortable: true, width: "16%" },
    { key: "rate", label: t("debts.col.rate"), type: "amount", sortable: true, width: "10%" },
    { key: "payment", label: t("debts.col.payment"), type: "amount", sortable: true, width: "14%" },
    { key: "payoff", label: t("debts.col.payoff"), width: "16%" },
    { key: "paid", label: t("debts.col.paid"), width: "18%" },
  ];
}

/** A non-negative decimal string as a text that sorts like the number (no floating point in a money sort). */
const sortable = (amount: string): string => {
  const [whole = "0", fraction = ""] = amount.replace(/^-/, "").split(".");
  return `${whole.padStart(20, "0")}.${fraction.padEnd(8, "0")}`;
};

/** One debt as a record of the list: the cells of the table, the card, the open action and the sort values. */
export function debtRecord(t: Translate, locale: Locale, debt: Debt, payoff: ReactNode): DataListRecord {
  const card = debt.kind === "credit-card";
  const amount = card ? debt.cardMonthlyAmount : debt.monthlyPayment;
  const href = hrefFor(accountSettingsPath(debt.accountId));
  const rate = card || debt.annualRate === null ? "—" : formatPercent(locale, debt.annualRate, { digits: 1 });
  return {
    id: debt.accountId,
    label: debt.name,
    values: {
      name: debt.name.toLowerCase(),
      kind: debt.kind,
      balance: sortable(debt.balance.amount),
      rate: debt.annualRate === null || card ? null : sortable(debt.annualRate),
      payment: amount === null ? null : sortable(amount.amount),
    },
    cells: {
      name: <DebtName debt={debt} />,
      kind: t(`debts.kind.${debt.kind}`),
      balance: money(locale, debt.balance),
      rate,
      payment: amount === null ? "—" : money(locale, amount),
      payoff,
      paid: card && amount === null ? "—" : <PaidBar debt={debt} />,
    },
    card: {
      title: debt.name,
      meta: [
        t(`debts.kind.${debt.kind}`),
        rate === "—" ? null : `${t("debts.col.rate")}: ${rate}`,
        amount === null ? null : `${t("debts.col.payment")}: ${money(locale, amount)}`,
        debt.base?.payoffMonth
          ? `${t("debts.col.payoff")}: ${formatMonth(locale, debt.base.payoffMonth)}`
          : null,
      ]
        .filter((x): x is string => x !== null)
        .join(" · "),
      href,
      amount: { value: debt.balance.amount, currency: debt.balance.currency },
    },
    actions: [
      {
        id: "open",
        label: t("debts.openAccount.named", { name: debt.name }),
        short: t("debts.openAccount"),
        ariaLabel: t("debts.openAccount.named", { name: debt.name }),
        icon: "chevron-right",
        href,
      },
    ],
  };
}
