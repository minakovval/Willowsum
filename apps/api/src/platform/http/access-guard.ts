import type { FastifyRequest } from "fastify";
import type { AccessRefusal, AccessResult } from "./access-jwt.ts";
import { logEvent } from "../telemetry/signals.ts";

/** The header Cloudflare Access adds to every request it lets through (the cookie is not used: it may be missing). */
export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/**
 * The one path without a token: the static liveness answer of the reverse proxy, exactly the path of the Access
 * bypass in `infra/edge` (C9a `liveness_path`; a test of `tools/infra-check` keeps them equal). The app itself does not
 * serve it, so this only keeps the two lists identical.
 */
export const ACCESS_LIVENESS_PATH = "/healthz";

/** Forwarded-style headers a request through the reverse proxy always carries; a direct probe never does. */
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "forwarded",
  "x-real-ip",
  "cf-connecting-ip",
  "cf-ray",
  ACCESS_JWT_HEADER,
] as const;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export interface AccessGuard {
  /** True: let the request on. False: answer 401 (the caller sends the problem). */
  allows(request: FastifyRequest): Promise<boolean>;
}

/** The path as the router sees it (query cut off), compared exactly: no case folding, no trailing slash. */
function pathOf(url: string): string {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

/**
 * Docker's own readiness probe (`/health/ready`, compose healthcheck inside the container): the socket peer is the
 * loopback address and the request has no proxy header. The address of the socket, never `request.ip` (which can be
 * rebuilt from `X-Forwarded-For` through trusted hops). The reverse proxy does not route this path, and a request
 * through it is never loopback (it comes from the proxy's own address) and carries forwarded headers.
 */
function isLocalProbe(request: FastifyRequest): boolean {
  if (pathOf(request.url) !== "/health/ready") return false;
  const peer = request.raw.socket.remoteAddress;
  if (peer === undefined || !LOOPBACK.has(peer)) return false;
  return PROXY_HEADERS.every((name) => request.headers[name] === undefined);
}

export function createAccessGuard(
  verifier: { check(token: string | undefined): Promise<AccessResult> },
  now: () => number = Date.now,
): AccessGuard {
  const lastLogged = new Map<AccessRefusal, number>();
  return {
    async allows(request) {
      if (pathOf(request.url) === ACCESS_LIVENESS_PATH || isLocalProbe(request)) return true;
      const header = request.headers[ACCESS_JWT_HEADER];
      const result = await verifier.check(typeof header === "string" ? header : undefined);
      if (result.ok) return true;
      // One line per reason a minute: the reason only, never the token, a claim, an address or a path.
      const at = now();
      if (at - (lastLogged.get(result.reason) ?? Number.NEGATIVE_INFINITY) >= 60_000) {
        lastLogged.set(result.reason, at);
        logEvent("access.refused", result.reason === "keys-unavailable" ? "error" : "warn", {
          "ws.access.reason": result.reason,
        });
      }
      return false;
    },
  };
}
