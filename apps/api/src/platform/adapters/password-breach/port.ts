import { defineProviderPort } from "../port.ts";

/**
 * Port of the breached-password check (ARC-05, ADR-0005; NFR-01 FR 6, ACC-01 FR 20: «k-anonymity»). The only
 * outgoing field is the first five hexadecimal characters of the password's SHA-1: the provider answers with
 * every hash tail it knows under that prefix and the comparison happens on this server.
 */
export const PASSWORD_BREACH_PORT = defineProviderPort("breached-passwords", {
  range: { idempotent: true, fields: ["prefix"], path: "range/{prefix}" },
});

/** `unavailable`: the provider did not give a usable answer (outage, time limit, refusal, unreadable body). */
export type BreachVerdict = "breached" | "clean" | "unavailable";

export interface BreachedPasswords {
  /** `password` is already in the form it is hashed in (NFKC). Never throws for a provider failure. */
  check(password: string): Promise<BreachVerdict>;
}
