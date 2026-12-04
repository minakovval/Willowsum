import { selectImplementation, type ProviderImplementations, type ProviderMode } from "../port.ts";
import { httpMailSender, type HttpMailOptions } from "./http.ts";
import type { MailSender } from "./port.ts";
import { syntheticMailSender, type SyntheticMailOptions } from "./synthetic.ts";

export { checkMailMessage, MAIL_PORT } from "./port.ts";
export type { MailMessage, MailSender } from "./port.ts";
export { DEFAULT_MAIL_BASE_URL, httpMailSender } from "./http.ts";
export type { HttpMailOptions } from "./http.ts";
export { SINK_RECIPIENT, SYNTHETIC_OUTBOX_MAX, syntheticMailSender } from "./synthetic.ts";
export type { SyntheticMailOptions, SyntheticMailSender } from "./synthetic.ts";

/** Both implementations of the port (ARC-05 FR 2). */
export const MAIL_IMPLEMENTATIONS: ProviderImplementations<MailSender, HttpMailOptions> = Object.freeze({
  test: syntheticMailSender,
  live: httpMailSender,
});

/**
 * The implementation the configuration selects (`WS_PROVIDER_MODE`; `test` unless set to `live`). The evaluator's
 * mail sink belongs to the synthetic adapter only: with the live provider it is refused, never ignored.
 */
export function mailSender(
  mode: ProviderMode,
  liveOptions: () => HttpMailOptions,
  synthetic: SyntheticMailOptions = {},
): MailSender {
  if (synthetic.sinkFile !== undefined) {
    if (mode === "live")
      throw new Error("The evaluator's mail sink runs only with the synthetic mail adapter");
    return syntheticMailSender(synthetic);
  }
  return selectImplementation(mode, MAIL_IMPLEMENTATIONS, liveOptions);
}
