import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { outcome, useAuthApi } from "../auth/api.ts";
import { isSignedOut, ProfileContext, type Profile, type ProfileLoad } from "./api.ts";

/**
 * The one copy of the profile of the app's pages, held in memory only. It outlives a page, so moving between pages
 * reads nothing: `GET /v1/profile` counts in the per-address budget it shares with sign-in (NFR-14 FR 5). It is read
 * when the provider mounts and again whenever the tab gets the focus back (FR 2); «Налаштування» and «Профіль» ask
 * for a fresh read as they open. A failed re-read keeps the profile already shown, except a 401. The provider is
 * gone on the sign-in screen, so nothing of an ended session, a late answer included, reaches the next one
 * (ACC-04@PoC AC3).
 */
export function ProfileProvider({ children }: { children: ReactNode }) {
  const api = useAuthApi();
  const [load, setLoad] = useState<ProfileLoad>({ state: "loading" });
  /** The read on its way, if any: reads at the same time are one. */
  const pending = useRef<object | null>(null);
  /** False once the provider is gone: a late answer then sets no state. */
  const mounted = useRef(false);

  const refresh = useCallback(() => {
    if (pending.current) return;
    const mine = {};
    pending.current = mine;
    void outcome(api.GET("/v1/profile")).then((o) => {
      // A name saved meanwhile is newer than this answer.
      if (!mounted.current || pending.current !== mine) return;
      pending.current = null;
      if (o.ok) setLoad({ state: "ready", profile: o.data });
      else
        setLoad((was) => (was.state === "ready" && !isSignedOut(o) ? was : { state: "error", failure: o }));
    });
  }, [api]);

  const reload = useCallback(() => {
    setLoad((was) => (was.state === "ready" ? was : { state: "loading" }));
    refresh();
  }, [refresh]);

  // A saved profile reaches every screen that shows it at once: the header's name too (UX-09@ds FR 17).
  const replace = useCallback((p: Profile) => {
    pending.current = null;
    setLoad({ state: "ready", profile: p });
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    const again = () => {
      if (document.visibilityState !== "hidden") refresh();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      // `pending` stays: a StrictMode remount shares the read on its way.
      mounted.current = false;
    };
  }, [refresh]);

  return <ProfileContext value={{ load, refresh, reload, replace }}>{children}</ProfileContext>;
}
