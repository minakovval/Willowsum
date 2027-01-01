import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { markSignedIn, REFRESH_GAP_MS, SESSION_CHECKED_KEY, SIGNED_IN_KEY } from "./session.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "./testing.tsx";

/** Security review of #2970: a 401 spends the public per-address budget (NFR-14 FR 5) only when it must. */
const SESSION_OK: Reply = { status: 200, body: { name: "Олена", email: "olena@example.com" } };
const NO_SESSION = problem(401, "UNAUTHENTICATED");
const reads = (calls: readonly { method: string; path: string }[]) =>
  calls.filter((c) => c.method === "GET" && c.path === "/v1/session").length;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const justChecked = () => localStorage.setItem(SESSION_CHECKED_KEY, String(Date.now()));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => vi.useRealTimers());

describe("ACC-04@poc AC1: what a 401 may not cause (security review of #2970)", () => {
  it("ACC-04@poc AC1: a 401 of the refresh itself is not confirmed by another session read", async () => {
    localStorage.setItem(SIGNED_IN_KEY, "1");
    justChecked();
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": NO_SESSION,
    });
    renderAt("#/planning/budget", client);
    await flush();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(reads(calls)).toBe(0);
  });

  it("ACC-04@poc AC1: a 401 from before the sign-in is forgotten by it", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": NO_SESSION });
    await client.GET("/v1/profile");
    markSignedIn();
    justChecked();
    const { client: page, calls: pageCalls } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", page);
    await flush();
    expect(reads(calls) + reads(pageCalls)).toBe(0);
  });

  it("ACC-04@poc AC1: a 401 the server already answered for is not asked about again by the next page", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": NO_SESSION });
    await client.GET("/v1/profile");
    const { client: page, calls: first } = fakeApi({ "GET /v1/session": SESSION_OK });
    const view = renderAt("#/planning/budget", page);
    await waitFor(() => expect(reads(first)).toBe(1));
    await flush();
    view.unmount();
    renderAt("#/planning/budget", page);
    await flush();
    expect(reads(first) + reads(calls)).toBe(1);
  });

  it("ACC-04@poc AC1: a confirmation waiting for its gap is dropped when the page is left", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": NO_SESSION });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = renderAt("#/planning/budget", client);
    await waitFor(() => expect(reads(calls)).toBe(1));
    await flush();
    await act(async () => {
      await client.GET("/v1/profile");
    });
    view.unmount();
    await act(async () => {
      vi.advanceTimersByTime(2 * REFRESH_GAP_MS);
    });
    await flush();
    expect(reads(calls)).toBe(1);
  });

  it("ACC-04@poc AC1: a 401 after the page is left reads no session", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": NO_SESSION });
    const { client: page, calls: pageCalls } = fakeApi({ "GET /v1/session": SESSION_OK });
    const view = renderAt("#/planning/budget", page);
    await flush();
    view.unmount();
    await client.GET("/v1/profile");
    await flush();
    expect(reads(calls) + reads(pageCalls)).toBe(0);
  });
});
