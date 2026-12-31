import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useI18n, useT } from "@willowsum/i18n";
import { Button, Icon, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { failureOf, type Failure } from "../auth/failure.ts";
import { START_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { forgetSpace } from "../space/api.ts";
import { isSignedOut } from "./api.ts";
import { StepUpDialog } from "./StepUpDialog.tsx";

/** The word the server checks (`CLEAR_DATA_WORD`); the English interface types «DELETE» but sends this one. */
const SERVER_WORD = "ВИДАЛИТИ";
/** The page's two lists: the dialog repeats them (guide 7.4). `DELETED` is checked against the erasure run by a test. */
export const DELETED = [
  "accounts",
  "transactions",
  "imports",
  "files",
  "categories",
  "rules",
  "budget",
  "goals",
  "recurring",
  "debts",
] as const;
const KEPT = ["account", "signIn", "profile"] as const;
/** How often the state of a running clearing is asked again (ACC-07@accounts FR 7). */
export const CLEAR_POLL_MS = 3000;

type Status =
  { readonly state: "idle" | "completed" } | { readonly state: "running" } | { readonly state: "failed" };
type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "hidden" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly status: Status };

/**
 * ACC-07@accounts FR 7: the state of «clear all data» from `GET /v1/space/clear-data`. It is asked at load (so a reload
 * during a clearing shows «триває») and again every `CLEAR_POLL_MS` while it runs; the timer is cleared when the screen
 * goes. A failed poll keeps the last state and asks again. `completed` seen after `running` (or after the start here)
 * means «done»: `onDone` opens the empty space. A `completed` found at load is an old clearing: the block is normal.
 */
export function useClearData(onDone: () => void) {
  const api = useAuthApi();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const watching = useRef(false);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const o = await outcome(api.GET("/v1/space/clear-data"));
      if (!live) return;
      if (!o.ok) {
        // The function is off (404/503): no block. Any other failure at load: an error with «Спробувати ще раз»;
        // while watching a run the last state stays and the next poll tries again.
        setLoad((was) =>
          was.kind === "ready"
            ? was
            : o.kind === "problem" &&
                (o.problem.code === "NOT_FOUND" || o.problem.code === "MODULE_UNAVAILABLE")
              ? { kind: "hidden" }
              : { kind: "error" },
        );
        if (watching.current) timer = setTimeout(() => void ask(), CLEAR_POLL_MS);
        return;
      }
      // The server keeps `state` idle/running/completed; a dead run is `failed: true` beside it (ARC-07 п. 3).
      const state = o.data.state === "running" && o.data.failed ? "failed" : o.data.state;
      if (state === "completed" && watching.current) {
        watching.current = false;
        done.current();
        return;
      }
      if (state === "running") {
        watching.current = true;
        timer = setTimeout(() => void ask(), CLEAR_POLL_MS);
      } else watching.current = false;
      setLoad({ kind: "ready", status: { state: state === "completed" ? "idle" : state } });
    };
    void ask();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, round]);

  /** The server took the request (or the retry): show «триває» and poll. */
  const started = useCallback(() => {
    watching.current = true;
    setLoad({ kind: "ready", status: { state: "running" } });
    setRound((n) => n + 1);
  }, []);
  const reload = useCallback(() => {
    setLoad({ kind: "loading" });
    setRound((n) => n + 1);
  }, []);
  return { load, started, reload };
}

/**
 * The spaces cannot be changed while the clearing is not finished — running or failed (the server keeps the space
 * write-locked until the run is done): the settings screen disables its links (AC7, AC10, UI part).
 */
export const isClearing = (load: Load): boolean =>
  load.kind === "ready" && (load.status.state === "running" || load.status.state === "failed");

