import { createHash } from "node:crypto";
import { ProviderError } from "../errors.ts";
import { createProviderHttp, type FetchFn } from "../http.ts";
import { createProviderClient, type ProviderClientOptions } from "../provider-client.ts";
import { PASSWORD_BREACH_PORT, type BreachedPasswords } from "./port.ts";

/**
 * Working implementation over HTTP (ADR-0005): the Pwned Passwords range API of Have I Been Pwned, which needs
 * no key: `GET <baseUrl>/range/{5 hex of SHA-1}` → lines `<35 hex>:<count>`. `Add-Padding` asks for a
 * response of no telling size; the padding lines carry the count 0. SHA-1 is the protocol's lookup key here,
 * not how the password is stored (that is Argon2id). The hash and the prefix are never logged.
 */
export interface HttpBreachedPasswordsOptions {
  /** Default `https://api.pwnedpasswords.com`. */
  readonly baseUrl?: string;
  readonly fetch?: FetchFn;
  readonly clock?: ProviderClientOptions["clock"];
  readonly policy?: ProviderClientOptions["policy"];
}

export const DEFAULT_BREACH_BASE_URL = "https://api.pwnedpasswords.com";

/** A person is waiting at a form: two short attempts, not the 10 s default. */
export const BREACH_CALL_POLICY = Object.freeze({
  timeoutMs: 2_000,
  retry: Object.freeze({ maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 100 }),
});

const LINE_RE = /^([0-9A-F]{35}):(\d+)$/i;

/** Is `suffix` listed with a count above 0? Anything but a list of such lines is not an answer (it throws). */
function listed(body: string, suffix: string): boolean {
  const lines = body.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
  if (lines.length === 0) throw new Error("empty range");
  let found = false;
  for (const line of lines) {
    const match = LINE_RE.exec(line);
    if (!match) throw new Error("not a range line");
    if (match[1]!.toUpperCase() === suffix && Number(match[2]) > 0) found = true;
  }
  return found;
}

export function httpBreachedPasswords(options: HttpBreachedPasswordsOptions = {}): BreachedPasswords {
  const client = createProviderClient({
    provider: "breached-passwords:hibp",
    ...(options.clock ? { clock: options.clock } : {}),
    policy: { ...BREACH_CALL_POLICY, ...options.policy },
  });
  const http = createProviderHttp({
    baseUrl: options.baseUrl ?? DEFAULT_BREACH_BASE_URL,
    client,
    headers: { accept: "text/plain", "add-padding": "true" },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    async check(password) {
      const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
      try {
        const found = await http.getText(
          PASSWORD_BREACH_PORT.operations.range,
          { prefix: hash.slice(0, 5) },
          (body) => listed(body, hash.slice(5)),
        );
        return found ? "breached" : "clean";
      } catch (error) {
        // A provider failure is an answer the caller decides on; anything else is a bug and stays one.
        if (error instanceof ProviderError) return "unavailable";
        throw error;
      }
    },
  };
}
