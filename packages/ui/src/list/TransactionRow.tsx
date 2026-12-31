import { formatDate, useI18n, type Locale, type MessageKey, type Translate } from "@willowsum/i18n";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref } from "react";
import { Badge, type BadgeTone } from "../badge/Badge.tsx";
import { Button } from "../button/Button.tsx";
import { CategoryDisc, CategoryGlyph, type CategoryCard } from "../icons/CategoryIcon.tsx";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { IconButton } from "../icons/IconButton.tsx";
import { useHideAmounts } from "../privacy/HideAmounts.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { useTooltip } from "../tooltip/Tooltip.tsx";
import type { TableColumn } from "../table/Table.tsx";
import {
  RowAmount,
  RowCheckbox,
  RowOpenArea,
  spokenRowAmount,
  useIsCut,
  type RowMoney,
  type RowOpen,
} from "./rowParts.tsx";

/**
 * The category of a transaction: its name and its circle — `card`, the colour and icon of the category itself
 * (BUD-01@PoC FR 10); without it (the gallery) an icon on a chart palette tone 1–8 or the service «Переказ».
 */
export interface TransactionCategory {
  name: string;
  card?: CategoryCard | undefined;
  icon?: IconName | undefined;
  /** The category's icon name as the data has it (BUD-01@PoC FR 10); design v2 draws it. */
  categoryIcon?: string | undefined;
  tone?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | "transfer" | undefined;
}

/** The type of a transaction as the list tags it. */
export type TransactionType = "expense" | "income" | "transfer" | "refund";

const TYPE_TEXT: Record<TransactionType, MessageKey> = {
  expense: "transactionRow.type.expense",
  income: "transactionRow.type.income",
  transfer: "transactionRow.type.transfer",
  refund: "transactionRow.type.refund",
};

export interface TransactionRowProps extends RowOpen {
  /** The merchant's name, one line; the initials on a grey tile come from it (there are no logos in PoC). */
  merchant: string;
  /** The calendar date, `YYYY-MM-DD`. */
  date: string;
  /** `null` or nothing: the dashed «Без категорії» chip, without an icon. */
  category?: TransactionCategory | null | undefined;
  /** A decimal string with its sign: spending «-42.90» (shown with a real minus), income «2400.00» (shown with «+»). */
  amount: RowMoney;
  /** Money in carries «+». Default: yes, unless the row is a transfer (`transfer` or `type="transfer"`). */
  plusSign?: boolean | undefined;
  /**
   * FIN-03@PoC FR 13 (E-2): the amount in the record's own currency, shown smaller under `amount` when `amount` is
   * the converted one (the space currency). Nothing: one line.
   */
  secondaryAmount?: RowMoney | undefined;
  /** FIN-03@PoC FR 13: no rate on the date — `amount` is in the record's currency and «немає курсу» stands under it. */
  noRate?: boolean | undefined;
  /** Needs review: a 6 px left stripe, the «! Перевірити» badge instead of the category, «Підтвердити» and «Змінити категорію». */
  review?: boolean | undefined;
  /** The bank authorised but did not post the operation; the amount may change. */
  pending?: boolean | undefined;
  possibleDuplicate?: boolean | undefined;
  /** BUD-06@PoC FR 9: an expense paid from a savings goal — the mark «з цілі». */
  fromGoal?: boolean | undefined;
  /** A transfer between own accounts. */
  transfer?: boolean | undefined;
  /** FIN-03@PoC FR 13: the type tag next to the amount — «витрата», «дохід» or «переказ». Nothing: no tag. */
  type?: TransactionType | undefined;
  /** Split: `true`, or the number of months it is split into («розділено на 3 міс.»). */
  split?: boolean | number | undefined;
  /** Tags: an icon whose tooltip lists them. */
  tags?: readonly string[] | undefined;
  /** Has a note: an icon. */
  note?: boolean | undefined;
  /** «Підтвердити»: the button is busy until the returned promise settles; the consumer removes the row after the server confirmed. */
  onConfirm?: (() => unknown) | undefined;
  onChangeCategory?: (() => void) | undefined;
  /** «Об’єднати» of a possible duplicate. */
  onMerge?: (() => void) | undefined;
  /** `list` (a list and the «До розбору» queue) or `table` (the columns of the transactions table). */
  layout?: "list" | "table" | undefined;
  /** Table columns «Актив», «Рахунок» and the time under the date. */
  asset?: string | undefined;
  /** The table has the «Актив» column (CMP-28); the list «Транзакції» of FIN-03@PoC FR 13 has none. */
  withAsset?: boolean | undefined;
  account?: string | undefined;
  time?: string | undefined;
  /**
   * FIN-03@PoC FR 13 (E-4, remark 29): the compact table beside the open detail panel — the name with «date · account»
   * under it; the columns «Рахунок» and «Дата і час» are left out (`useTransactionTableColumns({ compact })`).
   */
  compact?: boolean | undefined;
  /** The table's selection checkbox. */
  selected?: boolean | undefined;
  onSelectedChange?: ((selected: boolean) => void) | undefined;
  loading?: boolean | undefined;
}

