import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiOptions, apiRoutes } from "../src/api.ts";
import { registerApi } from "../src/platform/http/api.ts";
import type { ApiRoute } from "../src/platform/http/route.ts";
import { householdA, householdB, principalHeader, testAuthenticate, testWiring } from "./http.ts";

/**
 * NFR-15@poc FR 10, FR 8 and NFR-01@poc FR 14, FR 16 on the routes the API really mounts (src/api.ts), with
 * the handlers replaced by spies: every route passes the same access check before its handler runs, the check
 * is the server's, and there is no route for what this release does not have (change of the email of an
 * account, SMS, an admin panel).
 */
const SOME_ID = "5d2f3c1a-8b7e-4c6d-9a0b-1e2f3a4b5c6d";
const called: string[] = [];
const key = (r: Pick<ApiRoute, "method" | "path">): string => `${r.method} ${r.path}`;
const spied: ApiRoute[] = apiRoutes.map(
  (r) =>
    ({
      ...r,
      handler: async () => {
        called.push(key(r));
        throw new Error("handler must not run");
      },
    }) as ApiRoute,
);
const isPublic = (r: ApiRoute): boolean => "public" in r.access;
const protectedRoutes = apiRoutes.filter((r) => !isPublic(r));

let app: FastifyInstance;
let permissionsAsked: string[] = [];
let denyAll = false;
let counter = 0;

const send = (r: ApiRoute, headers: Record<string, string>) => {
  counter += 1;
  const bodyless = r.method === "GET" || r.method === "DELETE";
  return app.inject({
    method: r.method as "GET",
    url: r.path.replace(/\{[^}]+\}/g, SOME_ID),
    headers: bodyless ? headers : { ...headers, "content-type": "application/json" },
    ...(bodyless ? {} : { payload: "{}" }),
    remoteAddress: `10.${(counter >> 16) & 255}.${(counter >> 8) & 255}.${counter & 255}`,
  });
};

