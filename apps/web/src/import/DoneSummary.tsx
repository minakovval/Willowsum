import { useMemo, useState } from "react";
import { formatDate, formatNumber, useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import { DecisionList, KpiTileRow, type DecisionItem, type KpiRowItem } from "@willowsum/ui";
import { ACCOUNTS, suggestionsPath, TRANSACTIONS } from "../routing/routes.ts";
import { filteredTransactionsPath } from "../transactions/filters.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  categoryFigures,
  isOpenable,
  listedItems,
  openItems,
  pairFigures,
  type ItemId,
  type OpenItemId,
} from "./doneModel.ts";
import { madeCategories, MadeAccountsTable, MadeCategoriesTable } from "./DoneTables.tsx";
import { ImportPairsTable, ImportTransactionsTable } from "./DoneWritten.tsx";
import type { DoneState } from "./useDone.ts";
import type { ErrorFiles } from "./useErrorFiles.ts";
import type { BatchResult } from "./resultApi.ts";
import { plural, tilesOf } from "./resultModel.ts";

export const ITEM_TITLE_KEY = {
  history: "importDone.item.history",
  pairs: "importDone.item.pairs",
  doubtful: "importDone.item.doubtful",
  errors: "importDone.item.errors",
  balances: "importDone.item.balances",
  uncategorized: "importDone.item.uncategorized",
} as const satisfies Record<ItemId, MessageKey>;
const ITEM_ACTION = {
  history: "importDone.item.history.action",
  pairs: "importDone.item.pairs.action",
  doubtful: "importDone.item.doubtful.action",
  errors: "importDone.item.errors.action",
  balances: "importDone.item.balances.action",
  uncategorized: "importDone.item.uncategorized.action",
} as const satisfies Record<ItemId, MessageKey>;
/** One plain sentence under an open item: what to do, and what happens while it is left. */
const ITEM_HINT = {
  history: "importDone.item.history.hint",
  pairs: "importDone.item.pairs.hint",
  doubtful: "importDone.item.doubtful.hint",
  balances: "importDone.item.balances.hint",
  uncategorized: "importDone.item.uncategorized.hint",
} as const satisfies Record<OpenItemId, MessageKey>;
const COUNT_BASE = {
  history: "importDone.rules",
  pairs: "importDone.pairs",
  doubtful: "importDone.pairs",
  errors: "importDone.errorRows",
  balances: "importDone.accountsCount",
  uncategorized: "importDone.transactions",
} as const;
/**
 * IMP-08@main-flows FR 14 (G17; canvas «Готово» of the v2 board, Q-073): the row of four toggle tiles (CMP-70) and
 * the list «Лишилось вирішити» (the shared «Список рішень»). Every open item leads to its own page — nothing is confirmed
 * here (FR 14, ПВ-24, ПВ-36); «Рядки, які не імпортовано» is shown done and only downloads its file. The order: pairs to confirm, doubtful merges, accounts without a balance, rows without a
 * category, the rows not imported. The first item «Правила з історії» (BUD-21@main-flows FR 8, AC10) is drawn while the import has a finished learning:
 * «Переглянути й прийняти» opens the page of rules with this import as the way back.
 */
