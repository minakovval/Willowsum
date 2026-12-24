import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { SESSION_CHECKED_KEY, SESSION_END_KEY, SIGNED_IN_KEY } from "./session.ts";
import { fakeApi, problem, renderAt, resetAuthState, TEST_SPACE, type Call, type Reply } from "./testing.tsx";
import { setReviewCount, useReviewCount } from "../transactions/reviewCount.ts";
import { announceDeleted, useDeleted } from "../transactions/deleted.ts";

/**
 * ACC-04@poc AC3 «якщо користувач виходить в одній вкладці, вихід відбувається в усіх» (defect #1123: the web app had
 * no way out). «Вийти» is the last item of the profile menu, after a separator (canvas PocProfile, board PocShell):
 * it ends the session on the server with `DELETE /v1/session`, forgets what the client keeps of it, tells the other
 * tabs and opens «Вхід». A failed request keeps the user on the page with an error message.
 */
const SESSION_OK: Reply = { status: 200, body: { name: "Олена", email: "olena@example.com" } };
const SIGNED_OUT: Reply = { status: 200, body: { status: "signed-out" } };

const signOuts = (calls: readonly Call[]) =>
  calls.filter((c) => c.method === "DELETE" && c.path === "/v1/session").length;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const header = () => document.querySelector<HTMLElement>(".ws-header")!;

/** The shell is re-rendered as the page loads: the header is looked up anew on every try. */
const spaceShown = (name: string) => waitFor(() => within(header()).getByText(name));

/**
 * Opens the profile menu once the page is ready: the planning pages show their frame until the space is known and then
 * mount the page itself (a new shell), which would close a menu opened before.
 */
async function openProfileMenu(space: string = TEST_SPACE.name) {
  await spaceShown(space);
  act(() =>
    within(header())
      .getByRole("button", { name: /Меню профілю/ })
      .click(),
  );
  return screen.getByRole("menu", { name: "Меню профілю" });
}

async function pressSignOut(space?: string) {
  const item = within(await openProfileMenu(space)).getByRole("menuitem", { name: "Вийти" });
  act(() => item.click());
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  localStorage.setItem(SIGNED_IN_KEY, "1");
});