/** «Сільпо» → «С», «ФОП Іваненко» → «ФІ»: the first letters of the first two words. */
export function merchantInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => Array.from(w)[0]?.toUpperCase() ?? "")
    .join("");
}

/** The category chip of a transaction (CMP-28): its icon on the coloured circle and the name; `null` — the dashed «Без категорії». */
export function CategoryChip({ category }: { category: TransactionCategory | null | undefined }) {
  const { t } = useI18n();
  const nameRef = useRef<HTMLSpanElement>(null);
  const cut = useIsCut([nameRef], category?.name ?? "");
  const { triggerProps, tooltip } = useTooltip(category?.name ?? "", cut);
  if (!category)
    return <span className="ws-tx-category ws-tx-category-none">{t("transactionRow.uncategorized")}</span>;
  const fallback = category.icon ?? "other";
  // A cut chip lies above the row's link, for its tooltip: a click on it is handed on to that link.
  const openRow = (e: MouseEvent<HTMLSpanElement>) => {
    if (e.currentTarget.closest(".ws-row-open")) return;
    const row = e.currentTarget.closest(".ws-dtable-row, .ws-tx-row");
    row?.querySelector(".ws-row-open")?.dispatchEvent(new window.MouseEvent("click", e.nativeEvent));
  };
  return (
    <span {...triggerProps} className="ws-tx-category" onClick={cut ? openRow : undefined}>
      {category.card ? (
        <span className="ws-tx-category-dot" data-tone="card" aria-hidden="true">
          <CategoryDisc {...category.card} />
        </span>
      ) : (
        <span className="ws-tx-category-dot" data-tone={category.tone ?? "transfer"} aria-hidden="true">
          {category.categoryIcon === undefined ? (
            <Icon name={fallback} size={16} />
          ) : (
            <CategoryGlyph category={category.categoryIcon} fallback={fallback} />
          )}
        </span>
      )}
      <span ref={nameRef} className="ws-tx-category-name">
        {category.name}
      </span>
      {tooltip}
    </span>
  );
}

/** The «тег» mark: its tooltip lists the tags (CMP-28 «Будова»); the tags are also in the row's accessible name. */
function TagsMark({ tags }: { tags: readonly string[] }) {
  const { t } = useI18n();
  const { triggerProps, tooltip } = useTooltip(t("transactionRow.tags", { tags: tags.join(", ") }));
  return (
    <>
      <span {...triggerProps} className="ws-tx-mark">
        <Icon name="tag" size={16} />
      </span>
      {tooltip}
    </>
  );
}

type Mark = { text: string; tone: BadgeTone };

/** The marks beside the merchant, in the card's order; no others (CMP-28 «Будова»). */
function transactionMarks(
  t: Translate,
  p: Pick<TransactionRowProps, "pending" | "possibleDuplicate" | "split" | "transfer" | "fromGoal">,
): Mark[] {
  const marks: Mark[] = [];
  if (p.pending) marks.push({ text: t("transactionRow.pending"), tone: "info" });
  if (p.possibleDuplicate) marks.push({ text: t("transactionRow.possibleDuplicate"), tone: "attention" });
  if (p.split)
    marks.push({
      text:
        typeof p.split === "number"
          ? t("transactionRow.splitMonths", { count: p.split })
          : t("transactionRow.split"),
      tone: "neutral",
    });
  if (p.transfer) marks.push({ text: t("transactionRow.transfer"), tone: "neutral" });
  if (p.fromGoal) marks.push({ text: t("transactionRow.fromGoal"), tone: "neutral" });
  return marks;
}

