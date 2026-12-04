import { cleanup, render, screen } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import { GoalsPage } from "./GoalsPage.tsx";

/**
 * CMP-23@PoC AC1 (poc-wave-3.md №24): the empty state of «Цілі». The title was settled in step 0 (#948,
 * docs/decisions/log/2026-12-03-sp0-design-requirements.md): «Додайте першу ціль», the catalog text
 * `planning.goals.empty.title`. Today is 2026-11-02; the space has no goals.
 */
const noGoals = () =>
  fakeApi({
    "GET /v1/goals": { status: 200, body: { goals: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
  }).client;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  window.location.hash = "#/planning/goals";
});
afterEach(cleanup);

describe("CMP-23@PoC EmptyState on «Цілі»", () => {
  it("CMP-23@PoC AC1: without goals «Цілі» shows the empty-state title «Додайте першу ціль» as an h2 under the page h1 (#948)", async () => {
    render(
      <AuthApiProvider value={noGoals()}>
        <GoalsPage today="2026-11-02" />
      </AuthApiProvider>,
    );
    const title = await screen.findByRole("heading", { level: 2, name: "Додайте першу ціль" });
    expect(title.tagName).toBe("H2");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Цілі"]);
    // The title names the empty-state region (PlanEmpty), so a screen reader announces the region by it.
    expect(screen.getByRole("region", { name: "Додайте першу ціль" }).contains(title)).toBe(true);
  });
});