export function DoneSummary({
  result,
  done,
  errorFiles,
}: {
  result: BatchResult;
  done: DoneState;
  errorFiles: ErrorFiles;
}) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const { data, counts } = done;

  const tiles = tilesOf(result.result.counts);
  const written = tiles.created + tiles.replaced;
  const made = data?.accounts ?? null;
  // The panel names the categories, so the tile is read only with their names (no names needed for none).
  const groups = data?.categoryGroups ?? null;
  const created = data?.categories && (data.categories.length === 0 || groups) ? data.categories : null;
  const cats = created ? categoryFigures(created) : null;
  const pairs = data ? pairFigures(data.followUp, data.proposals) : null;
  const error = { state: "error" as const, onRetry: done.reload, errorText: t("importDone.tile.error") };

  const groupsNote =
    cats && cats.newGroups > 0 ? t("importDone.tile.categories.note", { count: num(cats.newGroups) }) : "";

  // What is in the space now; the record of the apply while it is not read.
  const count = data?.written?.count ?? written;
  const { from, to } = data?.written ?? {};
  const period = from && to ? [...new Set([from, to])].map((d) => formatDate(locale, d)).join(" – ") : "";

  const rows = useMemo<KpiRowItem[]>(() => {
    const out: KpiRowItem[] = [
      {
        id: "transactions",
        label: t("importDone.tile.transactions"),
        icon: "transactions",
        value: num(count),
        name: `${t("importDone.tile.transactions")}: ${num(count)}${period ? `, ${period}` : ""}`,
        note: data && !data.written ? t("importDone.tile.transactions.error") : period,
        ...(data?.written && data.written.count > 0
          ? {
              detail: (
                <ImportTransactionsTable
                  batchId={result.batch.id}
                  first={data.written}
                  space={data.space ?? []}
                  groups={data.categoryGroups ?? []}
                />
              ),
            }
          : {}),
      },
      made
        ? {
            id: "accounts",
            label: t("importDone.tile.accounts"),
            icon: "accounts",
            value: num(made.length),
            name: `${t("importDone.tile.accounts")}: ${num(made.length)}`,
            // «N без залишку» is not known (the API has no flag): no caption. With 0 the tile is not pressable.
            note: "",
            ...(made.length === 0
              ? {}
              : { detail: <MadeAccountsTable made={made} counts={data?.written?.accounts} /> }),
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
            note: groupsNote,
            name: `${t("importDone.tile.categories")}: ${num(cats.categories)}${groupsNote ? `, ${groupsNote}` : ""}`,
            ...(cats.categories === 0
              ? {}
              : {
                  detail: (
                    <MadeCategoriesTable
                      rows={madeCategories(created!, groups ?? [])}
                      counts={data?.written?.categories}
                    />
                  ),
                }),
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
    // IMP-03@PoC FR 17: the server gives the figure only while the system joins pairs itself.
    const joined = data?.followUp.joinedPairs ?? 0;
    const joinedNote = joined > 0 ? t("importDone.tile.pairs.joined", { count: num(joined) }) : null;
    const pairsValue = pairCountText(t, num(toConfirm), pairs?.more ?? false);
    const pairsName = pairs?.more
      ? t("importDone.tile.pairs.more", { count: num(toConfirm) })
      : `${t("importDone.tile.pairs")}: ${num(toConfirm)}`;
    out.push({
      id: "pairs",
      label: t("importDone.tile.pairs"),
      icon: "transactions",
      value: pairsValue,
      name: joinedNote ? `${pairsName}, ${joinedNote}` : pairsName,
      // Always a number: an empty `note` and no `empty` state, so the tile draws no «—» in its place.
      note: joinedNote ?? "",
      // FR 14: a tile with 0 is not pressable. Its table is read only; while the pairs are not read it leads to «Пари».
      ...(toConfirm === 0 && !pairs?.more
        ? {}
        : data?.pairs && data.pairs.items.length > 0
          ? { detail: <ImportPairsTable pairs={data.pairs} space={data.space ?? []} /> }
          : { href: hrefFor(`${TRANSACTIONS.path}/pairs`) }),
      ...(done.loading && !data ? { state: "loading" as const } : {}),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, locale, written, made, cats, pairs, done.loading, data]);

  const listed = listedItems(counts, done.seen, done.categorizing);
  const firstOpen = listed.find((i) => !i.done && !i.waiting)?.id;
  const items: DecisionItem[] = listed.map(({ id, done: isDone, waiting }) => {
    const asks = isOpenable(id);
    if (waiting)
      return {
        id,
        title: t(ITEM_TITLE_KEY[id]),
        count: "",
        description: t("importDone.item.uncategorized.sorting", {
          count: num(done.categorizing),
          total: num(count),
        }),
        state: "pending",
        waiting,
        actionLabel: t(ITEM_ACTION[id]),
      };
    const n = num(counts[id]);
    return {
      id,
      title: t(ITEM_TITLE_KEY[id]),
      // The number stands once, on the right with its unit; skipped rows keep theirs though the item is done.
      count:
        isDone && asks
          ? ""
          : id === "pairs" && pairs?.more
            ? pairCountText(t, n, true)
            : plural(t, locale, COUNT_BASE[id], counts[id], n),
      description: !asks ? t("importDone.item.errors.why") : isDone ? undefined : t(ITEM_HINT[id]),
      state: isDone ? "done" : id === firstOpen ? "current" : "pending",
      actionLabel: isDone && asks ? t("importDone.item.change") : t(ITEM_ACTION[id]),
    };
  });

  return (
    <>
      <KpiTileRow label={t("importDone.tiles.label")} tiles={rows} />
      <CategorizingAnnouncement waiting={done.categorizing} left={data?.followUp.uncategorized ?? 0} />
      <div className="imp-done-list">
        <DecisionList
          items={items}
          loading={done.loading && !data}
          onAction={(id) =>
            isOpenable(id as ItemId)
              ? window.location.assign(hrefFor(nextPath(id as OpenItemId, result.batch.id)))
              : downloadErrors(errorFiles)
          }
        />
        {/* The order matters only while two or more items wait. */}
        {openItems(counts).length >= 2 ? <p className="imp-note">{t("importDone.list.hint")}</p> : null}
      </div>
    </>
  );
}

/** Said politely once when the categorisation starts to show and once when it ends, not at every read. */
function CategorizingAnnouncement({ waiting, left }: { waiting: number; left: number }) {
  const { t, locale } = useI18n();
  const [said, setSaid] = useState({ active: false, text: "" });
  const active = waiting > 0;
  if (active !== said.active) {
    const num = (n: number) => formatNumber(locale, String(n));
    setSaid({
      active,
      text: active
        ? t("importDone.categorizing.start", { count: num(waiting) })
        : left > 0
          ? t("importDone.categorizing.endLeft", { count: num(left) })
          : t("importDone.categorizing.end"),
    });
  }
  return (
    <p className="ws-visually-hidden" role="status">
      {said.text}
    </p>
  );
}

/** «N», or «понад N» when the server has more proposals than it counted. */
export const pairCountText = (t: Translate, count: string, more: boolean): string =>
  more ? t("importDone.over", { count }) : count;

/** Where an open item leads: each to its own page (FR 14); «Без категорії» to the list of transactions with the filter «без категорії» (ПВ-36, BUD-12@main-flows AC1), not «До розбору». */
export const nextPath = (id: OpenItemId, batchId: string): string =>
  id === "history"
    ? suggestionsPath(batchId)
    : id === "pairs"
      ? `${TRANSACTIONS.path}/pairs`
      : id === "doubtful"
        ? `${TRANSACTIONS.path}/review`
        : id === "balances"
          ? ACCOUNTS.path
          : filteredTransactionsPath({ uncategorized: true });

/**
 * IMP-14@main-flows FR 2, IMP-08@main-flows FR 14: «Завантажити» of «Рядки, які не імпортовано» — one file with error
 * rows opens its error file (signed link); several files — the focus goes to their buttons on this step, one per file.
 */
export function downloadErrors(errors: ErrorFiles): void {
  const [only, ...rest] = errors.files;
  if (only && rest.length === 0) void errors.open(only);
  else document.querySelector<HTMLElement>(".imp-result-errors button")?.focus();
}