describe("ACC-04@poc sign-out (#1123)", () => {
  it("ACC-04@poc AC3: the profile menu has «Вийти» last, after a separator, after the other items of the menu", async () => {
    const { client } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    const menu = await openProfileMenu();
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.querySelector(".ws-menu-label")?.textContent).slice(-2)).toEqual([
      "Довідка і підтримка",
      "Вийти",
    ]);
    const last = items.at(-1)!;
    // A button, not a link: the action needs the server, a link would only change the address.
    expect(last.tagName).toBe("BUTTON");
    expect(last.closest("li")?.previousElementSibling?.getAttribute("role")).toBe("separator");
  });

  it("ACC-04@poc AC3: «Вийти» sends DELETE /v1/session, clears the client's session state, tells the other tabs and opens «Вхід»", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "DELETE /v1/session": SIGNED_OUT });
    renderAt("#/money/accounts", client);
    sessionStorage.setItem("ws:list-state:accounts", JSON.stringify({ page: 2 }));
    const menu = await openProfileMenu();
    act(() => within(menu).getByRole("menuitem", { name: "Вийти" }).click());

    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(signOuts(calls)).toBe(1);
    expect(window.location.hash).toBe("#/login");
    // A plain sign-in screen: no «Сесію завершено…» message for a sign-out of the user's own.
    expect(screen.queryByText(/Сесію завершено/)).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(localStorage.getItem(SESSION_CHECKED_KEY)).toBeNull();
    expect(sessionStorage.getItem("ws:list-state:accounts")).toBeNull();
    // FR 3, AC3: the other tabs of the browser leave too (they watch this key).
    expect(JSON.parse(localStorage.getItem(SESSION_END_KEY) ?? "{}")).toMatchObject({ reason: "signed-out" });
  });

  it("ACC-04@poc AC3: «Вийти» also forgets the «До розбору» count and a pending «Відмінити» of the ended session", async () => {
    const { client } = fakeApi({ "GET /v1/session": SESSION_OK, "DELETE /v1/session": SIGNED_OUT });
    renderAt("#/planning/budget", client);
    const count = renderHook(() => useReviewCount(false));
    const deleted = renderHook(() => useDeleted());
    act(() => {
      setReviewCount(3);
      announceDeleted("t-1", { restorableUntil: "2099-01-01T00:00:00Z" });
    });
    expect(count.result.current).toBe(3);
    expect(deleted.result.current).not.toBeNull();
    await pressSignOut();
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(count.result.current).toBeNull();
    expect(deleted.result.current).toBeNull();
  });

  it("ACC-04@poc AC3: after «Вийти» the next session does not show the previous space's name", async () => {
    let space = { ...TEST_SPACE, name: "Родина Коваленків" };
    // As the server does: without a session the space is not given.
    let signedIn = true;
    const { client } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "DELETE /v1/session": () => {
        signedIn = false;
        return SIGNED_OUT;
      },
      "GET /v1/space": () => (signedIn ? { status: 200, body: space } : problem(401, "UNAUTHENTICATED")),
    });
    renderAt("#/planning/budget", client);
    await pressSignOut("Родина Коваленків");
    await waitFor(() => expect(heading()).toBe("Вхід"));

    // Another account signs in on this browser.
    space = { ...TEST_SPACE, name: "Інший простір" };
    signedIn = true;
    localStorage.setItem(SIGNED_IN_KEY, "1");
    act(() => {
      window.location.hash = "#/planning/budget";
    });
    await spaceShown("Інший простір");
    expect(within(header()).queryByText("Родина Коваленків")).toBeNull();
  });

  it("ACC-04@poc AC3: «Вийти» works from the keyboard — arrows reach it in the profile menu, Enter (a native button) presses it", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "DELETE /v1/session": SIGNED_OUT });
    renderAt("#/planning/budget", client);
    await spaceShown(TEST_SPACE.name);
    const profile = within(header()).getByRole("button", { name: /Меню профілю/ });
    profile.focus();
    act(() => {
      fireEvent.keyDown(profile, { key: "ArrowDown" });
    });
    const menu = screen.getByRole("menu", { name: "Меню профілю" });
    expect(document.activeElement?.textContent).toBe("Профіль");
    // Up from the first item wraps to the last.
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    const item = within(menu).getByRole("menuitem", { name: "Вийти" });
    expect(document.activeElement).toBe(item);
    // A native `<button type="button">` turns Enter and Space into a click in the browser; jsdom does not.
    act(() => item.click());
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(signOuts(calls)).toBe(1);
  });

  it.each<[string, Reply]>([
    ["a server error", problem(500, "INTERNAL")],
    ["no connection", "network"],
    ["a request refused as from another site", problem(403, "ORIGIN_NOT_ALLOWED")],
  ])(
    "ACC-04@poc AC3: when DELETE /v1/session fails (%s) the user stays signed in on the page and sees «Не вдалося вийти»",
    async (_what, reply) => {
      const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "DELETE /v1/session": reply });
      renderAt("#/planning/goals", client);
      await pressSignOut();

      const message = await screen.findByText("Не вдалося вийти. Спробуйте ще раз.");
      expect(message.closest('[role="status"]')).not.toBeNull();
      expect(signOuts(calls)).toBe(1);
      expect(window.location.hash).toBe("#/planning/goals");
      expect(heading()).not.toBe("Вхід");
      // Nothing of the session is forgotten and no other tab is told to leave: the server's session is still live.
      expect(localStorage.getItem(SIGNED_IN_KEY)).toBe("1");
      expect(localStorage.getItem(SESSION_END_KEY)).toBeNull();
    },
  );

  it("ACC-04@poc AC3: a second press while the first sign-out is on its way sends nothing more", async () => {
    let answer: (r: Reply) => void = () => {};
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "DELETE /v1/session": () => new Promise<Reply>((resolve) => (answer = resolve)),
    });
    renderAt("#/planning/budget", client);
    await pressSignOut();
    await waitFor(() => expect(signOuts(calls)).toBe(1));
    await pressSignOut();
    await act(async () => {
      await Promise.resolve();
    });
    expect(signOuts(calls)).toBe(1);
    answer(SIGNED_OUT);
    await waitFor(() => expect(heading()).toBe("Вхід"));
  });
});
