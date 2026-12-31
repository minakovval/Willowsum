import type { ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { ErrorState } from "@willowsum/ui";
import { loadError } from "../states/loadError.ts";
import { AUTH_PATHS } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { isSignedOut, type Failed } from "./api.ts";

const SIGN_IN_PATH = Object.keys(AUTH_PATHS).find((p) => AUTH_PATHS[p] === "signIn")!;

/**
 * The error state of the profile (П-13, board PocStates): «✕ Не вдалося завантажити профіль», the reason,
 * «Спробувати ще раз» and «Код: …» (ARC-09 FR 3). An ended session (401) offers «Увійти» instead.
 */
export function ProfileLoadError({ failure, onRetry }: { failure: Failed; onRetry: () => void }) {
  const t = useT();
  const signedOut = isSignedOut(failure);
  return (
    <ErrorState
      role="status"
      {...loadError(t, failure, "settings.error.load")}
      {...(signedOut
        ? {
            text: t("settings.error.signedOut"),
            action: { label: t("settings.signIn"), href: hrefFor(SIGN_IN_PATH) },
          }
        : { onRetry })}
    />
  );
}

export { SIGN_IN_PATH };

export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="ws-card settings-section" aria-labelledby={id}>
      <h2 id={id} className="settings-section-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Row({
  label,
  value,
  children,
}: {
  label: string;
  value?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="settings-row">
      <span className="settings-row-label">{label}</span>
      <span className="settings-row-value">{value}</span>
      {children}
    </div>
  );
}
