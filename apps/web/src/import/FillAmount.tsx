import { useEffect, useState } from "react";
import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import {
  Banner,
  Button,
  Checkbox,
  ChoiceCard,
  ChoiceGroup,
  Dialog,
  ErrorState,
  SearchSelect,
  Skeleton,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { currencyGroups } from "./AccountCurrency.tsx";
import {
  addCurrency,
  addsItself,
  fillDecision,
  fillTargets,
  loadFillAccounts,
  loadFillPreview,
  needsAdding,
  refusalKey,
  useLoaded,
  type FillChoice,
  type FillPreview,
} from "./fillAmount.ts";
import { money } from "./leaveOut.tsx";
import { decide, loadReviewRows, type DecisionInput, type ReviewRow } from "./reviewApi.ts";
import { useFileRows } from "./useFileRows.ts";
import { bounded } from "./useReviewStep.ts";

/** The filled rows shown at first, and each «Показати ще». */
const STEP = 5;

/**
 * IMP-05@main-flows FR 10: the action of the question about rows with an error. Nothing is offered when the server names
 * no column; the check reads anew when the step does.
 */
export function FillOffer({
  batchId,
  fileId,
  again,
  onOpen,
}: {
  batchId: string;
  fileId: string;
  again: unknown;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const offers = useLoaded(fileId, () => loadFillPreview(api, batchId, fileId, null), again);
  if (offers.failed)
    return <Button variant="quiet" label={t("importQ.fill.offerRetry")} onClick={offers.retry} />;
  if (!offers.data?.columns.length) return null;
  return <Button label={t("importQ.fill.action")} onClick={onOpen} />;
}

/** The count, what stays and up to three examples of the server's preview. */
function Preview({ preview }: { preview: NonNullable<FillPreview["preview"]> }) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  return (
    <>
      <p>
        <b>{t("importQ.fill.rows", { count: num(preview.rows) })}</b>
      </p>
      {preview.stillEmpty > 0 ? (
        <p>{t("importQ.fill.stillEmpty", { count: num(preview.stillEmpty) })}</p>
      ) : null}
      {preview.unsureSign > 0 ? (
        <p>{t("importQ.fill.unsureSign", { count: num(preview.unsureSign) })}</p>
      ) : null}
      <ul className="imp-cur-examples" aria-label={t("importQ.fill.examples")}>
        {preview.examples.map((e) => (
          <li key={e.row}>
            <span>
              {t("importQ.typed.row", { row: num(e.row) })}
              {e.date ? <> · {formatDate(locale, e.date)}</> : null}
              {e.description ? (
                <>
                  {" · "}
                  <bdi>{e.description}</bdi>
                </>
              ) : null}
            </span>
            <span className="imp-cur-amounts">{money(locale, e.amount, e.currency)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * IMP-05@main-flows FR 10–12: the column and the currency, both chosen by the person, and the server's preview of the
 * choice. An account of one currency takes the chosen one only by «+ додати ще валюту», sent in the same request.
 */
export function FillDialog({
  batchId,
  fileId,
  file,
  chosen,
  decisions,
  fileCurrency,
  onClose,
  onSaved,
}: {
  batchId: string;
  fileId: string;
  file: string;
  /** The stored choice, when it is being changed. */
  chosen: FillChoice | null;
  decisions: readonly DecisionInput[];
  fileCurrency: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [column, setColumn] = useState<number | null>(chosen?.column ?? null);
  const [currency, setCurrency] = useState(chosen?.currency ?? "");
  const [add, setAdd] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<ReturnType<typeof refusalKey>>(null);

  const offers = useLoaded("columns", () => loadFillPreview(api, batchId, fileId, null));
  const accounts = useLoaded("accounts", () => loadFillAccounts(api, batchId, fileId));
  const choice = column !== null && currency !== "" ? { column, currency } : null;
  const answer = useLoaded(choice ? `${column}:${currency}` : "", () =>
    choice ? loadFillPreview(api, batchId, fileId, choice) : Promise.resolve({ ok: true, data: null }),
  );
  const preview = choice ? (answer.data?.preview ?? null) : null;

  const targets = accounts.data
    ? fillTargets(fileId, accounts.data.boundId, decisions, accounts.data.accounts)
    : [];
  const lacking = currency === "" ? [] : targets.filter((x) => needsAdding(x, currency));
  const itself = currency === "" ? [] : targets.filter((x) => addsItself(x, currency));
  // The file's only account gets every filled row: without the currency the apply would be refused.
  const required = targets.length === 1 && lacking.length === 1 && !add.has(lacking[0]!.key);
  const change = () => setRefused(null);

  const save = async () => {
    if (!choice) return;
    setSending(true);
    setRefused(null);
    const out = await bounded(
      decide(api, batchId, [
        fillDecision(fileId, choice),
        ...lacking.filter((x) => add.has(x.key)).map((x) => addCurrency(fileId, x, currency)),
      ]),
    );
    setSending(false);
    const no = refusalKey(out);
    if (no) setRefused(no);
    else onSaved();
  };

  const num = (n: number) => formatNumber(locale, String(n));
  const columns = offers.data?.columns ?? [];
  return (
    <Dialog
      open
      onClose={() => (sending ? undefined : onClose())}
      title={t("importQ.fill.action")}
      text={t("importQ.fill.text", { file })}
      align="start"
      bar="form"
      closeLabel={t("shell.close")}
      busy={sending}
      error={refused ? t(refused) : undefined}
      actions={[
        { label: t("importQ.type.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("importQ.fill.confirm"),
          busyLabel: t("importReview.saving"),
          variant: "primary",
          disabled: !preview || preview.rows === 0 || !accounts.data || required,
          onClick: () => void save(),
        },
      ]}
    >
      <div className="imp-cur">
        {offers.failed ? (
          <ErrorState placement="block" text={t(offers.failed)} onRetry={offers.retry} />
        ) : !offers.data ? (
          <div aria-busy="true" role="status" aria-label={t("importQ.fill.loading")}>
            <Skeleton variant="row" lines={3} />
          </div>
        ) : (
          <>
            <ChoiceGroup
              mode="select"
              label={t("importQ.fill.column")}
              value={column === null ? null : String(column)}
              onChange={(v) => {
                if (sending || v === null) return;
                change();
                setColumn(Number(v));
              }}
            >
              <p className="imp-note">{t("importQ.fill.column")}</p>
              {columns.map((c) => (
                <ChoiceCard key={c.column} value={String(c.column)}>
                  <strong>
                    <bdi>{c.header}</bdi>
                  </strong>
                  <span className="imp-note">{t("importQ.fill.column.rows", { count: num(c.rows) })}</span>
                </ChoiceCard>
              ))}
            </ChoiceGroup>
            <SearchSelect
              label={t("importQ.fill.currency")}
              placeholder={t("importAccounts.cur.select.placeholder")}
              value={currency}
              groups={currencyGroups(t, locale, fileCurrency ? [fileCurrency] : [])}
              onChange={(v) => {
                change();
                setCurrency(v);
              }}
              disabled={sending}
            />
            {accounts.failed ? (
              <ErrorState placement="block" text={t("importQ.fill.accountsError")} onRetry={accounts.retry} />
            ) : null}
            {lacking.map((x) => (
              <div key={x.key} className="imp-fill-account">
                <p>{t("importQ.fill.lacks", { account: x.account.name, currency })}</p>
                <Checkbox
                  label={`${t("importAccounts.addCurrency.action")} ${currency}`}
                  checked={add.has(x.key)}
                  disabled={sending}
                  onChange={(on) =>
                    setAdd((s) => {
                      const next = new Set(s);
                      if (on) next.add(x.key);
                      else next.delete(x.key);
                      return next;
                    })
                  }
                />
              </div>
            ))}
            {itself.map((x) => (
              <p key={x.key}>{t("importQ.fill.addsItself", { account: x.account.name, currency })}</p>
            ))}
            <ul className="imp-fill-facts">
              <li>{t("importQ.fill.fact.currency")}</li>
              <li>{t("importQ.fill.fact.read")}</li>
              <li>{t("importQ.fill.fact.fee")}</li>
            </ul>
            <div className="imp-cur-preview" aria-live="polite">
              {!choice ? (
                <p className="imp-note">{t("importQ.fill.choose")}</p>
              ) : answer.failed ? (
                <ErrorState placement="block" text={t(answer.failed)} onRetry={answer.retry} />
              ) : preview ? (
                <Preview preview={preview} />
              ) : (
                <div aria-busy="true" role="status" aria-label={t("importQ.fill.loading")}>
                  <Skeleton variant="row" lines={3} />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** The rows of the file that hold a filled amount, a page of the review rows at a time until `wanted` are found. */
function useFilledRows(batchId: string, fileId: string, wanted: number, again: unknown) {
  const api = useAuthApi();
  const [read, setRead] = useState<{ rows: readonly ReviewRow[]; done: boolean; failed: boolean }>({
    rows: [],
    done: false,
    failed: false,
  });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const rows: ReviewRow[] = [];
      let cursor: string | null = null;
      do {
        const o: Awaited<ReturnType<typeof loadReviewRows>> = await bounded(
          loadReviewRows(api, batchId, fileId, undefined, cursor),
        );
        if (!live) return;
        if (!o.ok) return setRead((x) => ({ ...x, failed: true }));
        rows.push(...o.data.items.filter((r) => r.filled));
        cursor = o.data.nextCursor;
      } while (cursor !== null && rows.length < wanted);
      setRead({ rows, done: cursor === null, failed: false });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, wanted, again, round]);
  return { ...read, retry: () => setRound((n) => n + 1) };
}

/**
 * IMP-05@main-flows FR 12: the filled rows of one file in one block — each amount with «з колонки «…»», the whole choice
 * changed by «Змінити» and taken back by «Повернути порожні суми».
 */
export function FilledRows({
  batchId,
  fileId,
  file,
  choice,
  again,
  onChange,
  onReturned,
}: {
  batchId: string;
  fileId: string;
  file: string;
  choice: FillChoice;
  again: unknown;
  onChange: () => void;
  onReturned: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [limit, setLimit] = useState(STEP);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ReturnType<typeof refusalKey>>(null);
  // The count and the column's name are the server's.
  const answer = useLoaded(
    `${choice.column}:${choice.currency}`,
    () => loadFillPreview(api, batchId, fileId, choice),
    again,
  );
  const filled = useFilledRows(batchId, fileId, limit, again);
  const shown = filled.rows.slice(0, limit);
  const read = useFileRows(
    batchId,
    fileId,
    shown.map((r) => r.row),
  );
  const header = answer.data?.columns.find((c) => c.column === choice.column)?.header;
  const count = answer.data?.preview?.rows;
  const num = (n: number) => formatNumber(locale, String(n));

  const back = async () => {
    setBusy(true);
    setRefused(null);
    const out = await bounded(decide(api, batchId, [fillDecision(fileId, null)]));
    setBusy(false);
    const no = refusalKey(out);
    if (no) setRefused(no);
    else onReturned();
  };

  return (
    <section className="ws-card imp-q" aria-labelledby={`filled:${fileId}-h`}>
      <h3 id={`filled:${fileId}-h`} tabIndex={-1}>
        {count === undefined
          ? t("importQ.fill.block.pending")
          : t("importQ.fill.block", { count: num(count) })}
      </h3>
      <p className="imp-q-text">
        <bdi>{file}</bdi>
        {header === undefined ? null : (
          <>
            {" · "}
            {t("importQ.fill.from", { column: header })} · {choice.currency}
          </>
        )}
      </p>
      {refused ? <Banner tone="error" title={t(refused)} /> : null}
      {answer.failed || filled.failed ? (
        <ErrorState
          placement="block"
          text={t("importQ.fill.block.error")}
          onRetry={() => {
            answer.retry();
            filled.retry();
          }}
        />
      ) : null}
      <ul className="imp-typed" aria-label={t("importQ.fill.list", { file })}>
        {shown.map((r) => {
          const v = read.values.get(r.row);
          const name = v?.counterparty ?? v?.description;
          return (
            <li key={r.row}>
              <div className="imp-typed-head">
                <b>{t("importQ.typed.row", { row: num(r.fileRow ?? r.row) })}</b>
                {v?.date ? <span>{formatDate(locale, v.date)}</span> : null}
                {name ? <bdi>{name}</bdi> : null}
              </div>
              <div>
                <span className="imp-cur-amounts">{money(locale, r.filled!.amount, r.filled!.currency)}</span>{" "}
                <span className="imp-note">{t("importQ.fill.from", { column: r.filled!.header })}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {filled.rows.length > limit || !filled.done ? (
        <Button variant="quiet" label={t("importQ.fill.more")} onClick={() => setLimit((n) => n + STEP)} />
      ) : null}
      <div className="imp-q-foot">
        <Button
          label={t("importQ.typed.change")}
          ariaLabel={t("importQ.fill.change.of", { file })}
          onClick={onChange}
        />
        <Button variant="quiet" label={t("importQ.fill.back")} loading={busy} onClick={() => void back()} />
      </div>
    </section>
  );
}
