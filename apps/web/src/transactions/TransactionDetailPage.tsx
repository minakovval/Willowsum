import { useId, useState } from "react";
import {
  formatDate,
  formatLocaleOf,
  formatMoney,
  speakMoney,
  useI18n,
  useT,
  type Locale,
  type Translate,
  type MessageKey,
} from "@willowsum/i18n";
import {
  Amount,
  Badge,
  Button,
  CategoryChip,
  ConfirmDialog,
  Icon,
  IconButton,
  merchantInitials,
  Skeleton,
  Tooltip,
  type MenuItem,
  MoreActions,
} from "@willowsum/ui";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { NotFoundPage } from "../pages/NotFoundPage.tsx";
import {
  childPath,
  rootOf,
  SECTIONS,
  TRANSACTIONS,
  transactionHistoryPath,
  transactionIdOf,
  transactionPath,
} from "../routing/routes.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { splitAction } from "./api.ts";
import { announceDeleted } from "./deleted.ts";
import { dayWithYear } from "../recurring/format.ts";
import { useSpaceToday } from "../space/today.tsx";
import { AttributeRows, SplitRow } from "./DetailAttributes.tsx";
import { shownName } from "./shown.ts";
import {
  loadDetail,
  mergeDuplicate,
  runAction,
  useLoaded,
  type CategorySource,
  type DetailAction,
  type DetailData,
  type TransactionDetail,
} from "./detail.ts";
import { filteredTransactionsPath } from "./filters.ts";
import { StatementFacts } from "./StatementFacts.tsx";
import { MergeDialog, unmergeMerchant, useTxMerchant, type TxMerchant } from "./MerchantPanel.tsx";
import {
  CategoryChangeDialog,
  DescriptionDialog,
  MerchantDialog,
  TypeDialog,
  ValueRow,
} from "./DetailEdits.tsx";
import { typeChoices } from "./edit.ts";
import { TransferDifference } from "./TransferDifference.tsx";
import { OneOffSwitch } from "./OneOffSwitch.tsx";
import { SplitDialog } from "./SplitDialog.tsx";
import { leave, leaveOnClick, replaceRoute } from "../routing/origin.ts";
import "./transactionDetail.css";

const SOURCE_KEYS: Readonly<Record<string, MessageKey>> = {
  manual: "txDetail.source.manual",
  file: "txDetail.source.file",
  rule: "txDetail.source.rule",
  merchant: "txDetail.source.merchant",
  bank: "txDetail.source.bank",
  dictionary: "txDetail.source.dictionary",
};

/** ARC-07 FR 3: a source this build does not know has no label, so the line is left out (never a raw key). */
export function categorySourceKey(source: CategorySource): MessageKey | undefined {
  return Object.hasOwn(SOURCE_KEYS, source) ? SOURCE_KEYS[source] : undefined;
}

/**
 * S-047 «Деталь транзакції» (FIN-03@PoC FR 11, FR 16, FR 18, FR 20, FR 27; canvas PocMoneyTxDetail,
 * PocMoneyTxDetailNoReceipt; «Тексти» PocMoneyTxDetailTexts) at `/money/transactions/:id`, opened from a row of S-046
 * and from «Нова транзакція» (S-048). The heading: initials, the counterparty, «дата, час · рахунок · стан», the
 * marks and the amount, the menu «…» and «✕» back to the list; then «Категорія» with its source and «Опис». A
 * transaction of another space, or one deleted, is «Не знайдено» (FIN-03@PoC AC12).
 */
export function TransactionDetailPage() {
  const transactionId = transactionIdOf(useHashPath()) ?? "";
  // Another transaction is a fresh page: nothing of the previous one stays on screen while the next one loads.
  return <Detail key={transactionId} transactionId={transactionId} />;
}

/** A failed action of the screen: which one, and whether the server's answer was unknown (guide 10.5: our side). */
interface ActionFailure {
  readonly what: DetailAction | "merge" | "unmergeMerchant";
  readonly ours: boolean;
  readonly supportId?: string | undefined;
}

const failedAction = (
  what: ActionFailure["what"],
  o: Exclude<Outcome<unknown>, { ok: true }>,
): ActionFailure => ({
  what,
  ours: o.kind === "problem" && o.problem.status >= 500,
  supportId: o.kind === "problem" ? o.supportId : undefined,
});

