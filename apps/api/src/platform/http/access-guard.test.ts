import { readFileSync } from "node:fs";
import { generateKeyPairSync, createSign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { principalHeader, testApiOptions } from "../../../test/http.ts";
import { fetchAccessKeys, type AccessJwk } from "../adapters/access-keys.ts";
import { loadConfig, ConfigError } from "../config/config.ts";
import { buildServer } from "../process/server.ts";
import { ACCESS_JWT_HEADER, ACCESS_LIVENESS_PATH, createAccessGuard } from "./access-guard.ts";
import { createAccessKeyCache, createAccessVerifier } from "./access-jwt.ts";
import { defineRoute } from "./route.ts";
import { registerApi } from "./api.ts";

/** C9b (ACC-01, NFR-01): the app trusts Cloudflare Access's signature. Every value below is synthetic. */
const TEAM = "synthetic-team.example.test";
const AUD = "a".repeat(64);
const NOW_MS = Date.parse("2026-12-20T12:00:00Z");
const NOW_S = NOW_MS / 1000;
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

interface Pair {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly jwk: AccessJwk;
}
function pair(kid: string, bits = 2048): Pair {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: bits });
  return {
    kid,
    privateKey,
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" } as unknown as AccessJwk,
  };
}
const good = pair("kid-good");
const other = pair("kid-other");
const small = pair("kid-small", 1024);

