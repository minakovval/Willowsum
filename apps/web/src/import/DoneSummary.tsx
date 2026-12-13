import { useMemo } from "react";
import { formatMoney, formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, DecisionList, KpiTileRow, Table, type DecisionItem, type KpiRowItem } from "@willowsum/ui";
import { accountPath, ACCOUNTS, TRANSACTIONS } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { categoryFigures, lacksBalance, listedItems, pairFigures, type ItemId } from "./doneModel.ts";
import type { DoneState } from "./useDone.ts";
import type { BatchResult } from "./resultApi.ts";
import { plural, tilesOf } from "./resultModel.ts";

export const ITEM_TITLE_KEY = {
  pairs: "importDone.item.pairs",
  doubtful: "importDone.item.doubtful",
  balances: "importDone.item.balances",
  uncategorized: "importDone.item.uncategorized",
} as const satisfies Record<ItemId, MessageKey>;
const ITEM_ACTION = {
  pairs: "importDone.item.pairs.action",
  doubtful: "importDone.item.doubtful.action",
  balances: "importDone.item.balances.action",
  uncategorized: "importDone.item.uncategorized.action",
} as const satisfies Record<ItemId, MessageKey>;
const COUNT_BASE = {
  pairs: "importDone.pairs",
  doubtful: "importDone.pairs",
  balances: "importDone.accountsCount",
  uncategorized: "importDone.transactions",
} as const;
const KIND = {
  current: "accounts.kind.current",
  savings: "accounts.kind.savings",
  deposit: "accounts.kind.deposit",
  cash: "accounts.kind.cash",
  "credit-card": "accounts.kind.creditCard",
  loan: "accounts.kind.loan",
} as const satisfies Record<string, MessageKey>;

/**
 * IMP-08@main-flows FR 14 (G17; canvas «Готово» of the v2 board, Q-073): the row of four toggle tiles (CMP-70) and
 * the list «Лишилось вирішити» (the shared «Список рішень»). Every item leads to its own page — nothing is confirmed here
 * (FR 14, ПВ-24, ПВ-36). The order: pairs to confirm, doubtful merges, accounts without a balance, rows without a
 * category. The first item «Правила з історії» waits for the server (G7): it is not drawn until the API gives its count.
 */
