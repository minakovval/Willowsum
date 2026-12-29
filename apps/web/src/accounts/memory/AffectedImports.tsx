import { useCallback, useEffect, useRef, useState } from "react";
import { formatNumber, useI18n } from "@willowsum/i18n";
import { Banner, Button, ChangedValue } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { loadBatch } from "../../import/api.ts";
import { RollbackDialog } from "../../import/RollbackDialog.tsx";
import { rollbackBatch, type RollbackMode } from "../../import/resultApi.ts";
import { whenText } from "../../import/resultModel.ts";
import { failureOf, type Failure } from "../../import/useReviewStep.ts";
import { refreshReviewCount } from "../../transactions/reviewCount.ts";
import type { Affected, FieldName } from "./memoryModel.ts";

/** One saved change: the version is the one the server answered. */
export type Change = { readonly formatId: string; readonly field: FieldName; readonly version: number };

/** One import: the server answers one item per file, and the count of each is that of the whole import. */
type Row = Omit<Affected, "fileId" | "fileName" | "accountId"> & { fileNames: string[] };
type Found = { kind: "loading" } | { kind: "error" } | { kind: "ready"; items: Row[]; more: boolean };
type Target = { batchId: string; appliedAt: string; until: string };
/** What did not work for one import, told on its row. */
type Failed = { batchId: string; step: "open" | "rollback" | "unknown" };

/**
 * ENG-09@engine FR 7, FR 13: the applied imports the saved changes may have affected, as the server lists them for
 * this person; nothing when it lists none. «Скасувати імпорт» is the existing rollback; nothing is re-read by itself.
 */
