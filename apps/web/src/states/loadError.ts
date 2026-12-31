import type { MessageKey } from "@willowsum/i18n";
import type { Outcome } from "../auth/api.ts";
import { failureOf } from "../auth/failure.ts";

/** CMP-24, ux-guide 12.4: what did not load or «no connection», never the sign-in's words; with the request id. */
export function loadError(
  t: (key: MessageKey) => string,
  failure: Exclude<Outcome<unknown>, { ok: true }>,
  what: MessageKey,
): { readonly text: string; readonly code: string | undefined } {
  if (failure.kind === "network") return { text: t("state.error.offline"), code: undefined };
  return { text: t(what), code: failureOf(failure).code };
}
