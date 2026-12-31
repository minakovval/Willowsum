import type { MessageKey } from "@willowsum/i18n";
import type { Outcome } from "../auth/api.ts";
import { failureOf } from "../auth/failure.ts";

type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/**
 * What a shared error card says for a failed load (CMP-24, ux-guide 12.4): what did not load, or that there is no
 * connection — never the sign-in's words — and the request id for «Код: …».
 */
export function loadError(
  t: (key: MessageKey) => string,
  failure: Failed,
  what: MessageKey,
): { readonly text: string; readonly code: string | undefined } {
  if (failure.kind === "network") return { text: t("state.error.offline"), code: undefined };
  return { text: t(what), code: failureOf(failure).code };
}