export function AffectedImports({ accountId, changes }: { accountId: string; changes: readonly Change[] }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [found, setFound] = useState<Found>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const [rolling, setRolling] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [cancelled, setCancelled] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [opening, setOpening] = useState<string | null>(null);
  const busy = useRef(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    void Promise.all(
      changes.map(({ formatId, field, version }) =>
        outcome(
          api.GET("/v1/import/accounts/{accountId}/formats/{formatId}/affected-imports", {
            params: { path: { accountId, formatId }, query: { field, version } },
          }),
        ),
      ),
    ).then((answers) => {
      if (!live) return;
      const items = new Map<string, Affected>();
      let more = false;
      for (const a of answers) {
        // A format deleted since the change has nothing to list.
        if (!a.ok && a.kind === "problem" && a.problem.code === "NOT_FOUND") continue;
        if (!a.ok) return setFound({ kind: "error" });
        more ||= a.data.more;
        for (const item of a.data.items) items.set(`${item.batchId}/${item.fileId}`, item);
      }
      const imports = new Map<string, Row>();
      for (const { batchId, fileName, appliedAt, transactions, cancellable } of items.values()) {
        const row = imports.get(batchId);
        if (row) row.fileNames.push(fileName);
        else imports.set(batchId, { batchId, appliedAt, transactions, cancellable, fileNames: [fileName] });
      }
      const newest = [...imports.values()].sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
      setFound({ kind: "ready", items: newest, more });
    });
    return () => {
      live = false;
    };
  }, [api, accountId, changes, attempt]);

  // For an import whose button is gone: focus goes to the list's heading.
  const focusTitle = useCallback(() => void setTimeout(() => title.current?.focus(), 0), []);
  const close = useCallback(
    (batchId: string) => {
      setClosed((was) => new Set(was).add(batchId));
      focusTitle();
    },
    [focusTitle],
  );

  const ask = async (item: Row) => {
    if (busy.current) return;
    busy.current = true;
    setOpening(item.batchId);
    setFailed(null);
    setFailure(null);
    const b = await loadBatch(api, item.batchId);
    busy.current = false;
    setOpening(null);
    if (!b.ok) return setFailed({ batchId: item.batchId, step: "open" });
    const until = b.data.rollbackUntil;
    if (b.data.state === "rolled-back") {
      setCancelled((was) => new Set(was).add(item.batchId));
      focusTitle();
    } else if (b.data.state !== "applied" || !until || b.data.cancelAllowed === false) close(item.batchId);
    else setTarget({ batchId: item.batchId, appliedAt: item.appliedAt, until });
  };

  const rollback = useCallback(
    async (mode: RollbackMode) => {
      if (!target) return false;
      setRolling(true);
      setFailed(null);
      setFailure(null);
      const o = await rollbackBatch(api, target.batchId, mode);
      // The answer may be lost: the batch says whether it was cancelled.
      const b = o.ok ? null : await loadBatch(api, target.batchId);
      setRolling(false);
      const done = o.ok || (b?.ok === true && b.data.state === "rolled-back");
      // A retry cannot succeed: the time to cancel has passed.
      if (!done && !o.ok && o.kind === "problem" && o.problem.code === "IMPORT_ROLLBACK_EXPIRED") {
        close(target.batchId);
        return true;
      }
      // Only a refusal says that nothing was cancelled: after no answer or a 5xx the server may still finish.
      const refused = !o.ok && o.kind === "problem" && o.problem.status < 500;
      if (!o.ok && b && (!b.ok || (b.data.state !== "rolled-back" && !refused))) {
        // Not known: the dialog's «не вдалося» would be untrue, the row says what to do.
        setFailed({ batchId: target.batchId, step: "unknown" });
        return true;
      }
      if (!o.ok && b?.ok && b.data.state !== "rolled-back") {
        setFailure(failureOf(o));
        setFailed({ batchId: target.batchId, step: "rollback" });
        return false;
      }
      setCancelled((was) => new Set(was).add(target.batchId));
      void refreshReviewCount(api);
      focusTitle();
      return true;
    },
    [api, target, close, focusTitle],
  );

  if (found.kind === "loading") return null;
  if (found.kind === "error")
    return (
      <Banner
        tone="error"
        title={t("accountMemory.affected.error")}
        action={{ label: t("accounts.error.retry"), onAction: () => setAttempt((n) => n + 1) }}
      />
    );
  if (found.items.length === 0) return null;
  return (
    <section className="ws-card imp-q" aria-labelledby="acm-affected">
      <h3 id="acm-affected" ref={title} tabIndex={-1}>
        {t("accountMemory.affected.title")}
      </h3>
      <p className="imp-q-text">{t("accountMemory.affected.text")}</p>
      <ul className="acm-list">
        {found.items.map((item) => {
          const count = t("accountMemory.affected.count", {
            count: formatNumber(locale, String(item.transactions)),
          });
          return (
            <li key={item.batchId} className="ws-divided-item">
              <span className="acm-main">
                {item.fileNames.map((name, n) => (
                  <bdi key={n}>{name}</bdi>
                ))}
                <span className="imp-note">
                  {cancelled.has(item.batchId) ? (
                    <ChangedValue before={count} after={t("accountMemory.affected.cancelled")} />
                  ) : (
                    `${count}, ${t("accountMemory.affected.added", { date: whenText(locale, item.appliedAt) })}`
                  )}
                </span>
                {failed?.batchId === item.batchId ? (
                  <span className="imp-note" role="alert">
                    {t(`accountMemory.affected.${failed.step}Failed`)}
                  </span>
                ) : null}
              </span>
              {cancelled.has(item.batchId) ? null : !item.cancellable || closed.has(item.batchId) ? (
                <span className="imp-note">{t("accountMemory.affected.closed")}</span>
              ) : (
                <Button
                  label={t("importDone.cancel.action")}
                  ariaLabel={`${t("importDone.cancel.action")}: ${item.fileNames.join(", ")}`}
                  loading={opening === item.batchId}
                  onClick={() => void ask(item)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {found.more ? <p className="imp-note">{t("accountMemory.affected.more")}</p> : null}
      {target ? (
        <RollbackDialog
          batchId={target.batchId}
          open
          rolling={rolling}
          failure={failure}
          onClose={() => setTarget(null)}
          onRollback={rollback}
          cancel={{ appliedAt: target.appliedAt, until: target.until }}
        />
      ) : null}
    </section>
  );
}
