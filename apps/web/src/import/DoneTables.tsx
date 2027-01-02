import { useState, type ReactNode } from "react";
import { formatMoney, formatNumber, useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import { Button, Field, Icon, Table, type TableColumn, type TableRow } from "@willowsum/ui";
import { ACCOUNTS, CATEGORIES_SETTINGS_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { CategoryGroups, CreatedCategories, ImportTransactions } from "./doneApi.ts";
import type { MadeAccount } from "./doneModel.ts";

/**
 * IMP-08@main-flows FR 14: the panels under the tiles of «Готово» — only what this import made. Above each a link to the
 * full page; with 40 rows or more a search field, and the table scrolls inside the panel.
 */
const SEARCH_FROM = 40;

interface PanelRow extends TableRow {
  /** What the search looks in. */
  readonly text: string;
}

export function DonePanel({
  link,
  href,
  search,
  caption,
  columns,
  rows,
}: {
  /** Absent — the page already leads to the full list. */
  link?: string;
  href?: string;
  /** Absent — the rows are a page of more, and a search over a page would mislead. */
  search?: string;
  caption: string;
  columns: readonly TableColumn[];
  rows: readonly PanelRow[];
}) {
  const { locale } = useI18n();
  const [query, setQuery] = useState("");
  const long = rows.length >= SEARCH_FROM;
  const wanted = query.trim().toLocaleLowerCase(locale);
  const found = wanted ? rows.filter((r) => r.text.toLocaleLowerCase(locale).includes(wanted)) : rows;
  return (
    <>
      {link && href ? (
        <p className="imp-note">
          <Button label={link} variant="quiet" href={hrefFor(href)} />
        </p>
      ) : null}
      {long && search ? (
        <Field
          label={search}
          labelHidden
          size="search"
          type="search"
          placeholder={search}
          prefix={<Icon name="search" size={16} />}
          value={query}
          onChange={setQuery}
          className="imp-done-search"
        />
      ) : null}
      <div className={long ? "imp-done-scroll" : undefined} {...(long ? { tabIndex: 0 } : {})}>
        <Table caption={caption} columns={columns} rows={found} />
      </div>
    </>
  );
}

const KIND = {
  current: "accounts.kind.current",
  savings: "accounts.kind.savings",
  deposit: "accounts.kind.deposit",
  cash: "accounts.kind.cash",
  "credit-card": "accounts.kind.creditCard",
  loan: "accounts.kind.loan",
} as const satisfies Record<string, MessageKey>;

/** «Транзакцій» of an account or a category this import made; «–» while the transactions are not read. */
const countOf = (
  counts: readonly (readonly [string, number])[] | undefined,
  id: string,
  locale: Locale,
): string => (counts ? formatNumber(locale, String(new Map(counts).get(id) ?? 0)) : "–");

/** «Рахунки» tile detail: the accounts this import made; the balance is always shown, in full. */
export function MadeAccountsTable({
  made,
  counts,
}: {
  made: readonly MadeAccount[];
  counts: ImportTransactions["accounts"] | undefined;
}) {
  const { t, locale } = useI18n();
  return (
    <DonePanel
      link={t("importDone.accounts.all")}
      href={ACCOUNTS.path}
      search={t("importDone.accounts.search")}
      caption={t("importDone.accounts.label")}
      columns={[
        { key: "account", label: t("importDone.accounts.col.account"), width: "30%" },
        { key: "kind", label: t("importDone.accounts.col.kind"), width: "18%" },
        { key: "currency", label: t("importDone.accounts.col.currency"), width: "12%" },
        { key: "count", label: t("importDone.col.count"), type: "amount", width: "14%" },
        { key: "balance", label: t("importDone.accounts.col.balance"), type: "amount", width: "26%" },
      ]}
      rows={made.map((m) => {
        const name = m.account.name || t("importDone.accounts.unnamed");
        const balances: ReactNode = m.account.currencies.map((c) => (
          <span key={c.currency} className="imp-done-balance">
            {formatMoney(locale, c.amount.amount, c.currency)}
          </span>
        ));
        return {
          id: m.id,
          label: name,
          text: name,
          cells: {
            account: name,
            kind: t(KIND[m.account.kind]),
            currency: m.account.currencies.map((c) => c.currency).join(", "),
            count: countOf(
              counts?.map((c) => [c.accountId, c.count]),
              m.id,
              locale,
            ),
            balance: <span className="imp-done-balances">{balances}</span>,
          },
        };
      })}
    />
  );
}

/** The categories this import made, with their names; a group the import started is marked. */
export function madeCategories(
  created: CreatedCategories,
  groups: CategoryGroups,
): { id: string; name: string; group: string; newGroup: boolean }[] {
  const byId = new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, { c, g }] as const)));
  return created.flatMap((made) => {
    const found = byId.get(made.categoryId);
    return found
      ? [{ id: made.categoryId, name: found.c.name, group: found.g.name, newGroup: made.groupMade }]
      : [];
  });
}

/** «Категорій створено» tile detail. */
export function MadeCategoriesTable({
  rows,
  counts,
}: {
  rows: ReturnType<typeof madeCategories>;
  counts: ImportTransactions["categories"] | undefined;
}) {
  const { t, locale } = useI18n();
  return (
    <DonePanel
      link={t("importDone.categories.all")}
      href={CATEGORIES_SETTINGS_PATH}
      search={t("importDone.categories.search")}
      caption={t("importDone.categories.label")}
      columns={[
        { key: "category", label: t("importDone.categories.col.category"), width: "44%" },
        { key: "group", label: t("importDone.categories.col.group"), width: "40%" },
        { key: "count", label: t("importDone.col.count"), type: "amount", width: "16%" },
      ]}
      rows={rows.map((r) => ({
        id: r.id,
        label: r.name,
        text: `${r.name} ${r.group}`,
        cells: {
          category: r.name,
          group: r.newGroup ? t("importDone.categories.newGroup", { group: r.group }) : r.group,
          count: countOf(
            counts?.map((c) => [c.categoryId, c.count]),
            r.id,
            locale,
          ),
        },
      }))}
    />
  );
}
