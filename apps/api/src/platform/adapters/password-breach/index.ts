import { selectImplementation, type ProviderImplementations, type ProviderMode } from "../port.ts";
import { httpBreachedPasswords, type HttpBreachedPasswordsOptions } from "./http.ts";
import type { BreachedPasswords } from "./port.ts";
import { syntheticBreachedPasswords } from "./synthetic.ts";

export { PASSWORD_BREACH_PORT } from "./port.ts";
export type { BreachedPasswords, BreachVerdict } from "./port.ts";
export { BREACH_CALL_POLICY, DEFAULT_BREACH_BASE_URL, httpBreachedPasswords } from "./http.ts";
export type { HttpBreachedPasswordsOptions } from "./http.ts";
export { SYNTHETIC_BREACHED, syntheticBreachedPasswords } from "./synthetic.ts";

/** Both implementations of the port (ARC-05 FR 2). */
export const PASSWORD_BREACH_IMPLEMENTATIONS: ProviderImplementations<
  BreachedPasswords,
  HttpBreachedPasswordsOptions
> = Object.freeze({ test: syntheticBreachedPasswords, live: httpBreachedPasswords });

/** The implementation the configuration selects (`WS_PROVIDER_MODE`; `test` unless set to `live`). */
export function breachedPasswords(
  mode: ProviderMode,
  liveOptions: () => HttpBreachedPasswordsOptions = () => ({}),
): BreachedPasswords {
  return selectImplementation(mode, PASSWORD_BREACH_IMPLEMENTATIONS, liveOptions);
}
