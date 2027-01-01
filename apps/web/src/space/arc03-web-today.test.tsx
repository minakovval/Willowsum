import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, SUPPORT_ID, type Reply } from "../auth/testing.tsx";
import { spaceToday, WithSpaceToday } from "./today.tsx";

/**
 * ARC-03@poc FR 7 (web part, follow-up of #965): «сьогодні» on the web is the date in the zone of the caller's space
 * (`GET /v1/space` → `timeZone`), never Kyiv, UTC or the device. Two synthetic spaces near midnight UTC:
 * - America/Los_Angeles at 2026-12-01 00:30 UTC — still 2026-11-30 there; already 2026-12-01 in Kyiv and in UTC;
 * - Pacific/Kiritimati (UTC+14) at 2026-11-30 21:30 UTC — already 2026-12-01 there; still 2026-11-30 in Kyiv and UTC.
 * A Kyiv (or UTC) «сьогодні» lands on the other date, in the other month, in each case.
 */
const CASES = [
  { zone: "America/Los_Angeles", now: "2026-12-01T00:30:00Z", today: "2026-11-30", kyiv: "2026-12-01" },
  { zone: "Pacific/Kiritimati", now: "2026-11-30T21:30:00Z", today: "2026-12-01", kyiv: "2026-11-30" },
] as const;

const space = (timeZone: string): Reply => ({
  status: 200,
  body: { name: "Синтетичний простір", dataRegion: "eu", reportingCurrency: "EUR", timeZone },
});
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC = "9b0e7a6e-0000-4000-8000-000000000001";
const CAT = "c0000000-0000-4000-8000-000000000001";
const ACCOUNTS: Reply = {
  status: 200,
  body: {
    items: [
      {
        id: ACC,
        name: "Картка",
        kind: "card",
        group: "cash",
        status: "active",
        number: { last4: "4421", masked: "••4421" },
        currencies: [
          {
            currency: "EUR",
            amount: eur("1200.00"),
            approximate: false,
            equivalent: null,
            rateDate: null,
            restricted: false,
          },
        ],
      },
    ],
    nextCursor: null,
  },
};
const CATEGORIES: Reply = {
  status: 200,
  body: {
    groups: [
      {
        id: "g-subs",
        kind: "expense",
        name: "Підписки",
        renamed: false,
        systemKey: null,
        tone: "chart-cat-1",
        categories: [
          {
            id: CAT,
            groupId: "g-subs",
            systemKey: null,
            kind: "expense",
            name: "Стрімінг",
            renamed: false,
            hidden: false,
            transactionCount: 0,
          },
        ],
      },
    ],
  },
};
const PAYMENT = {
  id: "p0000000-0000-4000-8000-000000000001",
  name: "Синтетична підписка",
  type: "expense",
  frequency: "month",
  expectedAmount: eur("9.99"),
  anchorDate: "2026-08-15",
  nextDate: "2026-12-15",
  endDate: null,
  categoryId: CAT,
  accountId: ACC,
  merchantId: null,
  source: "manual",
  subscription: true,
  variable: false,
  createdOn: "2026-08-01",
  version: 1,
};

const GOAL = {
  achieved: false,
  canContribute: true,
  collected: eur("300.00"),
  contributedThisMonth: eur("0"),
  contributions: [],
  createdOn: "2026-07-14",
  emergencyMonths: null,
  forecastDate: "2027-06-15",
  id: "a0000000-0000-4000-8000-000000000001",
  name: "Синтетична ціль",
  overdue: false,
  overTarget: null,
  pace: eur("50.00"),
  part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("0") },
  progressPercent: "30",
  requiredMonthly: eur("40"),
  spends: [],
  target: eur("1000.00"),
  targetDate: "2027-07-01",
  template: "purchase",
  version: 1,
};

function api(timeZone: string, over: Parameters<typeof fakeApi>[0] = {}) {
  return fakeApi({
    "GET /v1/space": space(timeZone),
    "GET /v1/accounts": ACCOUNTS,
    "GET /v1/categories": CATEGORIES,
    "GET /v1/recurring/payments": { status: 200, body: { items: [PAYMENT] } },
    "GET /v1/recurring/proposals": { status: 200, body: { items: [], more: false, noCounterparty: false } },
    "GET /v1/goals": { status: 200, body: { goals: [GOAL] } },
    ...over,
  });
}