/** CMP-28 «Вміст»: money in carries «+»; a transfer between own accounts keeps the bare number. */
function showsPlus(p: Pick<TransactionRowProps, "plusSign" | "transfer" | "type">): boolean {
  return p.plusSign ?? !(p.transfer || p.type === "transfer");
}

/** The row's accessible name: one sentence with everything the row shows (CMP-27 «Клавіатура і екранний читач»). */
function transactionName(
  t: Translate,
  locale: Locale,
  hidden: boolean,
  marks: readonly Mark[],
  p: Pick<
    TransactionRowProps,
    | "merchant"
    | "date"
    | "category"
    | "amount"
    | "secondaryAmount"
    | "noRate"
    | "transfer"
    | "plusSign"
    | "review"
    | "type"
    | "tags"
    | "note"
    | "asset"
    | "account"
    | "time"
  > & { table: boolean; withAsset: boolean },
): string {
  const tagList = p.tags?.length ? p.tags : undefined;
  return [
    p.merchant,
    formatDate(locale, p.date),
    p.table && p.time,
    p.category?.name ?? t("transactionRow.uncategorized"),
    p.table && p.withAsset && p.asset,
    p.table && p.account,
    spokenRowAmount(locale, t, hidden, p.amount, showsPlus(p)),
    p.secondaryAmount &&
      t("transactionRow.ownCurrency", {
        amount: spokenRowAmount(locale, t, hidden, p.secondaryAmount, showsPlus(p)),
      }),
    p.noRate && t("transactionRow.noRate"),
    // A transfer marked beside the merchant is already named by its mark.
    p.type && !(p.type === "transfer" && p.transfer) && t(TYPE_TEXT[p.type]),
    p.review && t("transactionRow.needsReview"),
    ...marks.map((m) => m.text),
    tagList && t("transactionRow.tags", { tags: tagList.join(", ") }),
    p.note && t("transactionRow.note"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** The merchant with its marks: tags, note and the badges (CMP-28 «Будова»). */
function MerchantLine({
  merchant,
  titleRef,
  tags,
  note,
  marks,
}: {
  merchant: string;
  titleRef: Ref<HTMLSpanElement>;
  tags: readonly string[] | undefined;
  note: boolean;
  marks: readonly Mark[];
}) {
  return (
    <span className="ws-row-headline">
      <span ref={titleRef} className="ws-row-title">
        {merchant}
      </span>
      {tags && <TagsMark tags={tags} />}
      {note && (
        <span className="ws-tx-mark">
          <Icon name="note" size={16} />
        </span>
      )}
      {marks.map((m) => (
        <Badge key={m.text} label={m.text} tone={m.tone} />
      ))}
    </span>
  );
}

/**
 * The type text (FIN-03@PoC FR 13): «витрата», «дохід» or «переказ». In the table it is the cell of the column «Тип»;
 * the `card` copy under the amount is shown only in the card form of a narrow table (GRID-02 FR 7), where the column
 * is gone.
 */
function TypeTag({ type, card = false }: { type: TransactionType; card?: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={`ws-tx-type ws-text-label ws-muted${card ? " ws-tx-type-card" : ""}`}
      aria-hidden={card ? true : undefined}
    >
      {t(TYPE_TEXT[type])}
    </span>
  );
}

/** The cell of the column «Тип» (FIN-03@PoC FR 13): before «Сума», empty when the row has no type. */
function TypeCell({ type }: { type: TransactionType | undefined }) {
  return <span className="ws-tx-cell ws-tx-cell-type">{type && <TypeTag type={type} />}</span>;
}

/**
 * CMP-28@PoC TransactionRow, a variant of ListRow (CMP-27): the row of a list of transactions and of the «До розбору»
 * queue. Initials of the merchant on a grey tile; the merchant with its marks (tags, note, «Очікує», «Можливий
 * дубль», «розділено», «переказ» — no others); date and category under it; the amount on the right. A row that needs
 * review has a 6 px left stripe, the «! Перевірити» badge and two actions. The whole row opens the record; the
 * actions are separate controls inside it. Spending shows a real minus, income a plus; colour never carries it.
 */
export function TransactionRow({
  merchant,
  date,
  category,
  amount,
  plusSign,
  secondaryAmount,
  noRate = false,
  review = false,
  pending = false,
  possibleDuplicate = false,
  fromGoal = false,
  transfer = false,
  type,
  split,
  tags,
  note = false,
  onConfirm,
  onChangeCategory,
  onMerge,
  layout = "list",
  asset,
  withAsset = true,
  account,
  time,
  selected = false,
  onSelectedChange,
  loading = false,
  href,
  onOpen,
}: TransactionRowProps) {
  const { t, locale } = useI18n();
  const { hidden } = useHideAmounts();
  const merchantRef = useRef<HTMLSpanElement>(null);
  const cut = useIsCut([merchantRef], merchant);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (loading)
    return (
      <div className={`ws-tx-row ws-tx-row-${layout} ws-tx-row-loading`}>
        <Skeleton variant="row" lines={1} />
      </div>
    );

  const table = layout === "table";
  const when = formatDate(locale, date);
  const tagList = tags?.length ? tags : undefined;
  const marks = transactionMarks(t, { pending, possibleDuplicate, split, transfer, fromGoal });
  const name = transactionName(t, locale, hidden, marks, {
    merchant,
    date,
    category,
    amount,
    secondaryAmount,
    noRate,
    transfer,
    plusSign,
    review,
    type,
    tags,
    note,
    table,
    withAsset,
    asset,
    account,
    time,
  });

  const typeTag = type && <TypeTag type={type} />;
  const signed = showsPlus({ plusSign, transfer, type });

  const confirm = () => {
    if (busy || !onConfirm) return;
    setBusy(true);
    // The row stays until the server confirmed: the consumer removes it after this promise settles. A failure is the
    // consumer's to show («✕ Помилка»); the row only ends its busy state and stays.
    void Promise.resolve()
      .then(onConfirm)
      .catch(() => undefined)
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
  };

  const classes = [
    "ws-tx-row",
    `ws-tx-row-${layout}`,
    table && !withAsset && "ws-tx-row-noasset",
    review && "ws-tx-row-review",
    selected && "ws-list-row-selected",
  ]
    .filter(Boolean)
    .join(" ");

  const headline = (
    <span className="ws-row-text" aria-hidden="true">
      <MerchantLine merchant={merchant} titleRef={merchantRef} tags={tagList} note={note} marks={marks} />
      {!table && (
        <span className="ws-row-meta ws-tx-meta">
          <span>{when}</span>
          {review ? (
            <Badge label={t("transactionRow.review")} tone="attention" />
          ) : (
            <CategoryChip category={category} />
          )}
        </span>
      )}
    </span>
  );

  const open = (
    <RowOpenArea open={{ href, onOpen }} label={name} tip={merchant} tipEnabled={cut}>
      {headline}
    </RowOpenArea>
  );
  const tile = (
    <span className="ws-tx-logo" aria-hidden="true">
      {merchantInitials(merchant)}
    </span>
  );
  const check = onSelectedChange && (
    <RowCheckbox
      checked={selected}
      label={t("transactionRow.select", { name: merchant })}
      onChange={onSelectedChange}
    />
  );

  if (table)
    return (
      <div className={classes}>
        {check}
        <span className="ws-tx-who">
          {tile}
          {open}
        </span>
        <span className="ws-tx-cell">
          <TransactionCategoryCell review={review} category={category} />
        </span>
        {withAsset && <span className="ws-tx-cell ws-tx-cell-text">{asset ?? "—"}</span>}
        <span className="ws-tx-cell ws-tx-cell-text">
          <AccountName account={account} />
        </span>
        <TransactionWhen date={date} time={time} className="ws-tx-cell" />
        <TypeCell type={type} />
        <RowAmount
          amount={amount}
          signed={signed}
          secondary={secondaryAmount}
          note={noRate ? t("transactionRow.noRate") : undefined}
        >
          {type && <TypeTag type={type} card />}
        </RowAmount>
      </div>
    );

  return (
    <div className={classes}>
      {check}
      {tile}
      {open}
      {(review || possibleDuplicate) && (
        <span className="ws-tx-actions">
          {review && onConfirm && (
            <Button
              variant="secondary"
              size="sm"
              icon="check"
              label={t("transactionRow.confirm")}
              loading={busy}
              onClick={confirm}
            />
          )}
          {review && onChangeCategory && (
            <IconButton icon="edit" label={t("transactionRow.changeCategory")} onClick={onChangeCategory} />
          )}
          {possibleDuplicate && onMerge && (
            <Button variant="secondary" size="sm" label={t("transactionRow.merge")} onClick={onMerge} />
          )}
        </span>
      )}
      <RowAmount
        amount={amount}
        signed={signed}
        secondary={secondaryAmount}
        note={noRate ? t("transactionRow.noRate") : undefined}
      >
        {typeTag}
      </RowAmount>
    </div>
  );
}

/** A column of the transactions table. */
export type TransactionColumn = "merchant" | "category" | "asset" | "account" | "when" | "type" | "amount";
/** The sort of the table: its column and direction. */
export interface TransactionSort {
  column: TransactionColumn;
  direction: "asc" | "desc";
}

const COLUMN_LABEL: Record<TransactionColumn, MessageKey> = {
  merchant: "transactionRow.col.merchant",
  category: "transactionRow.col.category",
  asset: "transactionRow.col.asset",
  account: "transactionRow.col.account",
  when: "transactionRow.col.when",
  type: "transactionRow.col.type",
  amount: "transactionRow.col.amount",
};
/** «Тип» is not sortable (the server's whitelist has no type), so it has no sort title. */
const SORT_TITLE: Record<Exclude<TransactionColumn, "type">, MessageKey> = {
  merchant: "transactionRow.sortBy.merchant",
  category: "transactionRow.sortBy.category",
  asset: "transactionRow.sortBy.asset",
  account: "transactionRow.sortBy.account",
  when: "transactionRow.sortBy.when",
  amount: "transactionRow.sortBy.amount",
};

/**
 * The header of the transactions table (CMP-28 «Адаптивність»): «Контрагент», «Категорія», «Актив», «Рахунок»,
 * «Дата і час», «Сума» — the date is never first; `withAsset={false}` leaves «Актив» out (FIN-03@PoC FR 13).
 * Without `onSort` it is decorative: every row names its own cells. With `onSort` (DAT-01@PoC FR 3) each column of
 * `sortable` is a button: a press sorts by it, the next press turns the direction; the active column is highlighted
 * with the arrow of its direction (also said in words), the other sortable ones have the grey double arrow.
 */
export function TransactionTableHead({
  selectable = false,
  selectPage,
  selectPageRef,
  withAsset = true,
  sort,
  sortable = [],
  onSort,
}: {
  selectable?: boolean;
  /**
   * DAT-03@PoC FR 1: «Вибрати сторінку» — the header checkbox of the selection mode (`label` is its name). Replaces
   * the empty `selectable` cell.
   */
  selectPage?: { checked: boolean; label: string; onChange: (checked: boolean) => void } | undefined;
  /** The header checkbox itself, for the focus after «Зняти вибір». */
  selectPageRef?: Ref<HTMLInputElement> | undefined;
  withAsset?: boolean;
  sort?: TransactionSort | undefined;
  sortable?: readonly TransactionColumn[];
  onSort?: ((column: TransactionColumn) => void) | undefined;
}) {
  const { t } = useI18n();
  const columns: TransactionColumn[] = ["merchant", "category", "asset", "account", "when", "type", "amount"];
  const shown = columns.filter((c) => withAsset || c !== "asset");
  const head = (column: TransactionColumn) => {
    const label = t(COLUMN_LABEL[column]);
    if (!onSort || column === "type" || !sortable.includes(column))
      return <span aria-hidden={onSort ? true : undefined}>{label}</span>;
    const active = sort?.column === column ? sort.direction : undefined;
    return (
      <button
        type="button"
        className="ws-tx-sort"
        data-sort={active ?? "none"}
        title={t(SORT_TITLE[column as Exclude<TransactionColumn, "type">])}
        onClick={() => onSort(column)}
      >
        <span>{label}</span>
        <Icon
          name={active === "asc" ? "chevron-up" : active === "desc" ? "chevron-down" : "sort"}
          size={16}
          inButton
        />
        {active && (
          <span className="ws-visually-hidden">
            {`, ${t(active === "asc" ? "transactionRow.sorted.asc" : "transactionRow.sorted.desc")}`}
          </span>
        )}
      </button>
    );
  };
  return (
    <div
      className={`ws-tx-row ws-tx-row-table ws-tx-head ws-text-label ws-muted${withAsset ? "" : " ws-tx-row-noasset"}${
        onSort ? " ws-tx-head-sortable" : ""
      }`}
      aria-hidden={onSort ? undefined : true}
    >
      {selectPage ? (
        <RowCheckbox
          ref={selectPageRef}
          checked={selectPage.checked}
          label={selectPage.label}
          onChange={selectPage.onChange}
        />
      ) : (
        selectable && <span className="ws-row-check-spacer" />
      )}
      {shown.map((column) => (
        <span key={column} className={column === "amount" ? "ws-tx-head-amount" : undefined}>
          {head(column)}
        </span>
      ))}
    </div>
  );
}

/**
 * The polite live region of a queue (CMP-28 AC4): after the server confirmed a row and the consumer removed it, it
 * says «Підтверджено. Лишилось 11». Keep it mounted outside the rows; `remaining` null says nothing.
 */
export function ReviewAnnouncement({ remaining }: { remaining: number | null }) {
  const { t } = useI18n();
  return (
    <span role="status" className="ws-visually-hidden">
      {remaining === null ? "" : t("transactionRow.confirmed", { count: remaining })}
    </span>
  );
}

const COMPACT_HIDDEN: ReadonlySet<TransactionColumn> = new Set(["asset", "account", "when"]);
const TABLE_COLUMNS: readonly TransactionColumn[] = [
  "merchant",
  "category",
  "asset",
  "account",
  "when",
  "type",
  "amount",
];
/** The share of each column in the CMP-26 table: the schema sets the width, the cell text never does (CMP-26 «Вміст»). */
const TABLE_WIDTH: Record<"withAsset" | "noAsset", Partial<Record<TransactionColumn, string>>> = {
  withAsset: {
    merchant: "23%",
    category: "15%",
    asset: "12%",
    account: "12%",
    when: "13%",
    type: "10%",
    amount: "15%",
  },
  noAsset: { merchant: "26%", category: "17%", account: "13%", when: "15%", type: "11%", amount: "18%" },
};
/**
 * The compact table beside the detail panel (FIN-03 FR 37): «Отримувач / платник» has no width of the schema and takes
 * what is left after the fixed selection column and these shares; the other columns do not stretch.
 */
const COMPACT_WIDTH: Partial<Record<TransactionColumn, string>> = {
  category: "24%",
  type: "16%",
  amount: "20%",
};

/**
 * The columns of the transactions list drawn by the shared CMP-26 Table (DAT-01@PoC FR 1): «Контрагент», «Категорія»,
 * «Актив», «Рахунок», «Дата і час», «Сума» in CMP-28's order (the date is never first); `withAsset={false}` leaves
 * «Актив» out (FIN-03@PoC FR 13). A column of `sortable` is a sort heading whose tooltip says «Сортувати за: …».
 */
export function useTransactionTableColumns({
  withAsset = true,
  sortable = [],
  compact = false,
}: {
  withAsset?: boolean;
  sortable?: readonly TransactionColumn[];
  compact?: boolean | undefined;
} = {}): TableColumn[] {
  const { t } = useI18n();
  const widths = compact ? COMPACT_WIDTH : TABLE_WIDTH[withAsset ? "withAsset" : "noAsset"];
  return TABLE_COLUMNS.filter((c) => (withAsset || c !== "asset") && !(compact && COMPACT_HIDDEN.has(c))).map(
    (c) => {
      const column: TableColumn = { key: c, label: t(COLUMN_LABEL[c]) };
      const width = widths[c];
      if (width) column.width = width;
      if (c === "amount") column.type = "amount";
      if (c !== "type" && sortable.includes(c)) {
        column.sortable = true;
        column.sortTitle = t(SORT_TITLE[c]);
      }
      return column;
    },
  );
}

/** The merchant cell: the initials tile and the link that opens the record, named by everything the row shows. */
function TransactionWho(props: TransactionRowProps) {
  const { t, locale } = useI18n();
  const { hidden } = useHideAmounts();
  const titleRef = useRef<HTMLSpanElement>(null);
  const cut = useIsCut([titleRef], props.merchant);
  const marks = transactionMarks(t, props);
  const name = transactionName(t, locale, hidden, marks, {
    ...props,
    table: true,
    withAsset: props.withAsset ?? true,
  });
  return (
    <span className="ws-tx-who">
      <span className="ws-tx-logo" aria-hidden="true">
        {merchantInitials(props.merchant)}
      </span>
      <RowOpenArea
        open={{ href: props.href, onOpen: props.onOpen }}
        label={name}
        tip={props.merchant}
        tipEnabled={cut}
      >
        <span className="ws-row-text" aria-hidden="true">
          <MerchantLine
            merchant={props.merchant}
            titleRef={titleRef}
            tags={props.tags?.length ? props.tags : undefined}
            note={props.note ?? false}
            marks={marks}
          />
          {props.compact ? (
            <span className="ws-muted ws-tx-sub">
              {[formatDate(locale, props.date), props.account].filter(Boolean).join(" · ")}
            </span>
          ) : null}
        </span>
      </RowOpenArea>
    </span>
  );
}

/** The amount cell: the main amount, under it the smaller own-currency amount or «немає курсу», the card copy of the type. */
function TransactionAmount(props: TransactionRowProps) {
  const { t } = useI18n();
  return (
    <RowAmount
      amount={props.amount}
      signed={showsPlus(props)}
      secondary={props.secondaryAmount}
      note={props.noRate ? t("transactionRow.noRate") : undefined}
    >
      {props.type && <TypeTag type={props.type} card />}
    </RowAmount>
  );
}

/** «! Перевірити» for a row that needs review, otherwise the category chip. */
function TransactionCategoryCell({ review, category }: Pick<TransactionRowProps, "review" | "category">) {
  const { t } = useI18n();
  return review ? (
    <Badge label={t("transactionRow.review")} tone="attention" />
  ) : (
    <CategoryChip category={category} />
  );
}

/** The date with the time under it: a local calendar date (`YYYY-MM-DD`) and a local time as shown. */
export function TransactionWhen({
  date,
  time,
  className,
}: Pick<TransactionRowProps, "date" | "time"> & { className?: string }) {
  const { locale } = useI18n();
  return (
    <span className={className ? `${className} ws-tx-when` : "ws-tx-when"}>
      <span>{formatDate(locale, date)}</span>
      {time && <span className="ws-muted">{time}</span>}
    </span>
  );
}

/** The trailing «··4417» of an account label. */
const ACCOUNT_MASK = /^(.*\S) (··\S{1,8})$/;

/**
 * DS-01@poc: an account in a table cell. The number goes to a second muted line under the name, like the time under
 * the date; a label without a number stays one line. The text content stays «name ··4417», so it reads as one phrase.
 */
export function AccountName({ account }: { account?: string | undefined }) {
  if (account === undefined) return <>—</>;
  const [, name, mask] = ACCOUNT_MASK.exec(account) ?? [];
  if (!name || !mask) return <>{account}</>;
  return (
    <span className="ws-tx-account">
      <span className="ws-tx-account-name">{name}</span>{" "}
      <span className="ws-tx-account-mask ws-muted">{mask}</span>
    </span>
  );
}

/**
 * The cells of one transaction for the CMP-26 Table, by the keys of `useTransactionTableColumns` (DAT-01@PoC FR 1):
 * the same parts as CMP-28's table row — the merchant with its marks and the link that opens the record, the category
 * chip, the account, the date and time, the amount with its type tag.
 */
export function transactionTableCells(props: TransactionRowProps): Record<TransactionColumn, ReactNode> {
  return {
    merchant: <TransactionWho {...props} />,
    category: <TransactionCategoryCell review={props.review} category={props.category} />,
    asset: props.asset ?? "—",
    account: <AccountName account={props.account} />,
    when: <TransactionWhen date={props.date} time={props.time} />,
    type: <TypeCell type={props.type} />,
    amount: <TransactionAmount {...props} />,
  };
}