beforeAll(async () => {
  const wired = apiOptions(testWiring());
  app = Fastify({ logger: false });
  registerApi(app, {
    ...wired,
    routes: spied,
    authenticate: testAuthenticate,
    checkPermission: (principal, permission) => {
      permissionsAsked.push(permission);
      return denyAll ? false : wired.checkPermission(principal, permission);
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("NFR-15@poc FR 10 / NFR-01@poc FR 14: every route passes the same access check, on the server", () => {
  it("NFR-15@poc FR 10: every mounted route names a permission and a feature, or says why it is public", () => {
    expect(apiRoutes.length).toBeGreaterThan(100);
    for (const r of apiRoutes) {
      const a = r.access as Record<string, unknown>;
      const ok =
        (typeof a["permission"] === "string" && a["permission"] !== "" && typeof a["feature"] === "string") ||
        (typeof a["public"] === "string" && (a["public"] as string).trim().length > 10);
      expect(ok, key(r)).toBe(true);
    }
  });

  it("NFR-15@poc FR 10: public routes are only the sign-up and session routes of identity, the session-bound «clear all data» routes of data-erasure and the platform meta route", () => {
    const modules = new Set(apiRoutes.filter(isPublic).map((r) => r.module));
    expect([...modules].sort()).toEqual([null, "identity", "data-erasure"].sort());
    for (const r of apiRoutes.filter(isPublic).filter((x) => x.module === null))
      expect(key(r)).toBe("GET /v1/meta");
  });

  it("NFR-15@poc FR 10: with no session every protected route answers 401 and its handler never runs", async () => {
    for (const r of protectedRoutes) {
      const res = await send(r, {});
      expect(res.statusCode, key(r)).toBe(401);
    }
    expect(called).toEqual([]);
  });

  it("NFR-15@poc FR 10: when the permission is refused every protected route answers 403 for the permission it names, before its handler and before reading the body", async () => {
    denyAll = true;
    permissionsAsked = [];
    for (const r of protectedRoutes) {
      const res = await send(r, principalHeader());
      expect(res.statusCode, key(r)).toBe(403);
    }
    denyAll = false;
    const expected = protectedRoutes.map((r) => (r.access as { permission: string }).permission);
    expect(permissionsAsked).toEqual(expected);
    expect(called).toEqual([]);
  });

  it("NFR-01@poc FR 14: the role is checked by the server — a read-only role and a scoped member cannot reach a write route, whatever the interface shows", async () => {
    // A POST that only computes (a preview, a summary) names a read permission: a read-only role may call it.
    const writes = protectedRoutes.filter(
      (r) => r.method !== "GET" && !(r.access as { permission: string }).permission.endsWith(".read"),
    );
    expect(writes.length).toBeGreaterThan(50);
    for (const headers of [
      principalHeader({ role: "viewer" }),
      principalHeader({ role: "member", scoped: true }),
    ]) {
      const statuses = new Map<number, string[]>();
      for (const r of writes) {
        const res = await send(r, headers);
        statuses.set(res.statusCode, [...(statuses.get(res.statusCode) ?? []), key(r)]);
      }
      // Never 2xx and never a 5xx from a handler that ran: the denial is 403 (or 404 where the function is hidden).
      for (const [status, routes] of statuses)
        expect([403, 404], `${status}: ${routes.join(", ")}`).toContain(status);
    }
    expect(called).toEqual([]);
  });

  it("NFR-01@poc FR 14: the principal comes from the session, never from the request — a household id in the query or the body does not change the space", async () => {
    const seen: string[] = [];
    const probe = Fastify({ logger: false });
    const wired = apiOptions(testWiring());
    const route = protectedRoutes.find((r) => r.method === "GET" && !r.path.includes("{"))!;
    registerApi(probe, {
      ...wired,
      routes: [
        {
          ...route,
          handler: async (_input: unknown, ctx: { principal: { householdId: string } }) => {
            seen.push(ctx.principal.householdId);
            throw new Error("stop");
          },
        } as unknown as ApiRoute,
      ],
      authenticate: testAuthenticate,
    });
    await probe.ready();
    await probe.inject({
      method: "GET",
      url: `${route.path}?householdId=${householdB}`,
      headers: { ...principalHeader(), "x-household-id": householdB },
    });
    await probe.close();
    expect(seen).toEqual([householdA]);
  });
});

describe("NFR-15@poc FR 8 / NFR-01@poc FR 16: what this release does not have has no route", () => {
  const paths = apiRoutes.map((r) => key(r));

  it("NFR-15@poc FR 8: no route changes the email of a confirmed account — the profile is changed without an email field", () => {
    const profile = apiRoutes.find((r) => key(r) === "PATCH /v1/profile")!;
    const body = profile.request?.body;
    expect(body).toBeDefined();
    expect(body!.safeParse({ email: "new@example.com" }).success).toBe(false);
    const emailPaths = paths.filter((p) => /email/i.test(p));
    // Only the confirmation of a registration that is not confirmed yet works with an email in this release; the
    // email change of ACC-05@accounts is there behind its own flag, which is off.
    const later = ["POST /v1/profile/email", "POST /v1/email-changes/confirm"];
    for (const path of later) {
      const route = apiRoutes.find((r) => key(r) === path)!;
      expect("public" in route.access && route.access.flag).toBe("identity.email-change");
    }
    expect(emailPaths.filter((p) => !later.includes(p)).sort()).toEqual(
      [
        "POST /v1/email-confirmations",
        "POST /v1/email-confirmations/resend",
        "POST /v1/registrations/change-email",
      ].sort(),
    );
    const change = apiRoutes.find((r) => key(r) === "POST /v1/registrations/change-email")!;
    expect(("public" in change.access ? change.access.public : "").toLowerCase()).toMatch(
      /regist|confirm|sign-up|не підтвер|реєстр/,
    );
    expect(paths.filter((p) => /email-change/i.test(p) && !later.includes(p))).toEqual([]);
  });

  it("NFR-01@poc FR 7: no SMS route — neither a sign-in factor nor a phone confirmation", () => {
    expect(paths.filter((p) => /sms|phone|msisdn|otp/i.test(p))).toEqual([]);
  });

  it("NFR-01@poc FR 16: no admin-panel or staff route in this release", () => {
    expect(paths.filter((p) => /\/(admin|staff|support-console|backoffice)\b/i.test(p))).toEqual([]);
    expect(apiRoutes.filter((r) => /staff|admin/i.test(r.module ?? ""))).toEqual([]);
  });
});