const actionErrorText = (t: ReturnType<typeof useI18n>["t"], f: ActionFailure): string =>
  [
    t(`txDetail.action.error.${f.what}`),
    ...(f.ours ? [t("txDetail.action.error.ours")] : []),
    t("txDetail.action.error.again"),
  ].join(" ");

function Detail({ transactionId }: { transactionId: string }) {
  const t = useT();
  const { state, retry, update } = useLoaded(transactionId, loadDetail);
  const ready = state.kind === "ready" ? state.data : null;
  const title = ready ? counterpartyOf(t, ready) : t("page.transaction");
  useDocumentTitle(title);
  if (state.kind === "missing") return <NotFoundPage />;
  return (
    <AppLayout sectionId="money" pageId={TRANSACTIONS.id}>
      <Crumbs current={title} />
      {state.kind === "loading" ? (
        <section className="ws-card txd">
          <h1 className="ws-text-heading-2 txd-name">{title}</h1>
          <Skeleton variant="row" lines={4} />
        </section>
      ) : state.kind === "error" ? (
        <section className="ws-card txd">
          <h1 className="ws-text-heading-2 txd-name">{title}</h1>
          <LoadError body={t("txDetail.error.body")} supportId={state.supportId} retry={retry} />
        </section>
      ) : (
        <Card
          data={state.data}
          reload={retry}
          replace={(transaction) => update((d) => ({ ...d, transaction }))}
        />
      )}
    </AppLayout>
  );
}

export const counterpartyOf = (t: ReturnType<typeof useT>, d: DetailData) =>
  d.transaction.counterparty ?? t("accountCard.tx.noCounterparty");

/** UX guide 11.5: the paths of one transaction's screen; «Нова транзакція» that led here is gone once it did. */
const ownScreen = (id: string) => ({
  own: (path: string) =>
    path === transactionPath(id) ||
    path === transactionHistoryPath(id) ||
    path === childPath("newTransaction"),
});

