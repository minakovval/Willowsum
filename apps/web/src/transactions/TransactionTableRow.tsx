import { formatLocaleOf, type Locale, type Translate } from "@willowsum/i18n";
import { transactionTableCells, type TableRow } from "@willowsum/ui";
import { hrefFor } from "../routing/useHashPath.ts";
import { transactionPath } from "../routing/routes.ts";
import type { ListRow } from "./list.ts";
import { shownAmount, shownName } from "./shown.ts";

/**
 * One row of the transactions list for the shared CMP-26 Table (DAT-01@PoC FR 1): the cells Отримувач / платник ·
 * Категорія · Рахунок · Дата і час · Тип · Сума (CMP-28's parts) and the name of its selection box.
 */
export function transactionTableRow(t: Translate, locale: Locale, row: ListRow, compact = false): TableRow {
  const { item } = row;
  // FIN-03@PoC FR 13: the shown name — an own transfer's other account, else merchant → counterparty → the bank's
  // description as is; «Без контрагента» only when all are empty.
  const merchant = shownName(item, t("accountCard.tx.noCounterparty"));
  const shown = shownAmount(item);
  // IMP-03 FR 22, BUD-21 FR 16: a one-sided transfer confirmed «Це переказ» is shown as «Переказ» (type, mark) whatever
  // category it keeps; a flagged one (not confirmed yet) still counts as usual.
  const isTransfer = item.transfer !== null || item.oneSidedTransfer?.state === "marked";
  return {
    id: item.id,
    selectLabel: t("transactionRow.select", { name: merchant }),
    cells: transactionTableCells({
      withAsset: false,
      compact,
      merchant,
      date: item.date,
      time: timeOf(locale, item.recordedAt),
      category: row.category,
      account: row.account,
      amount: shown.amount,
      ...(shown.secondary ? { secondaryAmount: shown.secondary } : {}),
      noRate: shown.noRate,
      pending: item.status === "pending",
      bankProcessing: item.bankStatus === "processing",
      possibleDuplicate: row.possibleDuplicate,
      fromGoal: item.fromGoal,
      // The type column says «переказ»: no mark beside the name (canvas ScreenTransactions, rule 3).
      transfer: false,
      type: isTransfer ? "transfer" : item.type,
      split: item.split ? (item.split.mode === "months" ? item.split.parts.length : true) : undefined,
      tags: item.tags.map((tag) => tag.name),
      note: item.note !== null && item.note !== "",
      href: hrefFor(transactionPath(item.id)),
    }),
  };
}

/** The time under the date: when the transaction was recorded, in the browser's time zone («09:14»). */
function timeOf(locale: Locale, instant: string): string | undefined {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return undefined;
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { hour: "2-digit", minute: "2-digit" }).format(at);
}
