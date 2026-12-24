import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { formatMoney, formatNumber, useI18n, type Locale } from "@willowsum/i18n";
import { Button, Dialog } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import type { operations } from "@willowsum/api-contract";
import { loadActiveAccounts } from "./api.ts";
import type { TypedRow } from "./typedFields.ts";
import { rowsText } from "./model.ts";
import { decide } from "./reviewApi.ts";
import { bounded } from "./useReviewStep.ts";

/**
 * IMP-01@PoC FR 11: «пропустити всі рядки з помилкою» in one action, on «Перевірка» and on a refused apply. Never by
 * itself: the confirmation says how many rows are left out, from which accounts, the sums by currency of the amounts that
 * were read, how many are unknown, and that balances may then differ. The same way brings them back. The writing is the
 * existing row decision, sent in parts of at most {@link PER_REQUEST}.
 */
type Summary = operations["getImportErrorRows"]["responses"][200]["content"]["application/json"];
type Action = "exclude" | "include";
export interface LeaveOutHandle {
  /** Asks to confirm the skip of one file's rows: the choice inside its question. */
  readonly skip: (fileId: string) => void;
  readonly restore: (fileId: string) => void;
}

/** The API takes at most this many decisions in one request (`DECISIONS_PER_REQUEST`). */
export const PER_REQUEST = 200;

/** A sum as money; a code the formatter does not know is shown beside the number. Display only. */
export const money = (locale: Locale, value: string, currency: string): string =>
  /^[A-Z]{3}$/.test(currency)
    ? formatMoney(locale, value, currency)
    : `${formatNumber(locale, value)} ${currency}`;

/**
 * The summary without the rows that must stay: a row that only waits for its account's currency (see `errorRows`). The
 * server counts it as an error and as one of unknown currency (never in a sum), so only the counts change. Several
 * accounts of one file cannot be told apart here: they are then shown as one line of the file.
 */
function narrow(s: Summary, only: ReadonlyMap<string, ReadonlySet<number>>): Summary {
  const waiting = new Map<string, number>();
  const files = s.files.map((f) => {
    const set = only.get(f.fileId);
    if (!set) return f;
    const rows = f.rows.filter((r) => set.has(r));
    if (rows.length < f.rows.length) waiting.set(f.fileId, f.rows.length - rows.length);
    return { ...f, rows };
  });
  if (waiting.size === 0) return s;
  let accounts = s.accounts.filter((a) => !waiting.has(a.fileId));
  for (const [fileId, less] of waiting) {
    const mine = s.accounts.filter((a) => a.fileId === fileId);
    const total = (key: "rows" | "unknownAmountRows" | "unknownCurrencyRows") =>
      mine.reduce((n, a) => n + a[key], 0);
    const rows = total("rows") - less;
    if (rows <= 0) continue;
    const one = mine.length === 1 ? mine[0]! : null;
    accounts = [
      ...accounts,
      {
        fileId,
        accountId: one?.accountId ?? null,
        name: one?.name ?? null,
        rows,
        sums: mine.flatMap((a) => a.sums),
        unknownAmountRows: total("unknownAmountRows"),
        unknownCurrencyRows: Math.max(0, total("unknownCurrencyRows") - less),
      },
    ];
  }
  return { rowCount: files.reduce((n, f) => n + f.rows.length, 0), files, accounts };
}

interface Asked {
  readonly action: Action;
  readonly summary: Summary;
  /** The names of the space's accounts by id; empty when they cannot be read. */
  readonly accounts: ReadonlyMap<string, string>;
}

