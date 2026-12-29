import { useCallback, useEffect, useRef, useState } from "react";
import { formatDate, useI18n } from "@willowsum/i18n";
import { Banner, Button, ConfirmDialog, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { NotFoundPage } from "../../pages/NotFoundPage.tsx";
import { AppLayout } from "../../pages/AppLayout.tsx";
import { ACCOUNTS, accountPath, memoryAccountIdOf } from "../../routing/routes.ts";
import { hrefFor, useHashPath } from "../../routing/useHashPath.ts";
import { useDocumentTitle } from "../../useDocumentTitle.ts";
import { useAccount } from "../card.ts";
import { maskedNumber } from "../format.ts";
import { fieldName, valueText, columnName, type Format } from "./memoryModel.ts";
import "../../import/import.css";
import "./account-memory.css";

type Load =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; supportId?: string | undefined }
  | { kind: "ready"; formats: Format[]; canWrite: boolean };
type Notice = "wiped" | "deleted" | null;
type Asking = { kind: "erase" } | { kind: "delete"; format: Format };

/**
 * ENG-09@engine FR 6, FR 13 «Як ми читаємо файли цього рахунку»: what is remembered about an account's statements;
 * a format or everything erased. Off the engine or without the right to see the account the server answers
 * «not found», and so does this page.
 */
export function AccountMemoryPage() {
  const accountId = memoryAccountIdOf(useHashPath()) ?? "";
  return <Memory key={accountId} accountId={accountId} />;
}

