import { createContext, useContext, useEffect } from "react";
import type { operations } from "@willowsum/api-contract";
import type { Outcome } from "../auth/api.ts";

/**
 * ACC-05@PoC: what «Налаштування» (S-186), «Профіль» (S-187) and the header read. The profile is read at every load
 * and again whenever the tab gets the focus back (FR 2, AC1): a change made in another tab or on another device shows
 * up then.
 * Nothing of it is cached or stored in the browser.
 */
type Json<T> = T extends { responses: { 200: { content: { "application/json": infer B } } } } ? B : never;
export type Profile = Json<operations["getProfile"]>;

export type Failed = Exclude<Outcome<unknown>, { ok: true }>;
export type ProfileLoad =
  | { readonly state: "loading" }
  | { readonly state: "error"; readonly failure: Failed }
  | { readonly state: "ready"; readonly profile: Profile };

/** The session is over or missing (401): the screen offers «Увійти» instead of «Спробувати ще раз». */
export const isSignedOut = (o: Failed): boolean => o.kind === "problem" && o.problem.status === 401;

export interface ProfileStore {
  readonly load: ProfileLoad;
  /** Reads the profile again; a read already on its way serves this one too. */
  readonly refresh: () => void;
  /** `refresh` that shows «loading» again when nothing has been shown yet. */
  readonly reload: () => void;
  readonly replace: (p: Profile) => void;
}

export const ProfileContext = createContext<ProfileStore | null>(null);

/** For a page about the profile: the shared copy, read afresh as the page opens. `reload` retries after an error. */
export function useProfile(): Pick<ProfileStore, "load" | "reload" | "replace"> {
  const store = useContext(ProfileContext);
  if (!store) throw new Error("useProfile needs a ProfileProvider");
  const { load, reload, replace } = store;
  useEffect(() => reload(), [reload]);
  return { load, reload, replace };
}

/** The name for the header, from what is already read; null while unknown and outside the provider. */
export function useProfileName(): string | null {
  const load = useContext(ProfileContext)?.load;
  return load?.state === "ready" ? load.profile.name : null;
}

/** «ОК» for «Олена Коваленко»: the first letters of the first two words (FR 1: initials, no photo). */
export const initialsOf = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toLocaleUpperCase() ?? "")
    .join("");
