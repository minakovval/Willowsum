import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { resetAuthState } from "../auth/testing.tsx";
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
afterEach(() => vi.restoreAllMocks());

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
