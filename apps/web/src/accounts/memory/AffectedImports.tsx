import { useCallback, useEffect, useRef, useState } from "react";
import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import { Banner, Button, ChangedValue } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { loadBatch } from "../../import/api.ts";
import { RollbackDialog } from "../../import/RollbackDialog.tsx";
import { rollbackBatch, type RollbackMode } from "../../import/resultApi.ts";
import { failureOf, type Failure } from "../../import/useReviewStep.ts";
import { refreshReviewCount } from "../../transactions/reviewCount.ts";
import type { Affected, FieldName } from "./memoryModel.ts";

/** One saved change: the version is the one the server answered. */
export type Change = { readonly formatId: string; readonly field: FieldName; readonly version: number };

type Found = { kind: "loading" } | { kind: "error" } | { kind: "ready"; items: Affected[]; more: boolean };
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
  const [opening, setOpening] = useState(false);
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
      const newest = [...items.values()].sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
      setFound({ kind: "ready", items: newest, more });
    });
    return () => {
      live = false;
    };
  }, [api, accountId, changes, attempt]);

  const ask = async (item: Affected) => {
    setOpening(true);
    setFailed(null);
    setFailure(null);
    const b = await loadBatch(api, item.batchId);
    setOpening(false);
    if (!b.ok) return setFailed({ batchId: item.batchId, step: "open" });
    const until = b.data.rollbackUntil;
    if (b.data.state === "rolled-back") setCancelled((was) => new Set(was).add(item.batchId));
    else if (b.data.state !== "applied" || !until) setClosed((was) => new Set(was).add(item.batchId));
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
      if (!o.ok && b && !b.ok) {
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
      // The button that opened the dialog is gone: focus goes to the list's heading.
      setTimeout(() => title.current?.focus(), 0);
      return true;
    },
    [api, target],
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
            <li key={`${item.batchId}/${item.fileId}`} className="ws-divided-item">
              <span className="acm-main">
                <bdi>{item.fileName}</bdi>
                <span className="imp-note">
                  {cancelled.has(item.batchId) ? (
                    <ChangedValue before={count} after={t("accountMemory.affected.cancelled")} />
                  ) : (
                    `${count}, ${t("accountMemory.affected.added", { date: formatDate(locale, item.appliedAt.slice(0, 10)) })}`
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
                  ariaLabel={`${t("importDone.cancel.action")}: ${item.fileName}`}
                  loading={opening}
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
