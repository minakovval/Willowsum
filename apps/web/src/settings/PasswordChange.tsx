import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "@willowsum/i18n";
import { Button, Icon, IconButton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { failureOf, type Failure } from "../auth/failure.ts";
import { PasswordField, useFieldError } from "../auth/fields.tsx";
import { newPasswordError, PASSWORD_MIN_LENGTH, type FieldError } from "../auth/rules.ts";
import { isSignedOut } from "./api.ts";
import { ValueRow } from "./ValueRow.tsx";

/** The lockout lasts 15 min (ACC-01, NFR-01 FR 12) when the server does not say how long is left. */
const LOCK_FALLBACK_S = 15 * 60;

/**
 * «Змінити пароль» on «Профіль» (ACC-05@PoC FR 5, AC5, business rules; NFR-01@PoC FR 12; CMP-21@PoC): one modal
 * dialog with the current password (first field) and the new one, no repeat and no second window. The new password
 * is checked here first (at least 12 characters, the explanation under the field; the server checks again). Both go in
 * the one `POST /v1/profile/password`; no step-up confirmation is involved and none replaces the current password.
 * - A wrong current password (403 `STEP_UP_PASSWORD_INVALID`): the general «Пароль неправильний» under that field, no
 *   hint and no count; the field is cleared, the new password stays.
 * - The lockout (429 `SIGN_IN_LOCKED`): «Вхід тимчасово заблоковано. Спробуйте через N хв»; only «Закрити» stays (the
 *   server may have ended the session).
 * - Both passwords live in memory only and are cleared when the dialog closes. After the change the other sessions end
 *   on the server and a security letter is sent; this session goes on.
 */
export function PasswordChange() {
  const t = useT();
  const api = useAuthApi();
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [hideSignal, setHideSignal] = useState(0);
  const [touched, setTouched] = useState(false);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<FieldError>(null);
  const [lockedMinutes, setLockedMinutes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [changed, setChanged] = useState(false);
  // After «Скасувати» or a change the dialog goes and the focus returns to «Змінити пароль». A layout effect, so
  // the focus is on the button in the same commit that removes the dialog.
  const [refocus, setRefocus] = useState(0);
  useLayoutEffect(() => {
    if (refocus > 0) openerRef.current?.focus();
  }, [refocus]);
  useEffect(() => {
    const d = dialogRef.current;
    if (!open || !d) return;
    if (!d.open) d.showModal();
    d.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      if (d.open) d.close();
    };
  }, [open]);
  const error = serverError ?? newPasswordError(password);
  const errorText = useFieldError(touched ? error : null);
  const focusCurrent = () => dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();

  const close = () => {
    setOpen(false);
    setCurrent("");
    setPassword("");
    setTouched(false);
    setCurrentError(null);
    setServerError(null);
    setLockedMinutes(null);
    setFailure(null);
    setHideSignal((n) => n + 1);
    setRefocus((n) => n + 1);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || lockedMinutes !== null) return;
    setTouched(true);
    setFailure(null);
    if (current === "") {
      setCurrentError(t("auth.error.passwordRequired"));
      focusCurrent();
      return;
    }
    setCurrentError(null);
    if (error) return;
    setBusy(true);
    const o = await outcome(
      api.POST("/v1/profile/password", { body: { password, currentPassword: current } }),
    );
    setBusy(false);
    setCurrent("");
    setHideSignal((n) => n + 1);
    if (o.ok) {
      close();
      setChanged(true);
      return;
    }
    if (o.kind === "problem" && o.problem.code === "STEP_UP_PASSWORD_INVALID") {
      setCurrentError(t("stepUp.invalid"));
      focusCurrent();
      return;
    }
    if (o.kind === "problem" && o.problem.code === "SIGN_IN_LOCKED") {
      setLockedMinutes(Math.max(1, Math.ceil((o.retryAfterS ?? LOCK_FALLBACK_S) / 60)));
      setPassword("");
      return;
    }
    if (o.kind === "problem" && o.problem.code === "VALIDATION_FAILED") {
      setServerError({ key: "auth.error.passwordShort", params: { min: PASSWORD_MIN_LENGTH } });
      return;
    }
    const f = failureOf(o);
    setFailure(isSignedOut(o) ? { key: "settings.error.signedOut", code: f.code } : f);
  }

  return (
    <section className="ws-card settings-section" aria-label={t("settings.row.password")}>
      <dl className="value-rows">
        <ValueRow
          label={t("settings.row.password")}
          action={
            <IconButton
              ref={openerRef}
              icon="edit"
              label={t("profile.password.change")}
              onClick={() => {
                setChanged(false);
                setOpen(true);
              }}
            />
          }
        >
          <span aria-hidden="true">{t("profile.password.masked")}</span>
        </ValueRow>
      </dl>
      <p className="profile-status" role="status">
        {changed ? (
          <>
            <Icon name="check" size={16} />
            {t("profile.password.saved")}
          </>
        ) : null}
      </p>
      {open ? (
        <dialog
          ref={dialogRef}
          className="step-up"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) close();
          }}
        >
          <form className="profile-password" onSubmit={(e) => void submit(e)} noValidate>
            <IconButton icon="close" label={t("stepUp.close")} onClick={close} className="step-up-close" />
            <div className="step-up-body">
              <h2 id={titleId} className="step-up-title">
                {t("profile.password.change")}
              </h2>
              {lockedMinutes !== null ? (
                <p className="step-up-alert" role="alert">
                  <Icon name="warning" size={16} />
                  <span>{t("stepUp.locked", { minutes: lockedMinutes })}</span>
                </p>
              ) : (
                <>
                  <PasswordField
                    label={t("stepUp.password")}
                    value={current}
                    onChange={(v) => {
                      setCurrent(v);
                      setCurrentError(null);
                    }}
                    error={currentError}
                    required
                    autoComplete="current-password"
                    name="current-password"
                    hideSignal={hideSignal}
                  />
                  <PasswordField
                    label={t("profile.password.new")}
                    value={password}
                    onChange={(v) => {
                      setPassword(v);
                      setServerError(null);
                    }}
                    onBlur={() => setTouched(true)}
                    error={errorText}
                    hint={t("profile.password.hint", { min: PASSWORD_MIN_LENGTH })}
                    required
                    autoComplete="new-password"
                    name="new-password"
                    hideSignal={hideSignal}
                  />
                </>
              )}
              {/* Under the fields, as on the canvas «Погоджено» (Е-5 №3). */}
              <p id={bodyId} className="ws-muted step-up-text">
                {t("profile.password.intro")}
              </p>
              {failure ? (
                <p className="step-up-alert" role="alert">
                  <Icon name="warning" size={16} />
                  <span>
                    {t(failure.key)}
                    {failure.code ? ` · ${t("auth.error.code", { code: failure.code })}` : null}
                  </span>
                </p>
              ) : null}
            </div>
            <div className="step-up-actions">
              {lockedMinutes !== null ? (
                <Button label={t("stepUp.close")} onClick={close} />
              ) : (
                <>
                  <Button label={t("profile.password.cancel")} onClick={close} disabled={busy} />
                  <Button
                    label={busy ? t("auth.busy") : t("profile.password.submit")}
                    variant="primary"
                    type="submit"
                    disabled={busy}
                  />
                </>
              )}
            </div>
          </form>
        </dialog>
      ) : null}
    </section>
  );
}