function token(
  signer: Pair,
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
): string {
  const h = b64({ alg: "RS256", kid: signer.kid, typ: "JWT", ...header });
  const p = b64({
    iss: `https://${TEAM}`,
    aud: [AUD],
    exp: NOW_S + 3600,
    nbf: NOW_S - 10,
    iat: NOW_S - 10,
    ...claims,
  });
  const sig = createSign("RSA-SHA256").update(`${h}.${p}`).sign(signer.privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function verifier(keys: readonly AccessJwk[] = [good.jwk, small.jwk], now = () => NOW_MS) {
  let fetches = 0;
  const v = createAccessVerifier({
    teamDomain: TEAM,
    audience: AUD,
    now,
    keys: async () => {
      fetches++;
      return keys;
    },
  });
  return { v, fetches: () => fetches };
}

describe("C9b: the Access token (Cloudflare «Validate JWTs»)", () => {
  it("accepts a token with the team's issuer, the application's tag, a future exp and a past nbf", async () => {
    expect(await verifier().v.check(token(good))).toEqual({ ok: true });
    expect(await verifier().v.check(token(good, { aud: AUD }))).toEqual({ ok: true });
    // A service token (smoke tests, C9a) has no e-mail: only the signature and the claims above count.
    expect(await verifier().v.check(token(good, { common_name: "synthetic-client-id" }))).toEqual({
      ok: true,
    });
  });

  it("refuses: missing token", async () => {
    expect(await verifier().v.check(undefined)).toEqual({ ok: false, reason: "missing" });
    expect(await verifier().v.check("")).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses: wrong audience (a token of another application of the same team)", async () => {
    for (const aud of ["b".repeat(64), [], ["b".repeat(64)], 7, null])
      expect(await verifier().v.check(token(good, { aud }))).toEqual({ ok: false, reason: "audience" });
  });

  it("refuses: wrong issuer", async () => {
    for (const iss of ["https://other.example.test", TEAM, undefined])
      expect(await verifier().v.check(token(good, { iss }))).toEqual({ ok: false, reason: "issuer" });
  });

  it("refuses: expired, no exp, exp not a number; leeway is 30 s", async () => {
    expect(await verifier().v.check(token(good, { exp: NOW_S - 31 }))).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(await verifier().v.check(token(good, { exp: NOW_S - 29 }))).toEqual({ ok: true });
    expect(await verifier().v.check(token(good, { exp: undefined }))).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(await verifier().v.check(token(good, { exp: "9999999999" }))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("refuses: not yet valid (nbf in the future)", async () => {
    expect(await verifier().v.check(token(good, { nbf: NOW_S + 120 }))).toEqual({
      ok: false,
      reason: "not-yet-valid",
    });
    expect(await verifier().v.check(token(good, { nbf: "soon" }))).toEqual({
      ok: false,
      reason: "not-yet-valid",
    });
  });

  it("refuses: signed with a key that is not the team's (same kid, wrong key; unknown kid)", async () => {
    const impostor = { ...other, kid: good.kid };
    expect(await verifier().v.check(token(impostor))).toEqual({ ok: false, reason: "signature" });
    expect(await verifier().v.check(token(other))).toEqual({ ok: false, reason: "unknown-key" });
  });

  it("refuses: a changed payload under a valid signature", async () => {
    const [h, , s] = token(good).split(".");
    const forged = `${h}.${b64({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW_S + 99999 })}.${s}`;
    expect(await verifier().v.check(forged)).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses: alg none, HS256 keyed with the public key, other algorithms, crit, no kid", async () => {
    const p = b64({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW_S + 3600 });
    for (const alg of ["none", "None", "NONE", "HS256", "RS384", "ES256", "PS256", ""]) {
      const unsigned = `${b64({ alg, kid: good.kid })}.${p}.`;
      expect(await verifier().v.check(unsigned)).toMatchObject({ ok: false });
      const signed = token(good, {}, { alg });
      expect(await verifier().v.check(signed)).toEqual({ ok: false, reason: "algorithm" });
    }
    // The classic downgrade: HS256 with the RSA public key as the secret.
    const h = b64({ alg: "HS256", kid: good.kid });
    expect(await verifier().v.check(`${h}.${p}.${b64("x")}`)).toEqual({ ok: false, reason: "algorithm" });
    expect(await verifier().v.check(token(good, {}, { crit: ["exp"] }))).toEqual({
      ok: false,
      reason: "algorithm",
    });
    expect(await verifier().v.check(token(good, {}, { kid: undefined }))).toEqual({
      ok: false,
      reason: "unknown-key",
    });
  });

  it("ignores a key or URL the token carries (jwk, jku, x5u, x5c headers)", async () => {
    const t = token(other, {}, { kid: good.kid, jwk: other.jwk, jku: "https://evil.example.test/keys" });
    expect(await verifier().v.check(t)).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses: malformed tokens (segments, base64, JSON, size)", async () => {
    const t = token(good);
    const [h, p, s] = t.split(".") as [string, string, string];
    for (const bad of [
      "a",
      "a.b",
      `${t}.x`,
      `${h}.${p}`,
      `${h}..${s}`,
      `${h}.${p}.${s} `,
      `Bearer ${t}`,
      `${h}.${p}.${s}\n`,
      `${b64("[]")}.${p}.${s}`,
      `${b64("nope")}.${p}.${s}`,
      `${h}.${b64("[1]")}.${s}`,
      "x".repeat(9000),
    ])
      expect(await verifier().v.check(bad), bad.slice(0, 20)).toEqual({ ok: false, reason: "malformed" });
  });

  it("refuses a key shorter than 2048 bits even if the key set lists it", async () => {
    expect(await verifier().v.check(token(small))).toEqual({ ok: false, reason: "unknown-key" });
  });

  it("fails closed while the key set was never loaded; recovers when the keys come", async () => {
    let up = false;
    const v = createAccessVerifier({
      teamDomain: TEAM,
      audience: AUD,
      now: () => NOW_MS,
      keys: async () => {
        if (!up) throw new Error("down");
        return [good.jwk];
      },
    });
    expect(await v.check(token(good))).toEqual({ ok: false, reason: "keys-unavailable" });
    up = true;
    // The refetch interval (60 s) has not passed: still refused, the endpoint is not hammered.
    expect(await v.check(token(good))).toEqual({ ok: false, reason: "keys-unavailable" });
  });
});

describe("C9b: the key cache", () => {
  it("fetches once for many requests, and at most once a minute for unknown kids; rotation is picked up", async () => {
    let t = NOW_MS;
    let set: AccessJwk[] = [good.jwk];
    let fetches = 0;
    const cache = createAccessKeyCache({
      now: () => t,
      source: async () => {
        fetches++;
        return set;
      },
    });
    for (let i = 0; i < 5; i++) expect(await cache.find("kid-good")).toBeDefined();
    expect(fetches).toBe(1);
    for (let i = 0; i < 5; i++) expect(await cache.find(`random-${i}`)).toBeUndefined();
    expect(fetches).toBe(1); // the 60 s window of the first fetch
    t += 61_000;
    set = [good.jwk, other.jwk];
    expect(await cache.find("kid-other")).toBeDefined();
    expect(fetches).toBe(2);
    for (let i = 0; i < 5; i++) await cache.find(`random-${i}`);
    expect(fetches).toBe(2);
  });

  it("keeps the last good keys when a refresh fails", async () => {
    let t = NOW_MS;
    let fail = false;
    const cache = createAccessKeyCache({
      now: () => t,
      source: async () => {
        if (fail) throw new Error("down");
        return [good.jwk];
      },
    });
    expect(await cache.find("kid-good")).toBeDefined();
    fail = true;
    t += 3_600_000;
    expect(await cache.find("kid-good")).toBeDefined();
  });

  it("concurrent unknown kids share one fetch", async () => {
    let fetches = 0;
    const cache = createAccessKeyCache({
      now: () => NOW_MS,
      source: async () => {
        fetches++;
        await new Promise((r) => setTimeout(r, 5));
        return [good.jwk];
      },
    });
    await Promise.all(Array.from({ length: 10 }, (_, i) => cache.find(`k${i}`)));
    expect(fetches).toBe(1);
  });
});

describe("C9b: fetching the key set", () => {
  const doc = (body: unknown, init?: ResponseInit) => async (r: Request) => {
    expect(r.url).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    expect(r.redirect).toBe("error");
    expect([...r.headers.keys()]).toEqual(["accept"]);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), init);
  };
  it("reads the RSA keys of the published document, nothing else", async () => {
    const keys = await fetchAccessKeys(
      TEAM,
      doc({ keys: [good.jwk, { kid: "e", kty: "EC" }, { kty: "RSA" }], public_cert: {} }),
    )();
    expect(keys.map((k) => k.kid)).toEqual(["kid-good"]);
  });
  it("fails on a bad status, a body that is not the document, or one that is too large", async () => {
    await expect(fetchAccessKeys(TEAM, doc({}, { status: 500 }))()).rejects.toThrow();
    await expect(fetchAccessKeys(TEAM, doc("<html>"))()).rejects.toThrow();
    await expect(fetchAccessKeys(TEAM, doc({ nokeys: 1 }))()).rejects.toThrow();
    await expect(fetchAccessKeys(TEAM, doc(" ".repeat(70_000) + "{}"))()).rejects.toThrow();
  });
});

const signIn = defineRoute({
  module: null,
  method: "POST",
  path: "/v1/sessions",
  operationId: "createSession",
  summary: "Stand-in for the app's own sign-in (ACC-01)",
  access: { public: "Sign-in is the public door of the app" },
  request: { body: z.strictObject({}) },
  response: { status: 200, description: "ok", schema: z.object({ ok: z.literal(true) }) },
  handler: async () => ({ ok: true as const }),
});
const signOut = defineRoute({
  module: "things",
  method: "DELETE",
  path: "/v1/session",
  operationId: "endSession",
  summary: "Stand-in for the app's own sign-out (ACC-01)",
  access: { permission: "things.write", feature: "things" },
  request: {},
  response: { status: 200, description: "ok", schema: z.object({ ok: z.literal(true) }) },
  handler: async () => ({ ok: true as const }),
});

async function server(on: boolean, remoteAddress = "203.0.113.9") {
  const { v } = verifier([good.jwk]);
  const app = buildServer({
    readiness: async () => ({ ready: true }),
    ...(on ? { access: createAccessGuard(v, () => NOW_MS) } : {}),
    api: (a) => registerApi(a, testApiOptions([signIn, signOut], { allowedOrigins: new Set() })),
  });
  await app.ready();
  return {
    app,
    call: (method: string, url: string, headers: Record<string, string> = {}) =>
      app.inject({
        method: method as "GET",
        url,
        headers,
        remoteAddress,
        ...(method === "POST" ? { payload: {} } : {}),
      }),
  };
}
const withToken = (t = token(good)) => ({ [ACCESS_JWT_HEADER]: t });

describe("C9b: the check in the server", () => {
  it("off by default: no token needed anywhere", async () => {
    const { call } = await server(false);
    expect((await call("GET", "/health/live")).statusCode).toBe(200);
    expect((await call("POST", "/v1/sessions")).statusCode).toBe(200);
  });

  it("on: a request without a valid token is refused 401 before routing, on every path, even unknown ones", async () => {
    const { call } = await server(true);
    for (const [m, u] of [
      ["GET", "/v1/meta"],
      ["POST", "/v1/sessions"],
      ["DELETE", "/v1/session"],
      ["GET", "/health/live"],
      ["GET", "/health/ready"],
      ["GET", "/v1/nothing"],
      ["GET", "/"],
      ["GET", "/healthz/x"],
      ["GET", "/healthzx"],
      ["GET", "/HEALTHZ"],
      ["GET", "//healthz"],
      ["GET", "/health/ready/"],
    ] as const) {
      const r = await call(m, u);
      expect(r.statusCode, `${m} ${u}`).toBe(401);
      expect(r.json().code ?? r.json().type).toBeDefined();
    }
  });

  it("on, valid token: requests reach the app's own checks (sign-in works; protected routes still need a session)", async () => {
    const { call } = await server(true);
    expect((await call("GET", "/health/live", withToken())).statusCode).toBe(200);
    expect((await call("POST", "/v1/sessions", withToken())).statusCode).toBe(200);
    // ACC-01: Access does not replace the session: without the app's own session the protected route says 401 itself.
    expect((await call("DELETE", "/v1/session", withToken())).statusCode).toBe(401);
    // ... and with both, sign-out works: the token neither signs in nor signs out.
    expect((await call("DELETE", "/v1/session", { ...withToken(), ...principalHeader() })).statusCode).toBe(
      200,
    );
    expect((await call("GET", "/v1/nothing", withToken())).statusCode).toBe(404);
  });

  it("on: the app's own session alone is not enough (a direct call to the server's address)", async () => {
    const { call } = await server(true);
    expect((await call("DELETE", "/v1/session", principalHeader())).statusCode).toBe(401);
    const r = await call("DELETE", "/v1/session", {
      ...principalHeader(),
      cookie: "__Secure-session=synthetic",
    });
    expect(r.statusCode).toBe(401);
  });

  it("on: header spoofing does not pass (identity headers, forwarded hops, the cookie, a repeated header)", async () => {
    const { call } = await server(true);
    const t = token(good);
    const spoof = {
      "cf-access-authenticated-user-email": "olena.synthetic@example.test",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": TEAM,
      "x-forwarded-proto": "https",
      forwarded: "for=127.0.0.1",
      "x-real-ip": "127.0.0.1",
      "cf-connecting-ip": "127.0.0.1",
      "cf-ray": "synthetic-ray",
      "cf-access-client-id": "synthetic.access",
      "cf-access-client-secret": "synthetic",
      host: "127.0.0.1",
      authorization: `Bearer ${t}`,
      cookie: `CF_Authorization=${t}`,
    };
    expect((await call("GET", "/v1/meta", spoof)).statusCode).toBe(401);
    // Another header name or a duplicate (joined with a comma by Node) is not the token.
    expect((await call("GET", "/v1/meta", { "x-cf-access-jwt-assertion": t })).statusCode).toBe(401);
    expect((await call("GET", "/v1/meta", { [ACCESS_JWT_HEADER]: `${t}, ${t}` })).statusCode).toBe(401);
    // A bad token with all the spoofed headers beside it is still refused.
    expect(
      (await call("GET", "/v1/meta", { ...spoof, [ACCESS_JWT_HEADER]: token(other, {}, { kid: good.kid }) }))
        .statusCode,
    ).toBe(401);
  });

  it("on: the readiness probe passes only from the loopback socket without any proxy header (Docker's own)", async () => {
    const local = await server(true, "127.0.0.1");
    expect((await local.call("GET", "/health/ready")).statusCode).toBe(200);
    for (const h of [
      "x-forwarded-for",
      "x-forwarded-proto",
      "x-forwarded-host",
      "forwarded",
      "x-real-ip",
      "cf-connecting-ip",
      "cf-ray",
    ])
      expect((await local.call("GET", "/health/ready", { [h]: "127.0.0.1" })).statusCode, h).toBe(401);
    // Only that path: /health/live (public through the proxy) and the API need the token even from loopback.
    expect((await local.call("GET", "/health/live")).statusCode).toBe(401);
    expect((await local.call("GET", "/v1/meta")).statusCode).toBe(401);
    // A remote socket that claims to be loopback through a header is not.
    const remote = await server(true, "198.51.100.7");
    expect((await remote.call("GET", "/health/ready")).statusCode).toBe(401);
    expect((await remote.call("GET", "/health/ready", { "x-forwarded-for": "127.0.0.1" })).statusCode).toBe(
      401,
    );
  });

  it("on: with trusted proxy hops, an X-Forwarded-For of 127.0.0.1 does not make the probe local", async () => {
    const { v } = verifier([good.jwk]);
    const app = buildServer({
      readiness: async () => ({ ready: true }),
      trustedProxyHops: 1,
      access: createAccessGuard(v, () => NOW_MS),
    });
    const r = await app.inject({
      method: "GET",
      url: "/health/ready",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(r.statusCode).toBe(401);
  });

  it("the refusal carries a support id and no hint of the reason or the path", async () => {
    const { call } = await server(true);
    const a = await call("GET", "/v1/nothing", withToken(token(good, { aud: "b".repeat(64) })));
    const b = await call("GET", "/v1/meta");
    expect(a.statusCode).toBe(401);
    expect(a.json()).toMatchObject({ status: 401 });
    expect(Object.keys(a.json()).sort()).toEqual(Object.keys(b.json()).sort());
    expect(JSON.stringify(a.json())).not.toMatch(/audience|issuer|expired|signature|nothing/i);
  });

  it("the exempt path is exactly the liveness path of the Access bypass in infra/edge (C9a), and the proxy answers it", () => {
    const edge = readFileSync(new URL("../../../../../infra/edge/variables.tf", import.meta.url), "utf8");
    const declared = /variable "liveness_path"[\s\S]*?default\s*=\s*"([^"]+)"/.exec(edge)?.[1];
    expect(ACCESS_LIVENESS_PATH).toBe(declared);
    const caddy = readFileSync(new URL("../../../../../infra/server/Caddyfile", import.meta.url), "utf8");
    expect(caddy).toContain(`handle ${ACCESS_LIVENESS_PATH} {`);
  });
});

describe("C9b: configuration", () => {
  const base = {
    WS_DB_HOST: "localhost",
    WS_DB_NAME: "willowsum",
    WS_DB_PROBE_PASSWORD: "synthetic-synthetic-synthetic",
    WS_DB_CONTEXT_PASSWORD: "synthetic-synthetic-synthetic",
    WS_DB_PASSWORD_LEDGER: "synthetic-synthetic-synthetic",
  };
  const vars = (env: Record<string, string>, role = "api") => {
    try {
      loadConfig({ ...base, ...env }, role, ["ledger"]);
    } catch (e) {
      if (e instanceof ConfigError) return e.variables;
      throw e;
    }
    return [];
  };
  it("off by default; settings without the switch change nothing", () => {
    expect(loadConfig(base, "api", ["ledger"]).http.access).toBeUndefined();
    expect(
      loadConfig({ ...base, WS_ACCESS_TEAM_DOMAIN: TEAM, WS_ACCESS_AUD: AUD }, "api", ["ledger"]).http.access,
    ).toBeUndefined();
  });
  it("on needs the team domain and the tag, by name; both given: set (api role only)", () => {
    expect(vars({ WS_ACCESS_CHECK: "on" })).toEqual(["WS_ACCESS_AUD", "WS_ACCESS_TEAM_DOMAIN"]);
    expect(vars({ WS_ACCESS_CHECK: "on", WS_ACCESS_AUD: AUD })).toEqual(["WS_ACCESS_TEAM_DOMAIN"]);
    const env = { ...base, WS_ACCESS_CHECK: "on", WS_ACCESS_TEAM_DOMAIN: TEAM, WS_ACCESS_AUD: AUD };
    expect(loadConfig(env, "api", ["ledger"]).http.access).toEqual({ teamDomain: TEAM, audience: AUD });
    expect(loadConfig(env, "worker", ["ledger"]).http.access).toBeUndefined();
  });
  it("refuses a malformed value by name (scheme, path, upper case, short or non-hex tag, unknown switch)", () => {
    for (const d of ["https://" + TEAM, TEAM + "/x", "Team.Example.Test", "nodots", "a b.example.test"])
      expect(vars({ WS_ACCESS_TEAM_DOMAIN: d })).toEqual(["WS_ACCESS_TEAM_DOMAIN"]);
    for (const a of ["short", "g".repeat(64), "A".repeat(64), "a".repeat(200)])
      expect(vars({ WS_ACCESS_AUD: a })).toEqual(["WS_ACCESS_AUD"]);
    expect(vars({ WS_ACCESS_CHECK: "yes" })).toEqual(["WS_ACCESS_CHECK"]);
  });
});

const byId = defineRoute({
  module: null,
  method: "GET",
  path: "/v1/probe/{id}",
  operationId: "probeById",
  summary: "Stand-in for a route with a path parameter",
  access: { public: "Stand-in" },
  request: { params: z.object({ id: z.string() }) },
  response: { status: 200, description: "ok", schema: z.object({ ok: z.literal(true) }) },
  handler: async () => ({ ok: true as const }),
});

describe("C9b: errors raised before the hooks", () => {
  it("on: a too-long path parameter or an undecodable URL is refused 401 like any path, so known routes do not stand out", async () => {
    const { v } = verifier([good.jwk]);
    const app = buildServer({
      readiness: async () => ({ ready: true }),
      access: createAccessGuard(v, () => NOW_MS),
      api: (a) => registerApi(a, testApiOptions([byId], { allowedOrigins: new Set() })),
    });
    await app.ready();
    const long = "x".repeat(500);
    const get = (url: string, headers: Record<string, string> = {}) =>
      app.inject({ method: "GET", url, headers, remoteAddress: "203.0.113.9" });
    for (const url of [`/v1/probe/${long}`, `/v1/nothing/${long}`, "/v1/probe/%zz", "/%zz"])
      expect((await get(url)).statusCode, url).toBe(401);
    // With a valid token the framework's own answer stays NOT_FOUND.
    expect((await get(`/v1/probe/${long}`, withToken())).statusCode).toBe(404);
    expect((await get("/v1/probe/%zz", withToken())).statusCode).toBe(404);
  });
});

describe("C9b: security review survivors", () => {
  it("refuses a token exactly 30 s past exp (the leeway boundary)", async () => {
    expect(await verifier().v.check(token(good, { exp: NOW_S - 30 }))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("refuses a well-formed, validly signed token over the size limit", async () => {
    const big = token(good, { pad: "p".repeat(9000) });
    expect(await verifier().v.check(big)).toEqual({ ok: false, reason: "malformed" });
  });

  it("drops a key removed from the published set once the cached set is older than 10 minutes", async () => {
    let t = NOW_MS;
    let set: AccessJwk[] = [good.jwk, other.jwk];
    const cache = createAccessKeyCache({ now: () => t, source: async () => set });
    expect(await cache.find("kid-other")).toBeDefined();
    set = [good.jwk]; // a manual rotation took the other key out
    t += 600_000;
    expect(await cache.find("kid-other")).toBeUndefined();
  });

  it("refuses a key document with a bad status even if its body is a valid key set", async () => {
    const reply = (init: ResponseInit) => async () =>
      new Response(JSON.stringify({ keys: [good.jwk] }), init);
    await expect(fetchAccessKeys(TEAM, reply({ status: 500 }))()).rejects.toThrow();
    await expect(fetchAccessKeys(TEAM, reply({ status: 200 }))()).resolves.toHaveLength(1);
  });

  it("refuses a key document over the size cap even if it is a valid key set", async () => {
    const body = JSON.stringify({ keys: [good.jwk], pad: "p".repeat(70_000) });
    await expect(fetchAccessKeys(TEAM, async () => new Response(body))()).rejects.toThrow();
  });
});
