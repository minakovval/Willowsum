import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { useSkeletonSlow } from "./useSkeletonSlow.ts";

// The skeletons on the screen now, in the order they appeared (a page's effects run in document order).
const loading: object[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * CMP-22@PoC, ux-guide 12.2: the words of a loading state, said once per page however many skeletons it has. The first
 * skeleton announces «Завантаження» and shows «Ще завантажується…»; when its content arrives the line passes to the
 * next one still loading, without a second announcement. `slow` forces the line on or off (the gallery).
 */
export function useLoadingNotice(slow?: boolean): { status: ReactNode; line: ReactNode } {
  const t = useT();
  const late = useSkeletonSlow();
  const [self] = useState(() => ({}));
  useEffect(() => {
    loading.push(self);
    changed();
    return () => {
      loading.splice(loading.indexOf(self), 1);
      changed();
    };
  }, [self]);
  const first = useSyncExternalStore(
    subscribe,
    () => loading[0] === self,
    () => false,
  );
  // A live region is announced when its text changes, not when it is inserted with its text: render it empty
  // first, fill it in the next frame, and keep it outside the aria-busy container, which lets a reader hold changes.
  const [announce, setAnnounce] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setAnnounce(loading[0] === self));
    return () => cancelAnimationFrame(id);
  }, [self]);
  return {
    status: (
      <span role="status" className="ws-visually-hidden ws-skeleton-status">
        {announce ? t("skeleton.loading") : ""}
      </span>
    ),
    line:
      (slow ?? (late && first)) === true ? (
        <p className="ws-skeleton-slow ws-text-body-sm ws-muted">{t("skeleton.slow")}</p>
      ) : null,
  };
}
