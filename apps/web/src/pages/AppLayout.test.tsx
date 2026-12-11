import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { resetAuthState } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resolveRoute } from "../routing/routes.ts";
import { AppLayout } from "./AppLayout.tsx";

/** UX-09@PoC: the sections and pages the user layout builds (FR 6, FR 12). */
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
afterEach(() => vi.restoreAllMocks());

describe("UX-09@PoC section navigation", () => {
  it("UX-09@PoC FR 6: a section is a group label, not a link; the current page pressed again returns to its root and scrolls up", () => {
    window.location.hash = "#/planning/budget";
    layout("planning", "budget");
    expect(within(nav()).queryByRole("link", { name: "Гроші" })).toBeNull();
    expect(within(nav()).queryByRole("link", { name: "Планування" })).toBeNull();
    // The pages of both sections are listed; another section's page opens its own root.
    expect(within(nav()).getByRole("link", { name: "Рахунки" }).getAttribute("href")).toBe(
      "#/money/accounts",
    );
    expect(within(nav()).getByRole("link", { name: "Бюджет" }).getAttribute("href")).toBe(
      "#/planning/budget",
    );
    expect(window.scrollTo).not.toHaveBeenCalled();
    fireEvent.click(within(nav()).getByRole("link", { name: "Бюджет" }));
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("UX-09@PoC FR 12: no admin panel shell — the layout has no admin entry and no admin route exists", () => {
    layout("planning", "budget");
    expect(within(nav()).queryByRole("link", { name: /адмін|admin/i })).toBeNull();
    for (const path of ["/admin", "/admin/users", "/admin/dashboard"])
      expect(resolveRoute(path).kind).toBe("notFound");
  });
});
