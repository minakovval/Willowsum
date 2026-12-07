/** Set by Vite's `define` from build-info.ts (vite.config.ts, vitest.config.ts). */
declare const __WS_BUILD__: { readonly version: string; readonly commit: string };

/** Version and commit of this build (owner decision 2026-12-03), for the footer. */
export const BUILD_INFO: { readonly version: string; readonly commit: string } = __WS_BUILD__;

/** The commit as the footer shows it: a full hash shortened to 7 characters, «dev» as is. */
export function shortCommit(commit: string): string {
  return /^[0-9a-f]{8,40}$/.test(commit) ? commit.slice(0, 7) : commit;
}
