import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Button, ErrorState } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { TRANSACTIONS } from "../routing/routes.ts";
import { pageBeforeWizard } from "../routing/session.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { loadBatch, loadParse, startParse, type FileParse } from "./api.ts";
import { CancelDraft } from "./CancelDraft.tsx";
import { dropPicks } from "./reimport/sheetDecisions.ts";
import { POLLING } from "./useImportStep.ts";
import { bounded } from "./useReviewStep.ts";
import "./import.css";

interface Named {
  readonly id: string;
  readonly name: string;
}

/** What the parse request of one file repeats, as the re-reading of «Файли» does: its account and «читати як виписку». */
function requestOf(f: FileParse): { fileId: string; accountId?: string; asStatement?: boolean } {
  const choice = f.card?.categoryQuestion?.choice;
  return {
    fileId: f.fileId,
    ...(f.accountId ? { accountId: f.accountId } : {}),
    ...(choice ? { asStatement: choice === "bank" } : {}),
  };
}

/**
 * ENG-08@engine FR 16, AC 22: stands instead of the content of a step while files of the draft have to be read again. One
 * press reads all of them with the engine the space is on now; then the step loads afresh (`onRead`). The other way out is
 * cancelling the import.
 */
export function ReadAgainPanel({ batchId, onRead }: { batchId: string; onRead: () => void }) {
  const t = useT();
  const api = useAuthApi();
  const [files, setFiles] = useState<readonly Named[] | null>(null);
  /** Every file of the draft: cancelling deletes all of them. */
  const [all, setAll] = useState<readonly string[] | null>(null);
  const [state, setState] = useState<"idle" | "reading" | "failed" | "unloaded">("idle");
  const [round, setRound] = useState(0);
  const sending = useRef(false);
  const alive = useRef(true);
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Only a focus that went with the replaced content or a replaced button is placed.
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) title.current?.focus();
  }, [state]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [b, p] = await Promise.all([loadBatch(api, batchId), loadParse(api, batchId)]);
      if (!live) return;
      if (!b.ok || !p.ok) return setState("unloaded");
      const stale = new Set(p.data.files.filter((f) => f.readAgain).map((f) => f.fileId));
      dropPicks(batchId, stale);
      setAll(b.data.fileList.map((f) => f.fileName));
      setFiles(b.data.fileList.filter((f) => stale.has(f.id)).map((f) => ({ id: f.id, name: f.fileName })));
      setState("idle");
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, round]);

  const read = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    setState("reading");
    const done = await (async () => {
      const now = await bounded(loadParse(api, batchId));
      if (!now.ok) return false;
      const stale = now.data.files.filter((f) => f.readAgain);
      // Nothing left to read again (read elsewhere, or the engine is back): the step says how things stand.
      if (stale.length === 0) return true;
      const sent = await bounded(startParse(api, batchId, stale.map(requestOf)));
      if (!sent.ok) return false;
      const wanted = new Set(stale.map((f) => f.fileId));
      for (;;) {
        const p = await bounded(loadParse(api, batchId));
        if (!alive.current) return false;
        if (!p.ok) return false;
        const asked = p.data.files.filter((f) => wanted.has(f.fileId));
        // Still to be read again after the reading: said as a failure, never an endless progress.
        if (!asked.some((f) => f.state === "pending")) return !asked.some((f) => f.readAgain);
        await new Promise((r) => setTimeout(r, POLLING.ms));
      }
    })();
    sending.current = false;
    if (!alive.current) return;
    // The step may keep the panel (its own loading failed): it does not stay «reading».
    setState(done ? "idle" : "failed");
    if (done) onRead();
  }, [api, batchId, onRead]);

  const names = (files ?? []).map((f) => f.name);
  return (
    <section className="ws-card imp-q" aria-labelledby={titleId}>
      {/* The title takes the focus and the reason is read with it. */}
      <h2 id={titleId} ref={title} tabIndex={-1} aria-describedby={textId} className="imp-q-title">
        {t(names.length > 1 ? "importAgain.titleMany" : "importAgain.title")}
      </h2>
      <p id={textId} className="imp-note">
        {t(names.length > 1 ? "importAgain.textMany" : "importAgain.text")}
      </p>
      <ul>
        {(files ?? []).map((f) => (
          <li key={f.id}>
            <bdi className="imp-name">{f.name}</bdi>{" "}
            {state === "reading" ? (
              <span className="imp-busy">
                <span
                  className="imp-bar"
                  role="progressbar"
                  aria-label={t("import.progress.parsing", { name: f.name })}
                >
                  <span className="imp-bar-fill" />
                </span>
                <span role="status">
                  <span aria-hidden="true">{t("import.state.parsing")}</span>
                  <span className="ws-visually-hidden">{t("import.progress.parsing", { name: f.name })}</span>
                </span>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {state === "unloaded" ? (
        <ErrorState
          role="alert"
          placement="block"
          text={t("import.error.refresh")}
          onRetry={() => setRound((n) => n + 1)}
        />
      ) : null}
      {state === "failed" ? (
        <ErrorState
          role="alert"
          placement="block"
          text={t("import.error.refresh")}
          onRetry={() => void read()}
        />
      ) : null}
      {/* After a failure «Спробувати ще раз» is the same press: one button, not two. */}
      {state === "failed" || state === "unloaded" ? null : (
        <div className="imp-actions">
          <Button
            label={t("importAgain.action")}
            variant="primary"
            loading={state === "reading"}
            disabled={files === null}
            onClick={() => void read()}
          />
        </div>
      )}
      {all ? (
        <CancelDraft
          batchId={batchId}
          files={all.join(", ")}
          onGone={() => window.location.assign(hrefFor(pageBeforeWizard() ?? TRANSACTIONS.path))}
        />
      ) : null}
    </section>
  );
}
