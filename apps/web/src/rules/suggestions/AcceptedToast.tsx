import { useEffect, useRef, useState } from "react";
import { formatDate, useI18n } from "@willowsum/i18n";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { POLL_MS } from "../../transactions/bulk.ts";
import { UNDO_KEYS, useUndoToastKeys } from "../../toast/useUndoToastKeys.ts";
import type { Run } from "../api.ts";
import { announceAccepted, RULES_CHANGED, useAcceptedNotice, type AcceptedNotice } from "./acceptedNotice.ts";
import { AppToast } from "../../toast/AppToast.tsx";

/**
 * BUD-21@main-flows FR 11, AC13, AC14: the toast after «Прийняти N правил» — how many rules were accepted and how many
 * transactions got a category — with «Відмінити» (the whole acceptance: its rules and the run over past transactions),
 * shown on the page the person returned to. A run over more than 500 transactions shows its progress until it ends.
 */
export function AcceptedToast() {
  const shown = useAcceptedNotice();
  return shown ? <Shown key={shown.serial} notice={shown.notice} /> : null;
}

/** The calendar day of an instant in the user's time zone (the deadline of «Відмінити»). */
const localDay = (iso: string): string => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

function Shown({ notice }: { notice: AcceptedNotice }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [run, setRun] = useState<Run | null>(notice.run as Run | null);
  const [undone, setUndone] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [now] = useState(() => Date.now());
  const active = run !== null && (run.status === "running" || run.status === "undoing");
  const { actionRef, giveFocusBack } = useUndoToastKeys(undone === null && !active);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!run || !active) return;
    const timer = window.setInterval(() => {
      void outcome(api.GET("/v1/category-rule-runs/{runId}", { params: { path: { runId: run.id } } })).then(
        (o) => {
          if (live.current && o.ok) setRun(o.data);
        },
      );
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [api, active, run]);

  const close = () => {
    giveFocusBack();
    announceAccepted(null);
  };
  const undo = () => {
    giveFocusBack();
    void outcome(
      api.POST("/v1/category-rule-acceptances/{acceptanceId}/undo", {
        params: { path: { acceptanceId: notice.acceptanceId } },
        body: {},
      }),
    ).then((o) => {
      if (!live.current) return;
      if (o.ok) {
        setUndone(o.data.rulesRemoved);
        window.dispatchEvent(new Event(RULES_CHANGED));
      } else {
        setFailed(true);
      }
    });
  };

  const categorized = run && !active ? run.changed : notice.summary.categorized;
  const canUndo = undone === null && !active && now < Date.parse(notice.undoUntil);
  const text =
    undone !== null
      ? t("suggestions.toast.undone", { rules: String(undone) })
      : failed
        ? t("suggestions.toast.undoFailed")
        : run && active
          ? t("suggestions.accept.progress", { done: String(run.processed), total: String(run.count) })
          : [
              t("suggestions.toast.done", {
                rules: String(notice.summary.rules),
                categorized: String(categorized),
              }),
              // BUD-21@PoC AC25: after a run over past transactions — how many a manual edit kept out, the transfers
              // left alone, and until when the acceptance can be undone.
              ...(run
                ? [
                    t("suggestions.toast.skipped", { skipped: String(run.skipped.manual) }),
                    ...(notice.transfers > 0
                      ? [t("suggestions.accept.doneTransfers", { transfers: String(notice.transfers) })]
                      : []),
                    ...(canUndo
                      ? [
                          t("suggestions.accept.undoUntil", {
                            date: formatDate(locale, localDay(notice.undoUntil)),
                          }),
                        ]
                      : []),
                  ]
                : []),
            ].join(" ");
  return (
    <AppToast
      text={text}
      tone={failed ? "error" : "success"}
      closeLabel={t("shell.close")}
      onDismiss={close}
      actionRef={actionRef}
      actionKeys={canUndo ? UNDO_KEYS : undefined}
      action={canUndo ? { label: t("review.undo"), onAction: undo } : undefined}
    />
  );
}
