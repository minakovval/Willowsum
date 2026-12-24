import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resolveRoute } from "../routing/routes.ts";
import { AppLayout } from "./AppLayout.tsx";

/** UX-09@poc: the sections and pages the user layout builds (FR 6, FR 12). */
const layout = (sectionId: "money" | "planning", pageId: string) =>
  render(
    <I18nProvider>
      <AppLayout sectionId={sectionId} pageId={pageId}>
        <h1>Сторінка</h1>
      </AppLayout>
    </I18nProvider>,
  );
const nav = () => screen.getByRole("navigation", { name: "Основна навігація" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UX-09@ds section navigation", () => {
  it("UX-09@ds FR 6: a section is a link to its first page, the row lists the current section's pages only; the current page pressed again returns to its root and scrolls up", () => {
    window.location.hash = "#/planning/budget";
    layout("planning", "budget");
    expect(within(nav()).getByRole("link", { name: "Гроші" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
    const planning = within(nav()).getByRole("link", { name: "Планування" });
    expect(planning.getAttribute("href")).toBe("#/planning/budget");
    expect(planning.getAttribute("aria-current")).toBe("true");
    const row = screen.getByRole("navigation", { name: "Планування" });
    expect(within(row).queryByRole("link", { name: "Рахунки" })).toBeNull();
    const budget = within(row).getByRole("link", { name: "Бюджет" });
    expect(budget.getAttribute("href")).toBe("#/planning/budget");
    expect(window.scrollTo).not.toHaveBeenCalled();
    fireEvent.click(budget);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("UX-09@poc FR 12: no admin panel shell — the layout has no admin entry and no admin route exists", () => {
    layout("planning", "budget");
    expect(within(nav()).queryByRole("link", { name: /адмін|admin/i })).toBeNull();
    for (const path of ["/admin", "/admin/users", "/admin/dashboard"])
      expect(resolveRoute(path).kind).toBe("notFound");
  });
});

describe("UX-09@ds the space block", () => {
  it("UX-09@ds FR 17: the name saved in «Профіль» is in the header at once", async () => {
    const profile = { name: "Олена Синтетична", email: "olena@example.test" };
    const api = fakeApi({
      "GET /v1/profile": { status: 200, body: profile },
      "PATCH /v1/profile": (c) => ({ status: 200, body: { ...profile, ...(c.body as object) } }),
    });
    renderAt("#/planning/budget", api.client);
    const header = () => document.querySelector("header.ws-header")!.textContent;
    await waitFor(() => expect(header()).toContain(profile.name));
    act(() => {
      window.location.hash = "#/settings/profile";
    });
    fireEvent.change(await screen.findByRole("textbox", { name: /^Ім’я/ }), {
      target: { value: "Марія Синтетична" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(header()).toContain("Марія Синтетична"));
  });
});

describe("UX-09@ds FR 17, ACC-05@poc FR 2: one profile read shared by the app's pages", () => {
  const person = (name: string): Reply => ({
    status: 200,
    body: { name, email: "olena@example.test", format: "uk-UA", timeZone: "Europe/Kyiv" },
  });
  const server = (initial = "Олена Синтетична") => {
    const state: { name: string; next: (() => Reply | Promise<Reply>) | null } = {
      name: initial,
      next: null,
    };
    const api = fakeApi({
      "GET /v1/session": person(initial),
      "DELETE /v1/session": { status: 200, body: { status: "signed-out" } },
      "GET /v1/profile": () => {
        const next = state.next;
        state.next = null;
        return next ? next() : person(state.name);
      },
      "PATCH /v1/profile": (c) => {
        state.name = (c.body as { name: string }).name;
        return person(state.name);
      },
    });
    const reads = () => api.calls.filter((c) => c.method === "GET" && c.path === "/v1/profile").length;
    return { ...api, state, reads };
  };
  const header = () => document.querySelector<HTMLElement>("header.ws-header")!;
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
  const go = async (hash: string) => {
    act(() => {
      window.location.hash = hash;
    });
    await settle();
  };
  const comeBack = async () => {
    act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
  };
  /** A reply held until the test releases it. */
  const held = () => {
    let release: (r: Reply) => void = () => {};
    const reply = new Promise<Reply>((resolve) => (release = resolve));
    return { reply: () => reply, release: (r: Reply) => act(async () => release(r)) };
  };

  it.each(["#/planning/budget", "#/settings", "#/settings/profile"])(
    "UX-09@ds FR 17: a full load of %s reads the profile once",
    async (hash) => {
      const api = server();
      renderAt(hash, api.client, { strict: true });
      await waitFor(() => expect(header().textContent).toContain("Олена Синтетична"));
      await settle();
      expect(api.reads()).toBe(1);
    },
  );

  it("UX-09@ds FR 17: a move between ordinary pages reads nothing and the name stands at once", async () => {
    const api = server();
    renderAt("#/planning/budget", api.client);
    await waitFor(() => expect(header().textContent).toContain("Олена Синтетична"));
    for (const hash of ["#/planning/goals", "#/money/transactions", "#/money/accounts", "#/more/help"]) {
      act(() => {
        window.location.hash = hash;
      });
      expect(header().textContent, hash).toContain("Олена Синтетична");
      await settle();
    }
    expect(api.reads()).toBe(1);
  });

  it.each(["#/settings", "#/settings/profile"])(
    "ACC-05@poc FR 2: opening %s reads the profile once, and the header takes the same answer",
    async (hash) => {
      const api = server();
      renderAt("#/planning/budget", api.client);
      await waitFor(() => expect(header().textContent).toContain("Олена Синтетична"));
      api.state.name = "Марія Синтетична";
      await go(hash);
      await waitFor(() => expect(header().textContent).toContain("Марія Синтетична"));
      expect(api.reads()).toBe(2);
    },
  );

  it.each(["#/planning/budget", "#/settings/profile"])(
    "ACC-05@poc AC1, FR 2: a return to the tab on %s reads once and shows the new name",
    async (hash) => {
      const api = server();
      renderAt(hash, api.client);
      await waitFor(() => expect(header().textContent).toContain("Олена Синтетична"));
      await settle();
      const before = api.reads();
      api.state.name = "Марія Синтетична";
      await comeBack();
      expect(header().textContent).toContain("Марія Синтетична");
      expect(api.reads()).toBe(before + 1);
    },
  );

  it("ACC-05@poc FR 2: a failed re-read keeps the name; a 401 leaves only the role", async () => {
    const api = server();
    renderAt("#/planning/budget", api.client);
    await waitFor(() => expect(header().textContent).toContain("Олена Синтетична"));
    api.state.next = () => problem(500, "INTERNAL");
    await comeBack();
    expect(header().textContent).toContain("Олена Синтетична");
    api.state.next = () => problem(401, "UNAUTHENTICATED");
    await comeBack();
    expect(header().textContent).not.toContain("Олена Синтетична");
  });

  it("UX-09@ds FR 17: a read sent before a save and answered after it does not bring the old name back", async () => {
    const api = server();
    renderAt("#/settings/profile", api.client);
    const field = await screen.findByRole("textbox", { name: /^Ім’я/ });
    await settle();
    const late = held();
    api.state.next = late.reply;
    await comeBack();
    fireEvent.change(field, { target: { value: "Марія Синтетична" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(header().textContent).toContain("Марія Синтетична"));
    await late.release(person("Олена Синтетична"));
    await settle();
    expect(header().textContent).toContain("Марія Синтетична");
  });

  it("ACC-04@poc AC3: a read of the ended session answered in the next one is dropped", async () => {
    const api = server("Перша Людина");
    renderAt("#/planning/budget", api.client);
    await waitFor(() => expect(header().textContent).toContain("Перша Людина"));
    const old = held();
    api.state.next = old.reply;
    await comeBack();
    act(() =>
      within(header())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    act(() => screen.getByRole("menuitem", { name: "Вийти" }).click());
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Вхід"));
    api.state.name = "Друга Людина";
    await go("#/planning/budget");
    await waitFor(() => expect(header().textContent).toContain("Друга Людина"));
    await old.release(person("Перша Людина"));
    await settle();
    expect(header().textContent).toContain("Друга Людина");
    expect(document.body.textContent).not.toContain("Перша Людина");
  });

  it("UX-09@ds FR 17: «Не знайдено» reads no profile and shows only the role", async () => {
    const api = server();
    renderAt("#/nowhere", api.client);
    await settle();
    await comeBack();
    expect(api.reads()).toBe(0);
    expect(header().textContent).toContain("власник");
    expect(header().textContent).not.toContain("Олена Синтетична");
  });
});