export function LeaveOutErrors({
  batchId,
  fileNames,
  round,
  onChanged,
  onDone,
  ref,
  inCards = false,
  onCounted,
  onTyped,
  only,
}: {
  batchId: string;
  fileNames: ReadonlyMap<string, string>;
  /** A number that grows when a row decision was saved elsewhere on the screen: the rows are counted again. */
  round: number;
  onChanged?: (() => void) | undefined;
  /** Told what was saved in full. */
  onDone?: (action: Action) => void;
  ref?: Ref<LeaveOutHandle>;
  /**
   * The questions say what was skipped and offer the way back: only the button for all rows stands here, and only when
   * two files or more have such rows.
   */
  inCards?: boolean;
  /** How many skipped rows with an error each file has. */
  onCounted?: (leftOut: ReadonlyMap<string, number>) => void;
  /** IMP-05@main-flows FR 7: the rows typed by hand of each file that has them. Keep it stable between renders. */
  onTyped?: (typed: ReadonlyMap<string, readonly TypedRow[]>) => void;
  /** By file: the only rows that may be skipped, where the server's list holds more. Keep it stable between renders. */
  only?: ReadonlyMap<string, ReadonlySet<number>>;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [summary, setSummary] = useState<Summary | "failed" | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState<{ done: number; all: number } | null>(null);
  const [done, setDone] = useState<{ action: Action; rows: number; fileId: string | undefined } | null>(null);
  const [own, setOwn] = useState(0);
  const alive = useRef(true);
  // The pressed button leaves with the rows it counted: the focus goes to what says the outcome.
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // In the questions it is the heading of the file's card.
    if (done) (said.current ?? document.getElementById(`errors:${done.fileId}-h`))?.focus();
  }, [done]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    const o = await bounded(
      outcome(api.GET("/v1/import/batches/{batchId}/error-rows", { params: { path: { batchId } } })),
    );
    if (!o.ok) return null;
    return only ? narrow(o.data, only) : o.data;
  }, [api, batchId, only]);

  useEffect(() => {
    let live = true;
    void read().then((s) => {
      if (live) setSummary(s ?? "failed");
    });
    return () => {
      live = false;
    };
  }, [read, round, own]);

  const ask = useCallback(
    async (action: Action, fileId?: string) => {
      setOpening(true);
      setDone(null);
      setFailed(null);
      // Read again: the confirmation says what is true now.
      const [now, accounts] = await Promise.all([read(), bounded(loadActiveAccounts(api))]);
      if (!alive.current) return;
      setOpening(false);
      if (!now) return setSummary("failed");
      setSummary(now);
      // Without the accounts the file's own names stand in.
      const names = new Map(accounts.ok ? accounts.data.map((a) => [a.id, a.name]) : []);
      const mine = <T extends { fileId: string }>(list: T[]) =>
        fileId ? list.filter((x) => x.fileId === fileId) : list;
      const files = mine(now.files);
      const rowCount = fileId ? files.reduce((n, f) => n + f.rows.length, 0) : now.rowCount;
      setAsked({
        action,
        summary: { rowCount, files, accounts: mine(now.accounts) },
        accounts: names,
      });
    },
    [api, read],
  );

  useImperativeHandle(
    ref,
    () => ({ skip: (id) => void ask("exclude", id), restore: (id) => void ask("include", id) }),
    [ask],
  );

  useEffect(() => {
    if (summary && summary !== "failed")
      onCounted?.(new Map(summary.files.map((f) => [f.fileId, f.leftOut.length])));
  }, [summary, onCounted]);

  useEffect(() => {
    if (summary && summary !== "failed")
      onTyped?.(new Map(summary.files.flatMap((f) => (f.typed ? [[f.fileId, f.typed] as const] : []))));
  }, [summary, onTyped]);

  const send = async ({ action, summary: s }: Asked) => {
    const decisions = s.files.flatMap((f) =>
      (action === "exclude" ? f.rows : f.leftOut).map((row) => ({
        kind: "row" as const,
        fileId: f.fileId,
        row,
        action,
      })),
    );
    setSending(true);
    setFailed(null);
    let sent = 0;
    while (sent < decisions.length) {
      const part = decisions.slice(sent, sent + PER_REQUEST);
      const o = await bounded(decide(api, batchId, part));
      if (!alive.current) return;
      if (!o.ok) break;
      sent += part.length;
    }
    setSending(false);
    if (sent < decisions.length) setFailed({ done: sent, all: decisions.length });
    else {
      setAsked(null);
      setDone({ action, rows: sent, fileId: s.files[0]?.fileId });
      onDone?.(action);
    }
    setOwn((n) => n + 1);
    if (sent > 0) onChanged?.();
  };

  if (summary === null) return null;
  if (summary === "failed")
    return (
      <div className="imp-leave-out" role="alert">
        <span>{t("importReview.leaveOut.loadError")}</span>
        <Button
          label={t("importReview.leaveOut.reload")}
          onClick={() => {
            setSummary(null);
            setOwn((n) => n + 1);
          }}
        />
      </div>
    );
  const errors = summary.rowCount;
  const leftOut = summary.files.reduce((n, f) => n + f.leftOut.length, 0);
  if (errors === 0 && leftOut === 0 && done === null) return null;
  const all = errors > 0 && summary.files.filter((f) => f.rows.length > 0).length >= (inCards ? 2 : 1);

  return (
    <div className="imp-leave-out">
      {done && !inCards ? (
        <p role="status" ref={said} tabIndex={-1}>
          {t(`importReview.leaveOut.done.${done.action}`, { rows: rowsText(t, locale, done.rows) })}
        </p>
      ) : null}
      {all ? (
        <Button
          label={t("importReview.leaveOut.button", { rows: rowsText(t, locale, errors) })}
          loading={opening}
          onClick={() => void ask("exclude")}
        />
      ) : null}
      {leftOut > 0 && !inCards ? (
        <Button
          label={t("importReview.leaveOut.undo", { rows: rowsText(t, locale, leftOut) })}
          variant="quiet"
          loading={opening}
          onClick={() => void ask("include")}
        />
      ) : null}
      {asked ? (
        <Confirm
          asked={asked}
          fileNames={fileNames}
          sending={sending}
          error={
            failed
              ? t("importReview.leaveOut.saveError", {
                  done: formatNumber(locale, String(failed.done)),
                  total: formatNumber(locale, String(failed.all)),
                })
              : undefined
          }
          onClose={() => setAsked(null)}
          // A second try sends the whole list again: a row's decision replaces the one before.
          onConfirm={() => void send(asked)}
        />
      ) : null}
    </div>
  );
}