/** S-303: the «Очистити всі дані» block of «Налаштування → Дані» (ACC-07@accounts FR 1, 7). */
export function ClearDataBlock({ load, started, reload }: ReturnType<typeof useClearData>) {
  const t = useT();
  const api = useAuthApi();
  const [open, setOpen] = useState(false);
  const [retryError, setRetryError] = useState<Failure | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [staleRetry, setStaleRetry] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  if (load.kind === "hidden") return null;

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    setRetryError(null);
    setStaleRetry(false);
    const o = await outcome(api.POST("/v1/space/clear-data/retry"));
    setRetrying(false);
    if (o.ok) {
      started();
      return;
    }
    // 409: nothing failed any more (it finished or runs again): say so, and ask the state again.
    if (o.kind === "problem" && o.problem.code === "CLEAR_NOTHING_TO_RETRY") {
      setStaleRetry(true);
      reload();
      return;
    }
    setRetryError(failureOf(o));
  }

  return (
    <div className="clear-data" aria-labelledby="clear-data-title" role="group">
      <h3 id="clear-data-title" className="clear-data-title">
        {t("clearData.title")}
      </h3>
      {staleRetry ? (
        <p className="clear-data-state" role="status">
          <Icon name="info" size={16} />
          <span>{t("clearData.failed.nothingToRetry")}</span>
        </p>
      ) : null}
      {load.kind === "loading" ? (
        <Skeleton variant="row" lines={3} />
      ) : load.kind === "error" ? (
        <div className="settings-error" role="alert">
          <p className="settings-error-title">
            <Icon name="close" size={16} />
            <span>{t("clearData.load.error")}</span>
          </p>
          <p>
            <Button label={t("settings.error.retry")} onClick={reload} />
          </p>
        </div>
      ) : load.status.state === "running" ? (
        <div role="status" aria-busy="true" className="clear-data-state">
          <p className="clear-data-state-title">
            <Icon name="info" size={16} />
            <span>{t("clearData.running.title")}</span>
          </p>
          <p className="ws-muted ws-measure">{t("clearData.running.text")}</p>
        </div>
      ) : load.status.state === "failed" ? (
        <div className="settings-error" role="alert">
          <p className="settings-error-title">
            <Icon name="close" size={16} />
            <span>{t("clearData.failed.title")}</span>
          </p>
          <p className="ws-muted ws-measure">{t("clearData.failed.text")}</p>
          {retryError ? (
            <p className="step-up-alert" role="alert">
              <Icon name="warning" size={16} />
              <span>
                {t("clearData.failed.retryError")}
                {retryError.code ? ` · ${t("auth.error.code", { code: retryError.code })}` : null}
              </span>
            </p>
          ) : null}
          <p>
            <Button
              label={t("clearData.failed.retry")}
              variant="primary"
              onClick={() => void retry()}
              disabled={retrying}
            />
          </p>
        </div>
      ) : (
        <>
          <p className="ws-measure">{t("clearData.intro")}</p>
          <div className="clear-data-lists">
            <div>
              <h4>{t("clearData.deletes")}</h4>
              <ul>
                {DELETED.map((k) => (
                  <li key={k}>{t(`clearData.del.${k}`)}</li>
                ))}
              </ul>
            </div>
            <div>
              <h4>{t("clearData.keeps")}</h4>
              <ul>
                {KEPT.map((k) => (
                  <li key={k}>{t(`clearData.keep.${k}`)}</li>
                ))}
              </ul>
            </div>
          </div>
          <p className="clear-data-warning">
            <Icon name="warning" size={16} />
            <span>{t("clearData.warning")}</span>
          </p>
          <p>
            <Button label={t("clearData.open")} onClick={() => setOpen(true)} ref={openerRef} />
          </p>
        </>
      )}
      {open && load.kind === "ready" && load.status.state === "idle" ? (
        <ConfirmDialog
          onClose={() => setOpen(false)}
          onStarted={() => {
            setOpen(false);
            started();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * S-304: the confirmation dialog (ACC-07@accounts FR 5). «Видалити назавжди» is enabled only for the exact word of the
 * interface language (case and spaces count). It then asks for the password (S-032, action `clear-data`) and sends the
 * one-time confirmation with the request, nothing else keeps it. The server checks the word and the confirmation
 * itself: its refusals are shown here (`STEP_UP_REQUIRED` → the password is asked again and the dialog comes back).
 */
function ConfirmDialog({ onClose, onStarted }: { onClose: () => void; onStarted: () => void }) {
  const t = useT();
  const api = useAuthApi();
  const titleId = useId();
  const bodyId = useId();
  const hintId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const [stepUp, setStepUp] = useState<{ readonly again: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { locale } = useI18n();
  const word = t("clearData.word");
  const exact = typed === word;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      if (dialog.open) dialog.close();
      opener?.focus();
    };
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !exact) return;
    setError(null);
    setStepUp({ again: false });
  }

  async function clear(stepUpToken: string) {
    setStepUp(null);
    setBusy(true);
    const o: Outcome<unknown> = await outcome(
      api.POST("/v1/space/clear-data", { body: { confirmation: SERVER_WORD, stepUpToken } }),
    );
    setBusy(false);
    if (o.ok) {
      onStarted();
      return;
    }
    if (o.kind === "problem") {
      const code = o.problem.code;
      if (code === "STEP_UP_REQUIRED") return setStepUp({ again: true });
      if (code === "SPACE_SHARED") return setError(t("clearData.error.shared"));
      if (code === "FORBIDDEN") return setError(t("clearData.error.forbidden"));
      if (code === "VALIDATION_FAILED") return setError(t("clearData.dialog.hint", { word }));
      if (isSignedOut(o)) return setError(t("clearData.error.signedOut"));
    }
    const f = failureOf(o);
    setError(`${t(f.key)}${f.code ? ` · ${t("auth.error.code", { code: f.code })}` : ""}`);
  }

  return (
    <dialog
      ref={ref}
      className="step-up clear-data-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit} noValidate>
        <div className="step-up-body">
          <h2 id={titleId} className="step-up-title">
            {t("clearData.dialog.title")}
          </h2>
          {/* Guide 7.4: the dialog names what goes and what stays, from the page's own lists. */}
          <div id={bodyId}>
            <p className="step-up-text">
              {t("clearData.dialog.goes", {
                items: DELETED.map((k) => t(`clearData.del.${k}`).toLocaleLowerCase(locale)).join(", "),
              })}
            </p>
            <p className="step-up-text">
              {t("clearData.dialog.stays", {
                items: KEPT.map((k) => t(`clearData.keep.${k}`).toLocaleLowerCase(locale)).join(", "),
              })}
            </p>
            <p className="ws-muted step-up-text">{t("clearData.dialog.text", { word })}</p>
          </div>
          <label className="clear-data-field">
            <span>{t("clearData.dialog.label")}</span>
            <input
              className="ws-input"
              type="text"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby={hintId}
            />
          </label>
          <p id={hintId} className="ws-muted">
            {exact ? null : t("clearData.dialog.hint", { word })}
          </p>
          {error ? (
            <p className="step-up-alert" role="alert">
              <Icon name="warning" size={16} />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
        <div className="step-up-actions ws-dialog-actions">
          <Button label={t("clearData.dialog.cancel")} onClick={onClose} disabled={busy} />
          <Button
            label={busy ? t("clearData.dialog.busy") : t("clearData.dialog.confirm")}
            variant="danger"
            type="submit"
            disabled={!exact || busy}
          />
        </div>
      </form>
      {stepUp ? (
        <StepUpDialog
          action="clear-data"
          again={stepUp.again}
          onConfirmed={(token) => void clear(token)}
          onClose={() => setStepUp(null)}
        />
      ) : null}
    </dialog>
  );
}

/** «Done»: the empty space is opened — the space is asked again and the start page shows it. */
export function useOpenEmptySpace(): () => void {
  const api = useAuthApi();
  return useCallback(() => {
    forgetSpace(api);
    window.location.hash = hrefFor(START_PATH);
  }, [api]);
}