/** The day the open DS-08 calendar of a date field marks as today. */
async function markedToday(field: RegExp): Promise<string | null> {
  fireEvent.click(await screen.findByRole("textbox", { name: field }));
  const grid = await screen.findByRole("grid");
  return grid.querySelector("[data-today]")?.getAttribute("data-day") ?? null;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ARC-03@poc FR 7: the web's «сьогодні» is the date in the space's time zone", () => {
  it("ARC-03@poc FR 7: spaceToday turns one moment into each space's own date, not Kyiv's", () => {
    for (const c of CASES) {
      expect(spaceToday(c.zone, new Date(c.now)), c.zone).toBe(c.today);
      // The old fixed zone gives the other date: a Kyiv «сьогодні» cannot pass the screen tests below.
      expect(spaceToday("Europe/Kyiv", new Date(c.now)), c.zone).toBe(c.kyiv);
    }
    // Edges of the day in the zone itself, and a zone with a half-hour offset.
    expect(spaceToday("America/Los_Angeles", new Date("2026-12-01T07:59:59Z"))).toBe("2026-11-30");
    expect(spaceToday("America/Los_Angeles", new Date("2026-12-01T08:00:00Z"))).toBe("2026-12-01");
    expect(spaceToday("Asia/Kolkata", new Date("2026-11-30T18:29:59Z"))).toBe("2026-11-30");
    expect(spaceToday("Asia/Kolkata", new Date("2026-11-30T18:30:00Z"))).toBe("2026-12-01");
    expect(spaceToday("UTC", new Date("2026-11-30T23:59:59Z"))).toBe("2026-11-30");
  });

  for (const c of CASES) {
    it(`ARC-03@poc FR 7: «Регулярні платежі» in a space in ${c.zone} marks ${c.today} as today in its calendar`, async () => {
      vi.setSystemTime(new Date(c.now));
      renderAt("#/planning/recurring", api(c.zone).client);
      const grid = await screen.findByRole("grid", { name: "Календар" });
      expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe(c.today);
      expect(grid.querySelector(`[data-date='${c.kyiv}'][data-today]`)).toBeNull();
    });

    it(`ARC-03@poc FR 7: «Нова транзакція» in a space in ${c.zone} starts on ${c.today}, and «Сьогодні» is that day`, async () => {
      vi.setSystemTime(new Date(c.now));
      renderAt("#/money/transactions/new", api(c.zone).client);
      // The dialog's frame holds its loading state first; the form replaces it once the space's zone is known.
      const date = await screen.findByRole("textbox", { name: /^Дата/ });
      expect(screen.getByRole("dialog", { name: "Нова транзакція" }).contains(date)).toBe(true);
      expect(date.closest(".ws-date-frame")!.textContent).toContain("· сьогодні");
      expect(await markedToday(/^Дата/)).toBe(c.today);
    });

    it(`ARC-03@poc FR 7: «Нова ціль» in a space in ${c.zone} takes ${c.today} as today in its date field`, async () => {
      vi.setSystemTime(new Date(c.now));
      renderAt("#/planning/goals", api(c.zone).client);
      fireEvent.click(await screen.findByRole("button", { name: "Нова ціль" }));
      await screen.findByRole("dialog", { name: "Нова ціль" });
      expect(await markedToday(/^Дата/)).toBe(c.today);
    });
  }

  it("ARC-03@poc FR 7: a change of the space's zone in «Налаштування → Простір» moves «сьогодні» at once", async () => {
    const c = CASES[0];
    vi.setSystemTime(new Date(c.now));
    const fake = api(c.zone, {
      "PATCH /v1/space": space("Europe/Kyiv"),
    });
    renderAt("#/planning/recurring", fake.client);
    const grid = await screen.findByRole("grid", { name: "Календар" });
    expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe(c.today);
    const { publishSpace } = await import("./api.ts");
    act(() =>
      publishSpace(fake.client, {
        name: "Синтетичний простір",
        dataRegion: "eu",
        reportingCurrency: "EUR",
        timeZone: "Europe/Kyiv",
        idleTimeoutMinutes: 15,
      }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("grid", { name: "Календар" })
          .querySelector("[data-today]")
          ?.getAttribute("data-date"),
      ).toBe(c.kyiv),
    );
  });

  it("ARC-03@poc FR 7: until the space answers, the screen shows its loading state, not a date of another zone", async () => {
    const c = CASES[1];
    vi.setSystemTime(new Date(c.now));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const fake = fakeApi({
      "GET /v1/space": async () => (await gate, space(c.zone)),
      "GET /v1/accounts": ACCOUNTS,
      "GET /v1/categories": CATEGORIES,
      "GET /v1/recurring/payments": { status: 200, body: { items: [PAYMENT] } },
      "GET /v1/recurring/proposals": { status: 200, body: { items: [], more: false, noCounterparty: false } },
    });
    renderAt("#/planning/recurring", fake.client);
    await waitFor(() => expect(document.querySelector(".space-today-loading")).not.toBeNull());
    expect(screen.queryByRole("grid", { name: "Календар" })).toBeNull();
    expect(fake.calls.some((call) => call.path === "/v1/recurring/payments")).toBe(false);
    act(() => release());
    const grid = await screen.findByRole("grid", { name: "Календар" });
    expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe(c.today);
  });

  it("ARC-03@poc FR 7: a failed `GET /v1/space` shows the error state with its code; «Спробувати ще раз» asks again and shows the page", async () => {
    const c = CASES[0];
    vi.setSystemTime(new Date(c.now));
    let fail = true;
    const fake = fakeApi({
      "GET /v1/space": () => (fail ? problem(500, "INTERNAL") : space(c.zone)),
      "GET /v1/accounts": ACCOUNTS,
      "GET /v1/categories": CATEGORIES,
      "GET /v1/recurring/payments": { status: 200, body: { items: [PAYMENT] } },
      "GET /v1/recurring/proposals": { status: 200, body: { items: [], more: false, noCounterparty: false } },
    });
    renderAt("#/planning/recurring", fake.client);
    const error = await waitFor(() => {
      const found = document.querySelector("[data-state='error']");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(error.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(screen.queryByRole("grid", { name: "Календар" })).toBeNull();
    fail = false;
    fireEvent.click(within(error).getByRole("button", { name: "Спробувати ще раз" }));
    const grid = await screen.findByRole("grid", { name: "Календар" });
    expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe(c.today);
  });

  it("ARC-03@poc FR 7: with `household.space-settings` off (404) the pages take today in Europe/Kyiv, no error state", async () => {
    const c = CASES[0]; // 2026-12-01 00:30 UTC: Kyiv is already 2026-12-01
    vi.setSystemTime(new Date(c.now));
    const off = { "GET /v1/space": problem(404, "NOT_FOUND") };
    renderAt("#/planning/recurring", api(c.zone, off).client);
    const grid = await screen.findByRole("grid", { name: "Календар" });
    expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe(c.kyiv);
    expect(document.querySelector("[data-state='error']")).toBeNull();
    cleanup();
    resetAuthState();
    renderAt("#/money/transactions/new", api(c.zone, off).client);
    const date = await screen.findByRole("textbox", { name: /^Дата/ });
    expect(date.closest(".ws-date-frame")!.textContent).toContain("· сьогодні");
    expect(await markedToday(/^Дата/)).toBe(c.kyiv);
  });

  it("ARC-03@poc FR 7: with the function off the Budget page shows no error state", async () => {
    vi.setSystemTime(new Date(CASES[0].now));
    renderAt("#/planning/budget", api("UTC", { "GET /v1/space": problem(404, "NOT_FOUND") }).client);
    await waitFor(() => expect(document.querySelector(".space-today-loading")).toBeNull());
    // The gate of «сьогодні» shows nothing of its own; a block of the budget may still say what it could not load.
    expect(screen.queryByText("Не вдалося завантажити сторінку.")).toBeNull();
  });

  it("ARC-03@poc FR 7: a 500 of `GET /v1/space` still shows the error state", async () => {
    vi.setSystemTime(new Date(CASES[0].now));
    renderAt("#/planning/budget", api("UTC", { "GET /v1/space": problem(500, "INTERNAL") }).client);
    await waitFor(() => expect(document.querySelector("[data-state='error']")).not.toBeNull());
  });

  // Lead decision 2026-12-03 (docs/decisions/log/2026-12-03-arc03-web-space-today.md): a page that waits for its
  // «сьогодні» keeps its own heading in the loading and the error state (#994 e2e: «Порівняння» lost its h1).
  for (const route of [
    "#/planning/budget",
    "#/planning/budget/plan",
    "#/planning/budget/compare",
    "#/planning/budget/trend",
    "#/planning/budget/money-flow",
    "#/planning/goals",
    "#/planning/recurring",
  ]) {
    it(`ARC-03@poc FR 7: ${route} keeps its heading while the space is loading and when it fails`, async () => {
      vi.setSystemTime(new Date(CASES[0].now));
      const gate = new Promise<Reply>(() => undefined);
      renderAt(route, api("UTC", { "GET /v1/space": () => gate }).client);
      await waitFor(() => expect(document.querySelector(".space-today-loading")).not.toBeNull());
      expect(screen.getByRole("heading", { level: 1 }).textContent).not.toBe("");
      cleanup();
      resetAuthState();
      renderAt(route, api("UTC", { "GET /v1/space": problem(500, "INTERNAL") }).client);
      await waitFor(() => expect(document.querySelector("[data-state='error']")).not.toBeNull());
      expect(screen.getByRole("heading", { level: 1 }).textContent).not.toBe("");
    });
  }

  it("ARC-03@poc FR 7: a date given by the caller is used as is and the space is not asked", () => {
    const fake = fakeApi({});
    render(
      <AuthApiProvider value={fake.client}>
        <WithSpaceToday today="2026-07-04">{(today) => <p>{today}</p>}</WithSpaceToday>
      </AuthApiProvider>,
    );
    expect(screen.getByText("2026-07-04")).toBeTruthy();
    expect(fake.calls).toEqual([]);
  });
});
