import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { resetAuthState } from "../auth/testing.tsx";
import { hrefFor } from "../routing/useHashPath.ts";
import { GALLERY_TOKENS_PATH } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { AppLayout } from "./AppLayout.tsx";
import { ShellDemo } from "./ShellDemo.tsx";

/** CMP-69@ds: the gallery card of the top menu draws the real header and stays inside the gallery. */
const sample = (id: string) => within(document.querySelector<HTMLElement>(`[data-case="shell-${id}"]`)!);
const openMenu = (box: ReturnType<typeof within>, name: RegExp) => {
  fireEvent.click(box.getByRole("button", { name }));
  return screen.getByRole("menu");
};
const texts = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.querySelector(".ws-menu-label")!.textContent);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  window.location.hash = hrefFor(GALLERY_TOKENS_PATH);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CMP-69@ds the gallery card of the top menu", () => {
  it("UX-09@ds FR 6: shows the row of pages with the count, no row in «Головна», the role while the name is not loaded", () => {
    render(
      <I18nProvider>
        <ShellDemo />
      </I18nProvider>,
    );
    expect(sample("pages").getByRole("link", { name: /^Транзакції, 3/ })).toBeTruthy();
    expect(document.querySelectorAll(".gallery-shell .ws-header[data-scrolled]")).toHaveLength(1);
    expect(sample("noRow").getAllByRole("navigation")).toHaveLength(1);
    expect(sample("noName").getByRole("button", { name: "Дім, власник, Меню профілю" })).toBeTruthy();
    const names = screen.getAllByRole("navigation").map((n) => n.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
  });

  it("CMP-69@ds FR 6: no item signs out, opens «Нова транзакція», reads the API or leaves the gallery", () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    render(
      <I18nProvider>
        <ShellDemo />
      </I18nProvider>,
    );
    const here = hrefFor(GALLERY_TOKENS_PATH);
    const box = sample("pages");
    const links = () => screen.getAllByRole("link").concat(screen.queryAllByRole("menuitem"));
    for (const open of [/^Додати/, /Меню профілю$/]) {
      openMenu(box, open);
      for (const link of links().filter((l) => l.tagName === "A")) {
        expect(link.getAttribute("href")).toBe(here);
        // A framed page would resolve even a hash link elsewhere: the click is cancelled (a menu closes on the first).
        if (!link.isConnected) continue;
        expect(fireEvent.click(link)).toBe(false);
      }
    }
    fireEvent.click(within(openMenu(box, /^Додати/)).getByRole("menuitem", { name: "Транзакція" }));
    fireEvent.click(within(openMenu(box, /Меню профілю$/)).getByRole("menuitem", { name: "Вийти" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(here);
  });

  it("CMP-69@ds FR 6: its items are those of the app, and «/» and «N» still press the real header's buttons", () => {
    render(
      <I18nProvider>
        <AppLayout sectionId="money" pageId="transactions">
          <ShellDemo />
        </AppLayout>
      </I18nProvider>,
    );
    const real = within(document.querySelector<HTMLElement>(".ws-shell > .ws-header")!);
    for (const open of [/^Додати/, /Меню профілю$/]) {
      const inApp = texts(openMenu(real, open));
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      // The app has no names here: the space stands for its placeholder, the sample's is «Дім».
      const inCard = texts(openMenu(sample("pages"), open)).map((s) => s?.replace("Дім", "Мій простір"));
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      expect(inCard).toEqual(inApp);
    }
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { code: "Slash", key: "/" });
    expect(real.getByRole("button", { name: "Пошук" }).getAttribute("aria-expanded")).toBe("true");
    expect(sample("pages").getByRole("button", { name: "Пошук" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { code: "KeyN", key: "n" });
    expect(real.getByRole("button", { name: /^Додати/ }).getAttribute("aria-expanded")).toBe("true");
    expect(
      sample("pages")
        .getByRole("button", { name: /^Додати/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });
});
