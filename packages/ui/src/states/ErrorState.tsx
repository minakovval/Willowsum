import { useT } from "@willowsum/i18n";
import { Button } from "../button/Button.tsx";
import type { StatePlacement } from "./EmptyState.tsx";
import { StateActionButton, type StateAction } from "./StateAction.tsx";

export interface ErrorStateProps {
  placement?: StatePlacement;
  /** What failed, in plain words, without the word «Помилка» and without technical details. */
  text: string;
  /** The request id for support; the component writes «Код: …» on its own line. */
  code?: string | undefined;
  /** Without it there is no retry button: the request itself has to change («додайте фільтр»). */
  onRetry?: (() => void) | undefined;
  /** Takes the place of «Спробувати ще раз» when a retry cannot help («Увійти» for an ended session). */
  action?: StateAction | undefined;
  /** The retry is running: the button shows its loading state. */
  retrying?: boolean;
  /**
   * How many retries have failed in a row (CMP-24@accounts): from {@link SUPPORT_AFTER} on, «Довідка і підтримка» is the
   * main action and «Спробувати ще раз» stays beside it. The place of use counts the retries and resets on success.
   */
  failedRetries?: number | undefined;
  /**
   * «Довідка і підтримка» (CMP-24@accounts): opens the help section with the contact form; it gets the request `code` to
   * put into the form. Without it the button is not shown (the PoC has no contact with support).
   */
  onSupport?: ((code: string | undefined) => void) | undefined;
  /** `alert` for an error after a user action; `status` for the first load of a page, so it does not interrupt. */
  role?: "alert" | "status";
}

/** CMP-24@accounts: after this many failed retries the support button becomes the main action. */
export const SUPPORT_AFTER = 3;

/**
 * DAT-05@PoC FR 4 «Помилка»: «✕ Помилка», what failed, «Спробувати ще раз» and «Код: …» (canvas «PoC · Стани»). The
 * error of one widget stays inside its place and never breaks the others. The marker is not the only sign: the word
 * «Помилка» is read, the «✕» is decoration.
 */
export function ErrorState({
  placement = "block",
  text,
  code,
  onRetry,
  action,
  retrying = false,
  failedRetries = 0,
  onSupport,
  role = "alert",
}: ErrorStateProps) {
  const t = useT();
  // The text is «✕ Помилка»: the first word is the marker (decoration), the rest is read.
  const [marker = "", ...rest] = t("state.error.title").split(" ");
  const word = rest.join(" ");
  const support = onSupport ? (
    <Button
      key="support"
      variant={failedRetries >= SUPPORT_AFTER ? "primary" : "secondary"}
      label={t("state.error.support")}
      onClick={() => onSupport(code)}
    />
  ) : null;
  const supportFirst = failedRetries >= SUPPORT_AFTER;
  return (
    <section className="ws-state" data-state="error" data-placement={placement} role={role}>
      <p className="ws-state-title">
        <span aria-hidden="true">{marker} </span>
        {word}
      </p>
      <p className="ws-state-text">{text}</p>
      {action || onRetry || support ? (
        <div className="ws-state-actions">
          {supportFirst ? support : null}
          {action ? (
            <StateActionButton action={action} variant="secondary" />
          ) : onRetry ? (
            <Button label={t("state.error.retry")} onClick={onRetry} loading={retrying} />
          ) : null}
          {supportFirst ? null : support}
        </div>
      ) : null}
      {code ? <p className="ws-state-code">{t("state.error.code", { code })}</p> : null}
    </section>
  );
}