function Memory({ accountId }: { accountId: string }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const account = useAccount(accountId);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [askFailed, setAskFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = t("accountMemory.title");
  useDocumentTitle(title);

  /** `keep`: a failed re-read leaves what is on the screen. Answers the formats it read. */
  const read = useCallback(
    async (keep?: "keep"): Promise<Format[] | null> => {
      const [list, me] = await Promise.all([
        outcome(api.GET("/v1/import/accounts/{accountId}/formats", { params: { path: { accountId } } })),
        outcome(api.GET("/v1/me/permissions")),
      ]);
      if (list.ok && me.ok) {
        setLoad({
          kind: "ready",
          formats: list.data.items,
          canWrite: me.data.permissions.some((p) => p === "household.data.write"),
        });
        return list.data.items;
      }
      if (!list.ok && list.kind === "problem" && list.problem.code === "NOT_FOUND")
        setLoad({ kind: "missing" });
      else if (!keep) {
        const bad = list.ok ? me : list;
        setLoad({ kind: "error", supportId: !bad.ok && bad.kind === "problem" ? bad.supportId : undefined });
      }
      return null;
    },
    [api, accountId],
  );
  useEffect(() => {
    void Promise.resolve().then(() => read());
  }, [read]);

  if (load.kind === "missing" || account.state.kind === "missing") return <NotFoundPage />;

  const formats = load.kind === "ready" ? load.formats : [];
  const canWrite = load.kind === "ready" && load.canWrite;
  const data = account.state.kind === "ready" ? account.state.data : null;

  const confirm = async () => {
    if (!asking) return;
    setBusy(true);
    setAskFailed(false);
    const o = await outcome(
      asking.kind === "erase"
        ? api.DELETE("/v1/import/accounts/{accountId}/formats", { params: { path: { accountId } } })
        : api.DELETE("/v1/import/accounts/{accountId}/formats/{formatId}", {
            params: { path: { accountId, formatId: asking.format.id } },
          }),
    );
    const isGone = (f: Format) => asking.kind === "erase" || f.id === asking.format.id;
    if (o.ok) setLoad({ kind: "ready", formats: formats.filter((f) => !isGone(f)), canWrite });
    else {
      // The answer may be lost, or the format deleted elsewhere: the screen shows what the server has.
      const there = await read("keep");
      if (!there || there.some(isGone)) {
        setBusy(false);
        return setAskFailed(true);
      }
    }
    setBusy(false);
    setNotice(asking.kind === "erase" ? "wiped" : "deleted");
    setAsking(null);
    setTimeout(() => heading.current?.focus(), 0);
  };

  const under = data
    ? [
        data.name,
        data.number ? maskedNumber(data.number.last4) : null,
        data.currencies.map((c) => c.currency).join(", "),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <AppLayout sectionId="money" pageId={ACCOUNTS.id}>
      <div className="imp">
        <p>
          <a href={hrefFor(accountPath(accountId))}>{t("accountMemory.back")}</a>
        </p>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {under ? <p className="imp-note">{under}</p> : null}
        {notice === "wiped" ? (
          <Banner
            tone="success"
            title={t("accountMemory.wiped.title")}
            text={t("accountMemory.wiped.text")}
          />
        ) : notice === "deleted" ? (
          <Banner
            tone="success"
            title={t("accountMemory.deleted.title")}
            text={t("accountMemory.deleted.text")}
          />
        ) : null}
        {load.kind === "loading" ? (
          <div className="ws-card" aria-busy="true">
            <Skeleton variant="text" lines={5} />
          </div>
        ) : load.kind === "error" ? (
          <Banner
            tone="error"
            title={t("accounts.error.title")}
            text={[
              t("accountMemory.error"),
              load.supportId ? t("accounts.error.code", { code: load.supportId }) : "",
            ]
              .join(" ")
              .trim()}
            action={{
              label: t("accounts.error.retry"),
              onAction: () => {
                setLoad({ kind: "loading" });
                void read();
              },
            }}
          />
        ) : formats.length === 0 ? (
          notice ? null : (
            <p className="ws-muted">{t("accountMemory.empty")}</p>
          )
        ) : (
          formats.map((format) => (
            <section key={format.id} className="ws-card imp-q" aria-labelledby={`acm-${format.id}`}>
              <h2 id={`acm-${format.id}`} className="acm-title">
                {t("accountMemory.format", { number: String(format.number) })}
              </h2>
              <p className="imp-note">
                {t("accountMemory.confirmed", {
                  date: formatDate(locale, format.confirmedAt.slice(0, 10)),
                  count: String(format.columns.length),
                })}
              </p>
              <p className="imp-q-text">{t("accountMemory.intro")}</p>
              <ul className="acm-list">
                {format.fields.map((field) => {
                  const name = fieldName(t, field.field);
                  const text = (value: unknown, columns: readonly number[]) =>
                    valueText(t, format, field.field, value, columns);
                  const before = field.undistinguished
                    ? t("accountMemory.undistinguished")
                    : text(field.value, field.columns);
                  const from = [
                    field.field === "primaryDate" || field.field === "roles" || field.columns.length === 0
                      ? null
                      : field.columns.map((c) => columnName(t, format, c)).join(", "),
                    field.ground === "proof"
                      ? t("accountMemory.fromFile")
                      : field.ground === "person"
                        ? t("accountMemory.fromYou")
                        : null,
                  ].filter(Boolean);
                  return (
                    <li key={field.field} className="ws-divided-item">
                      <span className="acm-main">
                        <span className="imp-note">{name}</span>
                        <strong>{before}</strong>
                        {from.length > 0 ? <span className="imp-note">{from.join(" · ")}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {canWrite ? (
                <div className="imp-q-foot">
                  <Button
                    label={t("accountMemory.delete")}
                    ariaLabel={`${t("accountMemory.delete")} ${format.number}`}
                    disabled={busy}
                    onClick={() => {
                      setAskFailed(false);
                      setAsking({ kind: "delete", format });
                    }}
                  />
                </div>
              ) : null}
            </section>
          ))
        )}
        {canWrite && formats.length > 0 ? (
          <div className="imp-q-foot">
            <Button
              label={t("accountMemory.erase")}
              disabled={busy}
              onClick={() => {
                setAskFailed(false);
                setAsking({ kind: "erase" });
              }}
            />
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={
          asking?.kind === "delete"
            ? t("accountMemory.delete.title", { number: String(asking.format.number) })
            : t("accountMemory.erase.title")
        }
        text={t(asking?.kind === "delete" ? "accountMemory.delete.text" : "accountMemory.erase.text")}
        closeLabel={t("shell.close")}
        cancelLabel={t("accountMemory.cancel")}
        confirmLabel={t(
          asking?.kind === "delete" ? "accountMemory.delete.confirm" : "accountMemory.erase.confirm",
        )}
        busy={busy}
        error={askFailed ? t("accountMemory.delete.failed") : undefined}
        onConfirm={() => void confirm()}
      />
    </AppLayout>
  );
}
