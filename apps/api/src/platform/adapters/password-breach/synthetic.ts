import type { BreachedPasswords } from "./port.ts";

/**
 * The password the synthetic check reports as breached (ARC-05 FR 2): local development and CI never call the
 * provider. Made-up text, at least 12 characters so that the length rule does not answer first.
 */
export const SYNTHETIC_BREACHED = ["synthetic", "breached", "phrase"].join(" ");

export function syntheticBreachedPasswords(): BreachedPasswords {
  return {
    async check(password) {
      return password === SYNTHETIC_BREACHED ? "breached" : "clean";
    },
  };
}