function Confirm({
  asked,
  fileNames,
  sending,
  error,
  onClose,
  onConfirm,
}: {
  asked: Asked;
  fileNames: ReadonlyMap<string, string>;
  sending: boolean;
  error: string | undefined;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t, locale } = useI18n();
  const { action, summary, accounts } = asked;
  const exclude = action === "exclude";
  const count = exclude ? summary.rowCount : summary.files.reduce((n, f) => n + f.leftOut.length, 0);
  return (
    <Dialog
      open
      onClose={() => (sending ? undefined : onClose())}
      title={t(`importReview.leaveOut.${action}.title`)}
      text={t(`importReview.leaveOut.${action}.text`, { rows: rowsText(t, locale, count) })}
      icon="warning"
      tone="warning"
      align="start"
      closeLabel={t("shell.close")}
      busy={sending}
      error={error}
      actions={[
        { label: t("importReview.leaveOut.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t(`importReview.leaveOut.${action}.confirm`),
          busyLabel: t("importReview.saving"),
          variant: "primary",
          disabled: count === 0,
          onClick: onConfirm,
        },
      ]}
    >
      {exclude ? (
        <>
          <ul className="imp-leave-out-accounts">
            {summary.accounts.map((a, i) => (
              <li key={`${a.fileId}/${i}`}>
                <b>
                  {(a.accountId ? accounts.get(a.accountId) : undefined) ??
                    a.name ??
                    fileNames.get(a.fileId) ??
                    a.fileId}
                </b>
                {`: ${rowsText(t, locale, a.rows)}`}
                {a.sums.map((s, n) => (
                  // «витрати» names the direction: the minus of the server's sum is not shown beside it.
                  <span key={`${s.currency}/${n}`}>
                    {[
                      s.income !== "0" || s.expense === "0"
                        ? t("importReview.leaveOut.income", { sum: money(locale, s.income, s.currency) })
                        : null,
                      s.expense !== "0"
                        ? t("importReview.leaveOut.expense", {
                            sum: money(locale, s.expense.replace(/^-/, ""), s.currency),
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                ))}
                {a.unknownAmountRows > 0 ? (
                  <span>
                    {t("importReview.leaveOut.unknown", {
                      rows: rowsText(t, locale, a.unknownAmountRows),
                    })}
                  </span>
                ) : null}
                {a.unknownCurrencyRows > 0 ? (
                  <span>
                    {t("importReview.leaveOut.noCurrency", {
                      rows: rowsText(t, locale, a.unknownCurrencyRows),
                    })}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p>{t("importReview.leaveOut.balances")}</p>
        </>
      ) : null}
    </Dialog>
  );
}