export function DoneSummary({ result, done }: { result: BatchResult; done: DoneState }) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const { data, counts } = done;

  const tiles = tilesOf(result.result.counts);
  const written = tiles.created + tiles.replaced;
  const made = data?.accounts ?? null;
  const lacking = made ? made.filter((a) => lacksBalance(a.account)).length : 0;
  const cats = data?.categories ? categoryFigures(data.categories) : null;
  const pairs = data ? pairFigures(data.followUp, data.proposals) : null;
  const error = { state: "error" as const, onRetry: done.reload };

  const rows = useMemo<KpiRowItem[]>(() => {
    const out: KpiRowItem[] = [
      {
        id: "transactions",
        label: t("importDone.tile.transactions"),
        icon: "transactions",
        value: num(written),
        name: `${t("importDone.tile.transactions")}: ${num(written)}`,
        ...(written === 0 ? { state: "empty" as const } : {}),
      },
      made
        ? {
            id: "accounts",
            label: t("importDone.tile.accounts"),
            icon: "accounts",
            value: num(made.length),
            note: t("importDone.tile.accounts.note", { count: num(lacking) }),
            name: `${t("importDone.tile.accounts")}: ${num(made.length)}, ${t("importDone.tile.accounts.note", { count: num(lacking) })}`,
            ...(made.length === 0
              ? { state: "empty" as const }
              : {
                  detail: <MadeAccountsTable made={made} />,
                }),
          }
        : {
            id: "accounts",
            label: t("importDone.tile.accounts"),
            icon: "accounts",
            value: "–",
            name: t("importDone.tile.accounts"),
            ...(done.loading ? { state: "loading" as const } : error),
          },
      cats
        ? {
            id: "categories",
            label: t("importDone.tile.categories"),
            icon: "tag",
            value: num(cats.categories),
            note: t("importDone.tile.categories.note", { count: num(cats.newGroups) }),
            name: `${t("importDone.tile.categories")}: ${num(cats.categories)}, ${t("importDone.tile.categories.note", { count: num(cats.newGroups) })}`,
            ...(cats.categories === 0 ? { state: "empty" as const } : {}),
          }
        : {
            id: "categories",
            label: t("importDone.tile.categories"),
            icon: "tag",
            value: "–",
            name: t("importDone.tile.categories"),
            ...(done.loading ? { state: "loading" as const } : error),
          },
    ];
    const toConfirm = pairs?.toConfirm ?? 0;
    out.push({
      id: "pairs",
      label: t("importDone.tile.pairs"),
      icon: "transactions",
      value: `${num(toConfirm)}${pairs?.more ? "+" : ""}`,
      name: pairs?.more
        ? t("importDone.tile.pairs.more", { count: num(toConfirm) })
        : `${t("importDone.tile.pairs")}: ${num(toConfirm)}`,
      // FR 14: a tile with 0 is not pressable; this one is a link to the tab «Пари» when there is something to confirm.
      ...(toConfirm === 0 ? { state: "empty" as const } : { href: hrefFor(`${TRANSACTIONS.path}/pairs`) }),
      ...(done.loading && !data ? { state: "loading" as const } : {}),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, locale, written, made, lacking, cats, pairs, done.loading, data]);

  const listed = listedItems(counts, done.seen);
  const firstOpen = listed.find((i) => !i.done)?.id;
  const items: DecisionItem[] = listed.map(({ id, done: isDone }) => ({
    id,
    title: t(ITEM_TITLE_KEY[id], { count: num(counts[id]) }),
    count: isDone ? "" : plural(t, locale, COUNT_BASE[id], counts[id], num(counts[id])),
    state: isDone ? "done" : id === firstOpen ? "current" : "pending",
    actionLabel: isDone ? t("importDone.item.change") : t(ITEM_ACTION[id]),
  }));

  return (
    <>
      <KpiTileRow label={t("importDone.tiles.label")} tiles={rows} />
      <div className="imp-done-list">
        <DecisionList
          items={items}
          loading={done.loading && !data}
          onAction={(id) => window.location.assign(hrefFor(nextPath(id as ItemId, done)))}
        />
        <p className="imp-note">{t("importDone.list.hint")}</p>
      </div>
    </>
  );
}

/** Where an item leads: each to its own page (FR 14); «Без категорії» to the list of transactions (ПВ-36), not «До розбору». */
export const nextPath = (id: ItemId, done: DoneState): string =>
  id === "pairs"
    ? `${TRANSACTIONS.path}/pairs`
    : id === "doubtful"
      ? `${TRANSACTIONS.path}/review`
      : id === "balances"
        ? (firstLacking(done) ?? ACCOUNTS.path)
        : TRANSACTIONS.path;

/** The account page to set a balance on: the first account of this import without one. */
function firstLacking(done: DoneState): string | null {
  const a = done.data?.accounts?.find((x) => lacksBalance(x.account));
  return a ? accountPath(a.id) : null;
}

/** «Рахунки» tile detail: the accounts this import made; one without a balance has «Вказати залишок» instead of a sum. */
function MadeAccountsTable({ made }: { made: NonNullable<DoneState["data"]>["accounts"] & object }) {
  const { t, locale } = useI18n();
  return (
    <>
      <p className="imp-note">
        <Button label={t("importDone.accounts.all")} variant="quiet" href={hrefFor(ACCOUNTS.path)} />
      </p>
      <Table
        caption={t("importDone.accounts.label")}
        columns={[
          { key: "account", label: t("importDone.accounts.col.account"), width: "34%" },
          { key: "kind", label: t("importDone.accounts.col.kind"), width: "22%" },
          { key: "currency", label: t("importDone.accounts.col.currency"), width: "14%" },
          { key: "balance", label: t("importDone.accounts.col.balance"), type: "amount", width: "30%" },
        ]}
        rows={made.map((m) => ({
          id: m.id,
          label: m.account.name,
          cells: {
            account: m.account.name || t("importDone.accounts.unnamed"),
            kind: t(KIND[m.account.kind]),
            currency: m.account.currencies.map((c) => c.currency).join(", "),
            balance: lacksBalance(m.account) ? (
              <Button
                label={t("importDone.accounts.setBalance")}
                ariaLabel={`${t("importDone.accounts.setBalance")}: ${m.account.name}`}
                variant="quiet"
                size="sm"
                href={hrefFor(accountPath(m.id))}
              />
            ) : (
              m.account.currencies.map((c) => formatMoney(locale, c.amount.amount, c.currency)).join(" · ")
            ),
          },
        }))}
      />
    </>
  );
}
