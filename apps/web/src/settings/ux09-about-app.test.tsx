import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { BUILD_INFO } from "../buildInfo.ts";
import { fakeApi, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * UX-09@poc FR 15, AC7 (owner decision 2026-12-07, board RuleNav П-4, № 45): the build's version and commit live
 * only in «Налаштування → Про застосунок», with «Копіювати». Synthetic data.
 */
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openSettings() {
  const api = fakeApi({ "GET /v1/profile": { status: 200, body: PROFILE } });
  renderAt("#/settings", api.client);
  return screen.findByRole("region", { name: "Про застосунок" });
}

describe("UX-09@poc FR 15: «Налаштування → Про застосунок»", () => {
  it("UX-09@poc AC7: «Версія» and «Номер збірки» rows show the build and the page has no footer", async () => {
    const about = await openSettings();
    expect(within(about).getByText("Версія").nextElementSibling!.textContent).toBe(BUILD_INFO.version);
    expect(within(about).getByText("Номер збірки").nextElementSibling!.textContent).toBe(BUILD_INFO.commit);
    expect(document.querySelector("footer")).toBeNull();
  });

  it("UX-09@poc AC7 (#1477): the status region is in the page before any copy, empty, so the announcement is heard", async () => {
    const about = await openSettings();
    expect(within(about).getByRole("status").textContent).toBe("");
  });

  it("UX-09@poc AC7: «Копіювати» puts the version and the commit on the clipboard as one line and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const about = await openSettings();
    fireEvent.click(within(about).getByRole("button", { name: "Копіювати" }));
    expect(writeText).toHaveBeenCalledWith(
      `Версія ${BUILD_INFO.version} · номер збірки ${BUILD_INFO.commit}`,
    );
    await waitFor(() => expect(within(about).getByRole("status").textContent).toBe("Скопійовано"));
  });

  it("UX-09@poc AC7 (error state): a refused clipboard shows «Не вдалося скопіювати»", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const about = await openSettings();
    fireEvent.click(within(about).getByRole("button", { name: "Копіювати" }));
    await waitFor(() => expect(within(about).getByRole("status").textContent).toBe("Не вдалося скопіювати"));
  });
});

describe("BUD-14@main-flows: the sources of the data about places", () => {
  it("BUD-14@main-flows AC28: «Про застосунок» names where the data about places and cities come from", async () => {
    const about = await openSettings();
    expect(within(about).getByText("Дані про заклади й міста").nextElementSibling!.textContent).toBe(
      "Overture Maps Foundation, Foursquare OS Places, GeoNames (CC BY 4.0)",
    );
  });
});
