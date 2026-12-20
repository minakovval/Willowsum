import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import type { AccessJwk, AccessKeySource } from "../adapters/access-keys.ts";

/**
 * Validation of the Cloudflare Access token (`Cf-Access-Jwt-Assertion`; C9b, ACC-01, NFR-01), as Cloudflare's
 * «Validate JWTs» describes it: RS256 only, the key chosen by the token's `kid` from the team's published key set
 * (never trusting a key the token carries), `iss` = the team domain, `aud` contains the application's AUD tag, `exp`
 * in the future, `nbf` not in the future. Uses node:crypto only; no key or token value is ever logged.
 */
export type AccessRefusal =
  | "missing"
  | "malformed"
  | "algorithm"
  | "unknown-key"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "not-yet-valid"
  | "keys-unavailable";

export type AccessResult = { readonly ok: true } | { readonly ok: false; readonly reason: AccessRefusal };

export const ACCESS_TOKEN_MAX_CHARS = 8 * 1024;
/** Allowed clock difference between Cloudflare and this server, seconds. */
export const ACCESS_CLOCK_LEEWAY_S = 30;
const MIN_RSA_BITS = 2048;
const SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

export interface AccessKeyCacheOptions {
  readonly source: AccessKeySource;
  readonly now?: () => number;
  /** A cached set older than this is refreshed on the next request (default 10 minutes). */
  readonly ttlMs?: number;
  /** At most one fetch in this time, however many requests carry an unknown `kid` (default 60 s). */
  readonly minRefetchMs?: number;
}

/** The key set, cached; the last good set is kept when a refresh fails (old keys stay valid 7 days after rotation). */
export function createAccessKeyCache(options: AccessKeyCacheOptions): {
  find(kid: string): Promise<KeyObject | undefined | "unavailable">;
} {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? 600_000;
  const minRefetch = options.minRefetchMs ?? 60_000;
  let keys = new Map<string, KeyObject>();
  let loadedAt = Number.NEGATIVE_INFINITY;
  let attemptedAt = Number.NEGATIVE_INFINITY;
  let loaded = false;
  let inFlight: Promise<void> | undefined;

  const toKey = (jwk: AccessJwk): KeyObject | undefined => {
    try {
      const key = createPublicKey({
        key: {
          kty: jwk.kty,
          ...(jwk.n ? { n: jwk.n } : {}),
          ...(jwk.e ? { e: jwk.e } : {}),
        } satisfies JsonWebKey,
        format: "jwk",
      });
      return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= MIN_RSA_BITS ? key : undefined;
    } catch {
      return undefined;
    }
  };
  const refresh = (): Promise<void> => {
    attemptedAt = now();
    inFlight ??= options
      .source()
      .then((set) => {
        const next = new Map<string, KeyObject>();
        for (const jwk of set) {
          const key = toKey(jwk);
          if (key) next.set(jwk.kid, key);
        }
        keys = next;
        loaded = true;
        loadedAt = now();
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };

  return {
    async find(kid) {
      const stale = now() - loadedAt >= ttl;
      const canTry = now() - attemptedAt >= minRefetch;
      if (inFlight) await inFlight;
      else if ((!keys.has(kid) || stale) && canTry) await refresh();
      const key = keys.get(kid);
      if (key) return key;
      return loaded ? undefined : "unavailable";
    },
  };
}

function decodeJson(segment: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface AccessVerifierOptions {
  /** Hostname of the team, e.g. `team.cloudflareaccess.com`; the token's `iss` must be `https://` + it. */
  readonly teamDomain: string;
  /** The application's Audience (AUD) tag. */
  readonly audience: string;
  readonly keys: AccessKeySource;
  readonly now?: () => number;
}

export function createAccessVerifier(options: AccessVerifierOptions): {
  check(token: string | undefined): Promise<AccessResult>;
} {
  const now = options.now ?? Date.now;
  const cache = createAccessKeyCache({ source: options.keys, now });
  const issuer = `https://${options.teamDomain}`;
  const refuse = (reason: AccessRefusal): AccessResult => ({ ok: false, reason });

  return {
    async check(token) {
      if (token === undefined || token === "") return refuse("missing");
      if (token.length > ACCESS_TOKEN_MAX_CHARS) return refuse("malformed");
      const parts = token.split(".");
      if (parts.length !== 3 || !parts.every((p) => SEGMENT_RE.test(p))) return refuse("malformed");
      const [h, p, s] = parts as [string, string, string];
      const header = decodeJson(h);
      const payload = decodeJson(p);
      if (!header || !payload) return refuse("malformed");
      if (header["alg"] !== "RS256" || "crit" in header) return refuse("algorithm");
      const kid = header["kid"];
      if (typeof kid !== "string" || kid === "") return refuse("unknown-key");
      const key = await cache.find(kid);
      if (key === "unavailable") return refuse("keys-unavailable");
      if (key === undefined) return refuse("unknown-key");
      if (!verify("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url")))
        return refuse("signature");
      if (payload["iss"] !== issuer) return refuse("issuer");
      const aud = payload["aud"];
      const audiences = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
      if (!audiences.includes(options.audience)) return refuse("audience");
      const seconds = now() / 1000;
      const exp = payload["exp"];
      if (typeof exp !== "number" || !Number.isFinite(exp) || exp + ACCESS_CLOCK_LEEWAY_S <= seconds)
        return refuse("expired");
      const nbf = payload["nbf"];
      if (
        nbf !== undefined &&
        (typeof nbf !== "number" || !Number.isFinite(nbf) || nbf - ACCESS_CLOCK_LEEWAY_S > seconds)
      )
        return refuse("not-yet-valid");
      return { ok: true };
    },
  };
}
