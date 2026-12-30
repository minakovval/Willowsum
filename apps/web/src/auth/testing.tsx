import { configure, render } from "@testing-library/react";
import { StrictMode } from "react";
import { App } from "../App.tsx";
import { AuthApiProvider, createAuthClient } from "./api.ts";
import { forgetOrigins } from "../routing/origin.ts";
import { resetRegistration } from "./registration.ts";

/** Test helpers of the ACC-01 screens: a fake API on the app's origin (no network, ARC-05) and the app at a route. */
// Answers come through promises: under a loaded CI runner the default 1 s of waitFor/findBy is too tight.
configure({ asyncUtilTimeout: 5000 });

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly origin: string;
  readonly body: unknown;
}

export type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | "network";
/** `url` — the whole request address, for a handler that answers by its query («?page=2&pageSize=25»). */
type Handler = (call: Call, url: URL) => Reply | Promise<Reply>;

export const SUPPORT_ID = "0123456789abcdef0123456789abcdef";
export const TOKEN = "A".repeat(43);

export function problem(status: number, code: string, headers?: Record<string, string>): Reply {
  return {
    status,
    body: {
      type: `urn:willowsum:problem:${code.toLowerCase()}`,
      title: code,
      status,
      code,
      supportId: SUPPORT_ID,
    },
    headers: { "content-type": "application/problem+json", ...headers },
  };
}

/**
 * The space every fake API answers `GET /v1/space` with unless a test gives its own (synthetic): the screens take
 * «сьогодні» from its time zone (ARC-03@PoC FR 7). Kyiv, the zone the tests' pinned clocks were written for.
 */
export const TEST_SPACE = {
  name: "Тестовий простір",
  dataRegion: "eu",
  reportingCurrency: "EUR",
  timeZone: "Europe/Kyiv",
} as const;

/**
 * A test's own fetch with `GET /v1/space` answered by `TEST_SPACE` before it (the test's own record of requests stays
 * as it was): for the tests that build their fetch by hand.
 */
export function withTestSpace(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.method === "GET" && new URL(request.url).pathname === "/v1/space")
      return new Response(JSON.stringify(TEST_SPACE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    return fetchImpl(request);
  }) as typeof fetch;
}

export function fakeApi(handlers: Record<string, Handler | Reply>) {
  const calls: Call[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = await request.text();
    const call: Call = {
      method: request.method,
      path: url.pathname,
      origin: url.origin,
      body: text ? (JSON.parse(text) as unknown) : undefined,
    };
    calls.push(call);
    const handler =
      handlers[`${call.method} ${call.path}`] ??
      (`${call.method} ${call.path}` === "GET /v1/space" ? { status: 200, body: TEST_SPACE } : undefined);
    const reply = typeof handler === "function" ? await handler(call, url) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(fetchImpl as typeof fetch), calls };
}

export function renderAt(
  hash: string,
  client: ReturnType<typeof fakeApi>["client"],
  { strict = false } = {},
) {
  window.location.hash = hash;
  const tree = (
    <AuthApiProvider value={client}>
      <App />
    </AuthApiProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

/** Text with the no-break spaces of `keepNumbersTogether` turned back into plain spaces. */
export const plain = (text: string | null | undefined) => (text ?? "").replace(/\u00a0/g, " ");

export function resetAuthState() {
  resetRegistration();
  // A test file shares one browser history: what an earlier test visited is not where this one came from.
  forgetOrigins();
  localStorage.clear();
  sessionStorage.clear();
}
