import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { SIGNED_IN_KEY } from "./auth/session.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "./auth/testing.tsx";
import { CHILDREN, resolveRoute, UNBUILT_PAGES } from "./routing/routes.ts";

/** Security review of #2362: the user's name in the header, the end of the session, the pages of unbuilt items. */
const profileOf = (name: string): Reply => ({
  status: 200,
  body: { name, email: "a@example.com", format: "uk-UA", timeZone: "Europe/Kyiv" },
});
const SESSION_OK: Reply = { status: 200, body: { name: "A", email: "a@example.com" } };
const header = () => document.querySelector<HTMLElement>(".ws-header")!;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const openMenu = () =>
  act(() =>
    within(header())
      .getByRole("button", { name: /Меню профілю/ })
      .click(),
  );

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  localStorage.setItem(SIGNED_IN_KEY, "1");
});

describe("security review #2362", () => {
  it("ACC-04@poc AC3, UX-09@ds FR 17: after «Вийти» the next session never shows the previous user's name", async () => {
    let user = "Перша Людина";
    let signedIn = true;
    let release: (r: Reply) => void = () => {};
    const { client } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "DELETE /v1/session": () => {
        signedIn = false;
        return { status: 200, body: { status: "signed-out" } };
      },
      "GET /v1/profile": () => {
        if (!signedIn) return problem(401, "UNAUTHENTICATED");
        return user === "Друга Людина"
          ? new Promise<Reply>((resolve) => (release = resolve))
          : profileOf(user);
      },
    });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(header().textContent).toContain("Перша Людина"));
    openMenu();
    act(() => screen.getByRole("menuitem", { name: "Вийти" }).click());
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(document.body.textContent).not.toContain("Перша Людина");

    user = "Друга Людина";
    signedIn = true;
    act(() => {
      window.location.hash = "#/planning/budget";
    });
    // While the second user's profile is on its way only the role stands there.
    await waitFor(() => expect(header()).not.toBeNull());
    expect(document.body.textContent).not.toContain("Перша Людина");
    await act(async () => release(profileOf(user)));
    await waitFor(() => expect(header().textContent).toContain("Друга Людина"));
    expect(document.body.textContent).not.toContain("Перша Людина");
  });

  it.each(["#/planning/budget", "#/settings/profile"])(
    "ACC-04@poc AC3, UX-09@ds FR 17: a name saved before «Вийти» and answered in the next session is not shown there: %s",
    async (next) => {
      let user = "Перша Людина";
      let release: (r: Reply) => void = () => {};
      const { client } = fakeApi({
        "GET /v1/session": SESSION_OK,
        "DELETE /v1/session": { status: 200, body: { status: "signed-out" } },
        "GET /v1/profile": () => profileOf(user),
        "PATCH /v1/profile": () => new Promise<Reply>((resolve) => (release = resolve)),
      });
      renderAt("#/settings/profile", client);
      await waitFor(() => expect(header().textContent).toContain("Перша Людина"));
      fireEvent.change(await screen.findByRole("textbox", { name: /^Ім’я/ }), {
        target: { value: "Перша Нова" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
      openMenu();
      act(() => screen.getByRole("menuitem", { name: "Вийти" }).click());
      await waitFor(() => expect(heading()).toBe("Вхід"));

      user = "Друга Людина";
      act(() => {
        window.location.hash = next;
      });
      await waitFor(() => expect(header()?.textContent).toContain("Друга Людина"));
      await act(async () => {
        release(profileOf("Перша Нова"));
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(header().textContent).toContain("Друга Людина");
      expect(document.body.textContent).not.toContain("Перша Нова");
    },
  );

  it("UX-09@ds FR 17–18: the names of the user and the space are text in the header and in its menu, never markup", async () => {
    const evil = '<img src=x onerror="window.__x=1">';
    const { client } = fakeApi({
      "GET /v1/profile": profileOf(evil),
      "GET /v1/space": { status: 200, body: { name: evil, dataRegion: "eu", reportingCurrency: "EUR" } },
    });
    renderAt("#/more/help", client);
    await waitFor(() => expect(header().querySelector(".ws-nav-profile-name")?.textContent).toContain(evil));
    openMenu();
    expect(screen.getByRole("menu").textContent).toContain(evil);
    expect(document.querySelector("img")).toBeNull();
  });

  it.each(UNBUILT_PAGES.map((p) => p.path))(
    "UX-09@ds FR 22: %s reads only what the shell reads",
    async (path) => {
      const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": profileOf("А") });
      renderAt(`#${path}`, client);
      await waitFor(() => expect(header().textContent).toContain("А · власник"));
      for (const c of calls) {
        expect(c.method, c.path).toBe("GET");
        expect(["/v1/space", "/v1/session", "/v1/profile"]).toContain(c.path);
      }
    },
  );

  it("UX-09@ds FR 22: an unknown id under the new addresses is «Не знайдено», and no unbuilt page takes a built address", () => {
    for (const p of UNBUILT_PAGES) {
      expect(resolveRoute(`${p.path}/x`).kind, p.path).toBe("notFound");
      expect(resolveRoute(`${p.path}x`).kind, p.path).toBe("notFound");
      expect(CHILDREN.map((c) => c.path)).not.toContain(p.path);
    }
    for (const path of [
      "/new",
      "/new/x",
      "/new/__proto__",
      "/profile",
      "/more/x",
      "/assets/constructor",
      "/home/x",
    ])
      expect(resolveRoute(path).kind, path).toBe("notFound");
  });
});
