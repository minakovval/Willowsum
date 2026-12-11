import { formatLocaleOf, type Locale, type Translate } from "@willowsum/i18n";
import { transactionTableCells, type TableRow } from "@willowsum/ui";
import { hrefFor } from "../routing/useHashPath.ts";
import { transactionPath } from "../routing/routes.ts";
import type { ListRow } from "./list.ts";

/**
 * One row of the transactions list for the shared CMP-26 Table (DAT-01@PoC FR 1): the cells Отримувач / платник ·
 * Категорія · Рахунок · Дата і час · Тип · Сума (CMP-28's parts) and the name of its selection box.
 */
export function transactionTableRow(t: Translate, locale: Locale, row: ListRow, compact = false): TableRow {
  const { item } = row;
  // FIN-03@PoC FR 13: the shown name is the first non-empty of merchant → counterparty → the bank's description as is;
  // «Без контрагента» only when all are empty. The list item carries no merchant yet (server follow-up).
  const merchant = recordName(item, t("accountCard.tx.noCounterparty"));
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
      amount: { value: item.amount.amount, currency: item.amount.currency },
      pending: item.status === "pending",
      fromGoal: item.fromGoal,
      transfer: isTransfer,
      type: isTransfer ? "transfer" : item.type,
      split: item.split ? (item.split.mode === "months" ? item.split.parts.length : true) : undefined,
      tags: item.tags.map((tag) => tag.name),
      note: item.note !== null && item.note !== "",
      href: hrefFor(transactionPath(item.id)),
    }),
  };
}

/** The name of a record: the counterparty, else the bank's description as it is, else `none`. */
export function recordName(
  item: Pick<ListRow["item"], "counterparty" | "bankDescription">,
  none: string,
): string {
  for (const text of [item.counterparty, item.bankDescription]) if (text && text.trim() !== "") return text;
  return none;
}

/** The time under the date: when the transaction was recorded, in the browser's time zone («09:14»). */
function timeOf(locale: Locale, instant: string): string | undefined {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return undefined;
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { hour: "2-digit", minute: "2-digit" }).format(at);
}
