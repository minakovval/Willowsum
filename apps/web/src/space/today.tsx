import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { ErrorState, Skeleton } from "@willowsum/ui";
import { failureOf } from "../auth/failure.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import type { SectionId } from "../routing/routes.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { useSpaceZone } from "./api.ts";

/**
 * ARC-03@PoC FR 7, П-27: «сьогодні» of a space — the calendar date of the moment `now` in the space's IANA time zone,
 * `YYYY-MM-DD`. The one place in the web that turns a moment into a space's date (the guard
 * `arc03-web-today-guard.test.ts` keeps it so); the API counts the same day with its `today(space)`.
 */
export function spaceToday(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** The space's «сьогодні» for a screen: still loading, the date, or the failure of `GET /v1/space` with its retry. */
export type SpaceDay =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly today: string }
  | Extract<ReturnType<typeof useSpaceZone>, { kind: "error" }>;

/** ARC-03@PoC FR 7: «сьогодні» of the caller's space, read on every render (a page left open past midnight moves on). */
export function useSpaceToday(ask = true): SpaceDay {
  const zone = useSpaceZone(ask);
  return zone.kind === "ready" ? { kind: "ready", today: spaceToday(zone.timeZone) } : zone;
}

interface WithSpaceTodayProps {
  /** A date given by the caller (tests, a parent that knows it): used as is, nothing is asked. */
  readonly today?: string | undefined;
  /** Puts the loading and error states in the screen's own frame (its layout or its dialog). */
  readonly frame?: (body: ReactNode) => ReactNode;
  readonly children: (today: string) => ReactNode;
}

/**
 * Renders `children` with the space's «сьогодні» (ARC-03@PoC FR 7); until the space's zone is known it shows the
 * loading state, and if `GET /v1/space` fails, the error state with «Спробувати ще раз» and the support code.
 */
export function WithSpaceToday({ today, frame, children }: WithSpaceTodayProps) {
  if (today !== undefined) return <>{children(today)}</>;
  return <SpaceTodayGate frame={frame}>{children}</SpaceTodayGate>;
}

function SpaceTodayGate({
  frame = (body) => body,
  children,
}: {
  readonly frame?: ((body: ReactNode) => ReactNode) | undefined;
  readonly children: (today: string) => ReactNode;
}) {
  const { t } = useI18n();
  const day = useSpaceToday();
  if (day.kind === "ready") return <>{children(day.today)}</>;
  if (day.kind === "loading")
    return <>{frame(<Skeleton variant="block" className="space-today-loading" />)}</>;
  const reason = failureOf(day.failure);
  return (
    <>
      {frame(
        <ErrorState
          placement="area"
          role="status"
          text={t(reason.key)}
          code={reason.code}
          onRetry={day.retry}
        />,
      )}
    </>
  );
}

/** The frame of a page while its «сьогодні» is not known: the shell, the page's heading and title, then `body`. */
export function pageFrame(
  sectionId: SectionId,
  pageId: string,
  title: MessageKey,
): (body: ReactNode) => ReactNode {
  return function PageFrameOf(body: ReactNode) {
    return (
      <PageFrame sectionId={sectionId} pageId={pageId} title={title}>
        {body}
      </PageFrame>
    );
  };
}

function PageFrame({
  sectionId,
  pageId,
  title,
  children,
}: {
  sectionId: SectionId;
  pageId: string;
  title: MessageKey;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const text = t(title);
  useDocumentTitle(text);
  return (
    <AppLayout sectionId={sectionId} pageId={pageId}>
      <div className="app-page-head">
        <div>
          <h1>{text}</h1>
        </div>
      </div>
      {children}
    </AppLayout>
  );
}
