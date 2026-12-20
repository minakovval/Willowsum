// CICD-05@cloud FR 4 (C5e part 3): the smoke test after the switch, against a fake API. Synthetic values only; no
// network (the fake is an injected fetch).
import { describe, expect, it } from "vitest";
import { JOB_WAIT_MS, runSmoke, SmokeFailure } from "./smoke.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-000000000002";
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

interface Fake {
  readonly calls: string[];
  readonly cookies: (string | null)[];
  readonly fetch: typeof fetch;
}

/** A fake API: `jobAfter` balance reads show the old balance before the job is done. */
function fake(
  opts: { signIn?: number; home?: unknown; accounts?: unknown[]; jobAfter?: number; create?: number } = {},
): Fake {
  const calls: string[] = [];
  const cookies: (string | null)[] = [];
  let reads = 0;
  const f = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname + new URL(url).search;
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    cookies.push(new Headers(init.headers).get("cookie"));
    if (path === "/health/live")
      return json(200, { status: "live", version: "wave-9", commit: "abcdef0123456789" });
    if (method === "POST" && path === "/v1/sessions") {
      const status = opts.signIn ?? 200;
      return status === 200
        ? json(200, { status: "signed-in" }, { "set-cookie": "ws_session=synthetic-token; Path=/; HttpOnly" })
        : json(status, { status });
    }
    if (path === "/v1/accounts/summary") return json(200, opts.home ?? { moneyTogether: {} });
    if (path.startsWith("/v1/accounts?")) {
      return json(200, {
        items: opts.accounts ?? [
          {
            id: ID,
            closedOn: null,
            // The list item's currencies (convertedSchema): the smoke test reads only `currency` here.
            currencies: [{ currency: "UAH", amount: { amount: "10.00", currency: "UAH" } }],
          },
        ],
        nextCursor: null,
      });
    }
    if (path === `/v1/accounts/${ID}`) {
      reads += 1;
      const done = reads > (opts.jobAfter ?? 1);
      // The shape of GET /v1/accounts/{accountId} (accounts routes.ts, accountSchema): the balance is `balance`.
      return json(200, {
        id: ID,
        currencies: [
          {
            currency: "UAH",
            balance: { amount: done ? "10.01" : "10.00", currency: "UAH" },
            balanceDate: "2026-12-20",
            balanceSet: true,
          },
        ],
      });
    }
    if (method === "POST" && path === "/v1/transactions") return json(opts.create ?? 201, { id: TX });
    if (method === "DELETE" && path === `/v1/transactions/${TX}`)
      return json(200, { deleted: true, restorableUntil: null });
    // DELETE /v1/session answers 200 { status: "signed-out" } (identity routes.ts, signOutRoute).
    if (method === "DELETE" && path === "/v1/session") return json(200, { status: "signed-out" });
    return json(404, {});
  }) as unknown as typeof fetch;
  return { calls, cookies, fetch: f };
}

const base = { baseUrl: "http://api-b:8080", email: "smoke@example.invalid", password: "synthetic-password" };
const run = (f: Fake, extra: object = {}) =>
  runSmoke({
    ...base,
    fetch: f.fetch,
    sleep: async () => {},
    now: () => new Date("2026-12-20T10:00:00Z"),
    log: () => {},
    ...extra,
  });

describe("CICD-05@cloud FR 4: smoke test after the switch", () => {
  it("CICD-05@cloud FR 4: sign-in, Home, a new transaction and the background job pass in this order, and the test transaction is deleted", async () => {
    const f = fake({ jobAfter: 3 });
    await run(f);
    expect(f.calls).toEqual([
      "POST /v1/sessions",
      "GET /v1/accounts/summary",
      "GET /v1/accounts?includeClosed=false",
      `GET /v1/accounts/${ID}`,
      "POST /v1/transactions",
      `GET /v1/accounts/${ID}`,
      `GET /v1/accounts/${ID}`,
      `GET /v1/accounts/${ID}`,
      `DELETE /v1/transactions/${TX}`,
      "DELETE /v1/session",
    ]);
    expect(f.cookies[1]).toBe("ws_session=synthetic-token");
  });

  it("CICD-05@cloud FR 4: the balance is read from `balance` of GET /v1/accounts/{id}, as the API answers it — a balance only under another key fails the step", async () => {
    const lines: string[] = [];
    await run(fake({ jobAfter: 2 }), { log: (l: string) => lines.push(l) });
    expect(lines).toEqual(["smoke: sign-in ok", "smoke: home ok", "smoke: record ok", "smoke: job ok"]);
    const wrongKey = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === `/v1/accounts/${ID}`)
        return json(200, { currencies: [{ currency: "UAH", amount: { amount: "10.00", currency: "UAH" } }] });
      return fake().fetch(url, init);
    }) as unknown as typeof fetch;
    await expect(runSmoke({ ...base, fetch: wrongKey, log: () => {} })).rejects.toThrow(
      "record: no balance in UAH",
    );
  });

  it("CICD-05@cloud FR 4 (C5f): the version is checked first — /health/live must name the commit of the release; another commit fails before any sign-in", async () => {
    const ok = fake({ jobAfter: 2 });
    const lines: string[] = [];
    await run(ok, { expectCommit: "abcdef0", log: (l: string) => lines.push(l) });
    expect(ok.calls[0]).toBe("GET /health/live");
    expect(lines[0]).toBe("smoke: version ok");
    const old = fake();
    await expect(run(old, { expectCommit: "abc1234" })).rejects.toThrow(
      "version: the slot runs another commit than the release",
    );
    expect(old.calls).toEqual(["GET /health/live"]);
  });

  it("CICD-05@cloud FR 4: a refused sign-in fails the test without a second request", async () => {
    const f = fake({ signIn: 401 });
    await expect(run(f)).rejects.toThrow("sign-in: HTTP 401, expected 200");
    expect(f.calls).toEqual(["POST /v1/sessions"]);
  });

  it("CICD-05@cloud FR 4: a Home without totals, a space without an open account and a refused create each fail with their step", async () => {
    await expect(run(fake({ home: {} }))).rejects.toThrow("home: no totals");
    await expect(run(fake({ accounts: [] }))).rejects.toThrow("record: the test space has no open account");
    await expect(run(fake({ create: 500 }))).rejects.toThrow("record: HTTP 500, expected 201");
  });

  it("CICD-05@cloud FR 4: a background job that never changes the balance fails after the wait, and the test transaction is deleted anyway", async () => {
    const f = fake({ jobAfter: 10_000 });
    let slept = 0;
    await expect(run(f, { sleep: async (ms: number) => void (slept += ms) })).rejects.toThrow(
      /job: the balance did not change within 30 s/,
    );
    expect(slept).toBe(JOB_WAIT_MS);
    expect(f.calls).toContain(`DELETE /v1/transactions/${TX}`);
  });

  it("CICD-05@cloud FR 4: an unreachable slot fails with a message that holds no password, cookie or address of a person", async () => {
    const down = (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const error = await runSmoke({ ...base, fetch: down, log: () => {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmokeFailure);
    expect((error as Error).message).toBe("sign-in: no answer from the new slot");
    expect((error as Error).message).not.toContain(base.password);
  });
});