/** UX-09@PoC item 8: «Гроші › Транзакції › <контрагент>»; «Історія змін» adds «› Історія змін» after the counterparty. */
export function Crumbs({
  current,
  trail = [],
}: {
  current: string;
  trail?: { label: string; href: string }[];
}) {
  const t = useT();
  const money = SECTIONS.find((s) => s.id === "money")!;
  return (
    <nav className="ws-breadcrumbs" aria-label={t("shell.breadcrumbs")}>
      <ol>
        <li>
          <a href={hrefFor(rootOf(money).path)}>{t(money.label)}</a>
        </li>
        <li>
          <a href={hrefFor(TRANSACTIONS.path)}>{t(TRANSACTIONS.label)}</a>
        </li>
        {trail.map((c) => (
          <li key={c.href}>
            <a href={c.href}>{c.label}</a>
          </li>
        ))}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}

/** «2 лист. 2026 р., 09:14»: the date of the transaction, then the time it was recorded in the browser's time zone. */
function whenOf(locale: Locale, date: string, recordedAt: string): string {
  const day = formatDate(locale, date);
  const at = new Date(recordedAt);
  if (Number.isNaN(at.getTime())) return day;
  const time = new Intl.DateTimeFormat(formatLocaleOf(locale), { hour: "2-digit", minute: "2-digit" }).format(
    at,
  );
  return `${day}, ${time}`;
}

/** «12 грудня»; a day of another year — or while the space's «сьогодні» is not known — carries its year. */
function deleteDay(locale: Locale, date: string, today: string | undefined): string {
  if (date.slice(0, 4) !== today?.slice(0, 4)) return dayWithYear(locale, date);
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * FIN-03@PoC FR 27: the question of «Видалити» names the transaction — name, amount and date; one without a name is
 * told apart by its amount and date. Money in carries «+», as in the list (CMP-28).
 */
function deleteQuestion(
  t: Translate,
  locale: Locale,
  tx: TransactionDetail,
  name: string,
  today: string | undefined,
): string {
  const values = {
    amount: formatMoney(locale, tx.amount.amount, tx.amount.currency, {
      signed: tx.transfer === null,
    }),
    date: deleteDay(locale, tx.date, today),
  };
  return name === ""
    ? t("txDetail.delete.title.unnamed", values)
    : t("txDetail.delete.title", { ...values, name });
}

type Open = "none" | "delete" | "split" | "merchant" | "category" | "type" | "description" | "merge";

export function Card({
  data,
  reload,
  replace,
  panel,
}: {
  data: DetailData;
  reload: () => void;
  /** A saved change answers with the transaction: it replaces the shown one in place (focus stays). */
  replace: (t: TransactionDetail) => void;
  /** DS-01@PoC AC20: the card is the side panel of the list: «×» is a button that closes it, the heading is level 2. */
  panel?: { onClose: () => void };
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const titleId = useId();
  const [open, setOpen] = useState<Open>("none");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const tx = data.transaction;
  // ARC-03@PoC FR 7: the year of «сьогодні» is the space's, for the date in the delete question.
  const spaceDay = useSpaceToday();
  const today = spaceDay.kind === "ready" ? spaceDay.today : undefined;
  // FLW-41@PoC FR 1, FR 2: the merchant as the space shows it (renamed, merged); the counterparty while it is unknown.
  const merchantRead = useTxMerchant(api, tx.id);
  const shown = merchantRead.data?.merchant ?? null;
  const merchant = shown?.name ?? counterpartyOf(t, data);
  const amount = tx.amount;
  const merged = tx.mergedDuplicates.length > 0;

  const act = async (action: DetailAction) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const o = await runAction(api, tx.id, action);
    setBusy(false);
    if (!o.ok) {
      setFailure(failedAction(action, o));
      return;
    }
    // FIN-03@PoC FR 16, AC10: a deleted transaction is gone; the list is where the user goes back to.
    if (action === "delete") {
      announceDeleted(tx.id, o.data);
      if (panel) panel.onClose();
      else leave(TRANSACTIONS.path, ownScreen(tx.id));
    } else if (action === "unsplit") replace(o.data as TransactionDetail);
    else reload();
  };

  // FIN-03@PoC FR 11, FR 17: «Об'єднати» with the other side of the pair. The answer is the record that stays: the
  // bank's one of a manual and an imported pair, whichever was opened — its details are where the user goes.
  const merge = async (duplicateId: string) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const o = await mergeDuplicate(api, tx.id, duplicateId);
    setBusy(false);
    if (!o.ok) {
      setFailure(failedAction("merge", o));
      return;
    }
    if (o.data.id === tx.id) reload();
    else if (panel) window.location.assign(hrefFor(transactionPath(o.data.id)));
    // The record that stays takes the merged one's place: «Назад» and the cross do not lead to the gone one.
    else replaceRoute(hrefFor(transactionPath(o.data.id)));
  };
  // A possible duplicate is merged while it is shown, free (no side of a transfer) and not merged itself.
  const pair = !tx.hidden && tx.transfer === null && tx.mergedInto === null ? data.duplicatePair : null;

  const line = [
    whenOf(locale, tx.date, tx.recordedAt),
    data.account,
    t(tx.status === "pending" ? "newTx.status.pending" : "newTx.status.posted"),
  ]
    .filter(Boolean)
    .join(" · ");
  // IMP-03 FR 22, BUD-21 FR 16: a one-sided transfer confirmed «Це переказ» is a transfer whatever category it keeps.
  const isTransfer = tx.transfer !== null || tx.oneSidedTransfer?.state === "marked";
  const marks: { label: string; tone: "info" | "attention" | "neutral" }[] = [];
  if (tx.hidden) marks.push({ label: t("txDetail.hidden"), tone: "neutral" });
  if (data.possibleDuplicate) marks.push({ label: t("transactionRow.possibleDuplicate"), tone: "attention" });
  if (isTransfer) marks.push({ label: t("transactionRow.transfer"), tone: "neutral" });
  if (merged) marks.push({ label: t("txDetail.merged"), tone: "neutral" });
  // BUD-13@PoC FR 8, FIN-03@PoC FR 23: «розділено» / «розділено на N міс.», as in the row of the list.
  if (tx.split)
    marks.push({
      label:
        tx.split.mode === "months"
          ? t("transactionRow.splitMonths", { count: tx.split.parts.length })
          : t("transactionRow.split"),
      tone: "neutral",
    });
  // A merged duplicate keeps its attributes; a side of a transfer is never split (BUD-13@PoC edge case 6).
  const attributesLocked = tx.mergedInto !== null;
  const canSplit = !attributesLocked && !isTransfer;
  // BUD-06@PoC FR 8: only an expense that is no side of a transfer, and only while `transactions.one-off` is on.
  const oneOffShown = data.oneOffOn && tx.type === "expense" && !isTransfer;
  const openDialog = (next: Open) => {
    // A failed action stays the page's own error; the dialog opens clean.
    setFailure(null);
    setOpen(next);
  };
  const unmergeJoined = async () => {
    const joined = merchantRead.data?.joinedFrom;
    if (!joined || busy) return;
    setBusy(true);
    setFailure(null);
    const ok = await unmergeMerchant(api, joined.id);
    setBusy(false);
    if (ok) merchantRead.reload();
    else setFailure({ what: "unmergeMerchant", ours: false });
  };
  const similar = tx.counterparty ? hrefFor(filteredTransactionsPath({ merchant: tx.counterparty })) : null;

  const sourceKey = data.categorySource === "none" ? undefined : categorySourceKey(data.categorySource);
  const category = (
    <>
      <CategoryChip category={data.category} />
      {sourceKey ? <span className="ws-muted">{t(sourceKey)}</span> : null}
      {data.categorySource === "rule" ? (
        // BUD-14@PoC FR 13: «Відкрити правило» — the page «Правила категорій», a tab of the transactions.
        <a href={hrefFor(`${TRANSACTIONS.path}/rules`)}>{t("txDetail.category.openRule")}</a>
      ) : data.categorySource === "none" && shown ? (
        <span className="ws-muted">{t("txDetail.category.noRule", { merchant })}</span>
      ) : null}
    </>
  );
  const typeEditable = !attributesLocked && typeChoices(tx).length > 1;

  return (
    <section className="ws-card txd" aria-labelledby={titleId}>
      <div className="txd-head">
        <div className="txd-head-row">
          <span className="ws-tx-logo" aria-hidden="true">
            {shown?.initials ?? merchantInitials(merchant)}
          </span>
          <div className="txd-title">
            {panel ? (
              <h2 id={titleId} className="ws-text-heading-2 txd-name">
                {merchant}
              </h2>
            ) : (
              <h1 id={titleId} className="ws-text-heading-2 txd-name">
                {merchant}
              </h1>
            )}
            {attributesLocked ? null : (
              <IconButton
                icon="edit"
                label={t("txDetail.merchant.edit")}
                onClick={() => openDialog("merchant")}
              />
            )}
          </div>
          <MoreMenu
            data={data}
            merchantData={merchantRead.data}
            onDelete={() => openDialog("delete")}
            onAction={(a) => void act(a)}
            onSplit={canSplit ? () => openDialog("split") : null}
            onMergeMerchant={() => openDialog("merge")}
            onUnmergeMerchant={() => void unmergeJoined()}
            onMergeDuplicate={pair && !pair.waitsForBank ? () => void merge(pair.otherId) : null}
            similar={similar}
          />
          {panel ? (
            <IconButton icon="close" label={t("shell.close")} onClick={panel.onClose} />
          ) : (
            <Tooltip text={t("shell.close")}>
              <a
                className="ws-icon-button"
                href={hrefFor(TRANSACTIONS.path)}
                aria-label={t("shell.close")}
                onClick={(e) => leaveOnClick(e, TRANSACTIONS.path, ownScreen(tx.id))}
              >
                <Icon name="close" size={16} inButton />
              </a>
            </Tooltip>
          )}
        </div>
        <p className="txd-amount">
          <Amount
            value={formatMoney(locale, amount.amount, amount.currency)}
            spoken={speakMoney(locale, amount.amount, amount.currency)}
          />
        </p>
        <p className="ws-muted">{line}</p>
        {merchantRead.data?.channel ? (
          <p className="ws-muted">{t("txDetail.merchant.channel", { channel: merchantRead.data.channel })}</p>
        ) : null}
        {marks.length > 0 ? (
          <p className="txd-marks">
            {marks.map((m) => (
              <Badge key={m.label} label={m.label} tone={m.tone} />
            ))}
          </p>
        ) : null}
      </div>
      {failure && open === "none" ? (
        <div className="txd-error" role="alert">
          <p className="txd-error-title">{t("tx.error.title")}</p>
          <p>{actionErrorText(t, failure)}</p>
          {failure.supportId ? (
            <p className="ws-muted">{t("tx.error.code", { code: failure.supportId })}</p>
          ) : null}
        </div>
      ) : null}
      <dl className="txd-facts">
        <ValueRow
          label={t("newTx.category")}
          edit={
            canSplit ? { label: t("txDetail.category.edit"), onClick: () => openDialog("category") } : null
          }
        >
          {category}
        </ValueRow>
        <ValueRow
          label={t("txDetail.edit.type")}
          edit={typeEditable ? { label: t("txDetail.type.edit"), onClick: () => openDialog("type") } : null}
        >
          {t(`txDetail.edit.type.${isTransfer ? "transfer" : data.refund ? "refund" : tx.type}`)}
        </ValueRow>
        <AttributeRows transaction={tx} locked={attributesLocked} onSaved={replace} />
        <ValueRow
          label={t("newTx.description")}
          edit={
            attributesLocked
              ? null
              : { label: t("txDetail.description.edit"), onClick: () => openDialog("description") }
          }
        >
          {tx.description ? (
            tx.description
          ) : (
            <span className="ws-muted">{t("txDetail.description.none")}</span>
          )}
        </ValueRow>
        {tx.split ? <SplitRow split={tx.split} names={data.names} action={null} /> : null}
      </dl>
      <TransferDifference transaction={tx} />
      <StatementFacts transaction={tx} />
      {oneOffShown ? <OneOffSwitch transaction={tx} onSaved={replace} /> : null}
      {open === "split" ? (
        <SplitDialog
          transaction={tx}
          summary={[
            merchant,
            formatMoney(locale, amount.amount, amount.currency),
            formatDate(locale, tx.date),
            data.account,
          ]
            .filter(Boolean)
            .join(" · ")}
          categories={data.splitCategories}
          onSave={splitAction(api, tx.id)}
          onSaved={(saved) => {
            setOpen("none");
            replace(saved);
          }}
          onClose={() => setOpen("none")}
        />
      ) : null}
      {open === "merchant" ? (
        <MerchantDialog
          transaction={tx}
          merchant={shown ? { id: shown.id, name: shown.name } : null}
          onClose={() => setOpen("none")}
          onSaved={() => {
            setOpen("none");
            reload();
            merchantRead.reload();
          }}
        />
      ) : null}
      {open === "category" ? (
        <CategoryChangeDialog
          transaction={tx}
          merchant={shown?.name ?? tx.counterparty ?? ""}
          currentId={data.categoryId}
          currentSource={data.categorySource}
          rulesOn={data.rulesOn}
          onClose={() => setOpen("none")}
          onSaved={() => {
            setOpen("none");
            reload();
          }}
        />
      ) : null}
      {open === "type" ? (
        <TypeDialog
          transaction={tx}
          refund={data.refund}
          onClose={() => setOpen("none")}
          onSaved={() => {
            setOpen("none");
            reload();
          }}
        />
      ) : null}
      {open === "description" ? (
        <DescriptionDialog
          transaction={tx}
          onClose={() => setOpen("none")}
          onSaved={(saved) => {
            setOpen("none");
            replace(saved);
          }}
        />
      ) : null}
      {open === "merge" && shown ? (
        <MergeDialog
          merchant={shown}
          onClose={() => setOpen("none")}
          onDone={() => {
            setOpen("none");
            merchantRead.reload();
          }}
        />
      ) : null}
      {pair?.waitsForBank ? (
        // FIN-03@PoC FR 39 (owner, 2026-11-28): a manual one and the bank's «Очікує» one wait for the bank — the hint
        // «Очікує проведення» stands in place of «Об'єднати» (CMP-28 «Дія можливого дубля») until it is posted.
        <p className="ws-muted txd-merge-pending">{t("txDetail.mergePending")}</p>
      ) : null}
      <ConfirmDialog
        open={open === "delete"}
        onClose={() => {
          setOpen("none");
          setFailure(null);
        }}
        title={deleteQuestion(t, locale, tx, shown?.name ?? shownName(tx, ""), today)}
        text={t("txDetail.delete.text")}
        closeLabel={t("shell.close")}
        cancelLabel={t("newTx.cancel")}
        confirmLabel={t("txDetail.delete.confirm")}
        busyLabel={t("txDetail.delete.busy")}
        busy={busy}
        error={
          failure ? (
            <span>
              {/* CMP-21@PoC «Стани»: a failed action inside the dialog starts with «Помилка». */}
              <strong>{t("field.error.word")}</strong> {actionErrorText(t, failure)}
              {failure.supportId ? ` ${t("tx.error.code", { code: failure.supportId })}` : ""}
            </span>
          ) : undefined
        }
        onConfirm={() => void act("delete")}
      />
    </section>
  );
}

/**
 * «…» «Ще дії» (FIN-03@PoC FR 27; canvas PocMoneyTxDetail): «Приховати транзакцію» only for a «Можливий дубль» that is
 * no side of a transfer (FR 18) and not of a manual and an imported pair (FR 17: «Об'єднати» only) — «Показати транзакцію» once hidden (FR 16); «Історія змін»; «Видалити» for a transaction
 * entered by hand, last, after a separator — not while duplicates are merged into it (the server refuses with
 * `TRANSACTION_MERGED`; «Роз'єднати» comes first). «Історія змін» opens its own page (CMP-21@PoC). «Позначити як переказ» (IMP-03@PoC FR 24: a free transaction only) opens the list of
 * candidates; «Об'єднати з іншою» comes with its screen: the menu shows no item that does nothing (PR body).
 */
function MoreMenu({
  data,
  merchantData,
  onDelete,
  onAction,
  onSplit,
  onMergeMerchant,
  onUnmergeMerchant,
  onMergeDuplicate,
  similar,
}: {
  data: DetailData;
  merchantData: TxMerchant | null;
  onDelete: () => void;
  onAction: (action: DetailAction) => void;
  onSplit: (() => void) | null;
  onMergeMerchant: () => void;
  onUnmergeMerchant: () => void;
  onMergeDuplicate: (() => void) | null;
  similar: string | null;
}) {
  const t = useT();
  const tx = data.transaction;
  const items: MenuItem[] = [];
  // BUD-13@PoC FR 1, FR 10: «Розділити» and «Схожі транзакції» are items of «…» (owner, 2026-12-10).
  if (onSplit && !tx.split)
    items.push({ id: "split", label: t("tx.split.open"), icon: "columns", onSelect: onSplit });
  if (onSplit && tx.split)
    items.push({
      id: "unsplit",
      label: t("txDetail.unsplit"),
      icon: "columns",
      onSelect: () => onAction("unsplit"),
    });
  if (similar) items.push({ id: "similar", label: t("txDetail.similar"), icon: "search", href: similar });
  if (merchantData?.merchant)
    items.push({
      id: "merge-merchant",
      label: t("txDetail.menu.merge"),
      icon: "share",
      onSelect: onMergeMerchant,
    });
  if (merchantData?.joinedFrom)
    items.push({
      id: "unmerge-merchant",
      label: t("txDetail.menu.unmerge"),
      icon: "minus",
      onSelect: onUnmergeMerchant,
    });
  if (onMergeDuplicate)
    items.push({ id: "merge", label: t("txDetail.merge"), icon: "share", onSelect: onMergeDuplicate });
  items.push({
    id: "history",
    label: t("txDetail.menu.history"),
    icon: "list",
    href: hrefFor(transactionHistoryPath(tx.id)),
  });
  if (tx.hidden && tx.mergedInto === null)
    items.push({ id: "show", label: t("txDetail.menu.show"), icon: "eye", onSelect: () => onAction("show") });
  else if (
    !tx.hidden &&
    data.possibleDuplicate &&
    tx.transfer === null &&
    // FR 17, FR 18, AC26: of a manual and an imported one neither is hidden — only «Об'єднати» or «Не дубль».
    data.duplicatePair?.manualAndImported !== true
  )
    items.push({
      id: "hide",
      label: t("txDetail.menu.hide"),
      icon: "eye-off",
      onSelect: () => onAction("hide"),
    });
  if (tx.mergedDuplicates.length > 0)
    items.push({
      id: "unmerge",
      label: t("txDetail.unmerge"),
      icon: "minus",
      onSelect: () => onAction("unmerge"),
    });
  if (tx.source === "manual" && tx.mergedDuplicates.length === 0)
    items.push({
      id: "delete",
      label: t("txDetail.menu.delete"),
      icon: "trash",
      danger: true,
      onSelect: onDelete,
    });
  return (
    // One or two stay icons beside «✕»: the panel is 440 px wide.
    <MoreActions items={items} look="icon" />
  );
}

/** «✕ Помилка», what failed, «Спробувати ще раз» and «Код: …» (canvas PocStates). */
export function LoadError({
  body,
  supportId,
  retry,
}: {
  body: string;
  supportId: string | undefined;
  retry: () => void;
}) {
  const t = useT();
  return (
    <div className="txd-state" role="alert">
      <p className="txd-error-title">{t("tx.error.title")}</p>
      <p>{body}</p>
      <Button label={t("tx.error.retry")} onClick={retry} />
      {supportId ? <p className="ws-muted">{t("tx.error.code", { code: supportId })}</p> : null}
    </div>
  );
}
