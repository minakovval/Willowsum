import { useId } from "react";
import { formatDate, formatMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { EmptyState, ErrorState, Skeleton } from "@willowsum/ui";
import { reparseError } from "../importTemplates/ReparseDialog.tsx";
import type { Live } from "./useRulesData.ts";

/** A text value shown as the server sent it; a date or amount only when it can be formatted. */
function money(locale: Parameters<typeof formatMoney>[0], amount: string | null, currency: string | null) {
  if (amount === null) return "";
  if (!currency) return amount;
  try {
    return formatMoney(locale, amount, currency);
  } catch {
    return `${amount} ${currency}`;
  }
}
function day(locale: Parameters<typeof formatDate>[0], date: string | null) {
  if (!date) return "";
  try {
    return formatDate(locale, date);
  } catch {
    return date;
  }
}

/**
 * IMP-09@PoC FR 6, FR 10, AC1, AC10 (S-172): «Результат · попередній перегляд» under the settings. Each change of a rule
 * shows how the rows are read — the state (a word, not only a mark), the date, the amount, the currency and the
 * description. The numbers (rows read, errors) are the server's. A refused recipe has its own state: the errors with the field.
 */
export function LivePreview({
  state,
  systemRoles,
  onRetry,
}: {
  state: Live;
  /** The reading already shows roles the system gave: the preview waits for a role of the person's. */
  systemRoles: boolean;
  onRetry: () => void;
}) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const body = () => {
    switch (state.kind) {
      case "idle":
        return (
          <EmptyState
            placement="area"
            icon="documents"
            title={t(systemRoles ? "importRules.live.system" : "importRules.live.empty")}
            text={t(systemRoles ? "importRules.live.system.text" : "importRules.live.empty.text")}
          />
        );
      case "loading":
        return (
          <div role="status" aria-busy="true" aria-label={t("importRules.live.loading")}>
            <Skeleton variant="row" lines={4} />
          </div>
        );
      case "error": {
        const e = reparseError(t, state.failed);
        return (
          <ErrorState placement="block" text={t("importRules.live.error")} code={e.code} onRetry={onRetry} />
        );
      }
      case "invalid":
        return <p className="imr-note ws-muted">{t("importRules.live.invalid")}</p>;
      case "ready": {
        const d = state.data;
        // IMP-09@main-flows AC1: the account column appears when the recipe maps one (the server gives a row its account).
        const withAccount = d.rows.some((r) => r.account !== null && r.account !== undefined);
        const cols = withAccount
          ? (["row", "state", "date", "amount", "currency", "description", "account"] as const)
          : (["row", "state", "date", "amount", "currency", "description"] as const);
        const read = d.states.ok + d.states["needs-review"] + d.states["needs-clarification"];
        return (
          <>
            <p className="imr-counts" role="status">
              <span>{t("importRules.live.read", { count: number(read) })}</span>
              <span aria-hidden="true"> · </span>
              <span>{t("importRules.live.errors", { count: number(d.states.error) })}</span>
            </p>
            {d.rows.length === 0 ? (
              <p className="imr-note ws-muted">{t("importRules.live.none")}</p>
            ) : (
              <div
                className="imp-orig-scroll"
                role="region"
                aria-label={t("importRules.live.table")}
                tabIndex={0}
              >
                <table className="imp-orig-grid imr-live">
                  <thead>
                    <tr>
                      {cols.map((c) => (
                        <th key={c} scope="col">
                          {t(`importRules.live.col.${c}` as MessageKey)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.row} data-state={r.state}>
                        <td>{number(r.row)}</td>
                        <td>
                          {r.state === "ok"
                            ? t("reparse.state.ok")
                            : t(`importReview.state.${r.state}` as MessageKey)}
                        </td>
                        <td>{day(locale, r.date)}</td>
                        <td className="imr-num">{money(locale, r.amount, r.currency)}</td>
                        <td>{r.currency ?? ""}</td>
                        <td>{r.description ?? ""}</td>
                        {withAccount ? <td>{r.account ?? ""}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {d.more ? (
              <p className="imr-note ws-muted">
                {t("importRules.live.more", { count: number(d.rows.length) })}
              </p>
            ) : null}
          </>
        );
      }
    }
  };
  return (
    <section className="imr-block" aria-labelledby={titleId}>
      <h2 id={titleId} className="imr-h">
        {t("importRules.live.title")}
      </h2>
      {body()}
    </section>
  );
}
