import { useState } from "react";
import { formatDate, formatMoney, useI18n } from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { TRANSACTIONS } from "../routing/routes.ts";
import {
  loadImportTransactions,
  type CategoryGroups,
  type ImportPairs,
  type ImportTransactions,
  type SpaceAccounts,
} from "./doneApi.ts";
import { DonePanel } from "./DoneTables.tsx";

/**
 * IMP-08@main-flows FR 13, FR 14: the panels of «Транзакцій записано» and «Пар на підтвердження» — the transactions
 * this import wrote, a page at a time, and its pairs still waiting. Read only: pairs are confirmed on the tab «Пари»
 * (IMP-03@main-flows FR 4).
 */
type Item = ImportTransactions["items"][number];

function useAccountName(space: SpaceAccounts) {
  const { t } = useI18n();
  const names = new Map(space.map((a) => [a.id, a.name]));
  return (id: string) => names.get(id) || t("importDone.accounts.unnamed");
}

export function ImportTransactionsTable({
  batchId,
  first,
  space,
  groups,
}: {
  batchId: string;
  first: ImportTransactions;
  space: SpaceAccounts;
  groups: CategoryGroups;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const account = useAccountName(space);
  // The pages after the first, of that very read: a new read of the step starts the list again.
  const [more, setMore] = useState<{ of: ImportTransactions; items: Item[]; next: string | null }>();
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const own = more?.of === first ? more : { of: first, items: [], next: first.nextCursor };
  const categories = new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, c.name] as const)));
  const categoryOf = (i: Item) =>
    i.kind === "transfer"
      ? t("importDone.transactions.transfer")
      : i.kind === "split"
        ? t("importDone.transactions.split")
        : i.categoryId
          ? (categories.get(i.categoryId) ?? "–")
          : t("transactionRow.uncategorized");

  const next = async (cursor: string) => {
    setState("loading");
    const got = await loadImportTransactions(api, batchId, cursor).catch(() => null);
    if (!got?.ok) return setState("error");
    setMore({ of: first, items: [...own.items, ...got.data.items], next: got.data.nextCursor });
    setState("idle");
  };

  return (
    <>
      <DonePanel
        link={t("importDone.transactions.all")}
        href={TRANSACTIONS.path}
        caption={t("importDone.transactions.label")}
        columns={[
          { key: "date", label: t("importDone.col.date"), width: "14%" },
          { key: "description", label: t("importDone.transactions.col.description"), width: "30%" },
          { key: "account", label: t("importDone.accounts.col.account"), width: "22%" },
          { key: "category", label: t("importDone.categories.col.category"), width: "18%" },
          { key: "amount", label: t("importDone.col.amount"), type: "amount", width: "16%" },
        ]}
        rows={[...first.items, ...own.items].map((i) => ({
          id: i.id,
          label: i.description ?? formatDate(locale, i.date),
          text: "",
          cells: {
            date: formatDate(locale, i.date),
            description: i.description ?? "–",
            account: account(i.accountId),
            category: categoryOf(i),
            amount: formatMoney(locale, i.amount.amount, i.amount.currency),
          },
        }))}
      />
      {state === "error" ? (
        <p className="imp-note" role="alert">
          {t("importDone.tile.error")}
        </p>
      ) : null}
      {own.next ? (
        <Button
          label={t("importDone.transactions.more")}
          variant="secondary"
          loading={state === "loading"}
          onClick={() => void next(own.next!)}
        />
      ) : null}
    </>
  );
}

export function ImportPairsTable({ pairs, space }: { pairs: ImportPairs; space: SpaceAccounts }) {
  const { t, locale } = useI18n();
  const account = useAccountName(space);
  const money = (m: Item["amount"]) => formatMoney(locale, m.amount.replace(/^-/, ""), m.currency);
  return (
    <DonePanel
      link={t("importDone.pairs.open")}
      href={`${TRANSACTIONS.path}/pairs`}
      search={t("importDone.accounts.search")}
      caption={t("importDone.pairs.label")}
      columns={[
        { key: "date", label: t("importDone.col.date"), width: "16%" },
        { key: "from", label: t("importDone.pairs.col.from"), width: "30%" },
        { key: "to", label: t("importDone.pairs.col.to"), width: "30%" },
        { key: "amount", label: t("importDone.col.amount"), type: "amount", width: "24%" },
      ]}
      rows={pairs.items.map((p) => {
        // The earlier side's date (IMP-03 edge case 1); two amounts only where the sides differ (an exchange, a fee).
        const date = formatDate(locale, [p.outflow.date, p.inflow.date].sort()[0]!);
        const [out, into] = [money(p.outflow.amount), money(p.inflow.amount)];
        const [from, to] = [account(p.outflow.accountId), account(p.inflow.accountId)];
        return {
          id: `${p.outflow.transactionId}:${p.inflow.transactionId}`,
          label: `${from} → ${to}`,
          text: `${from} ${to}`,
          cells: { date, from, to, amount: out === into ? out : `${out} → ${into}` },
        };
      })}
    />
  );
}
