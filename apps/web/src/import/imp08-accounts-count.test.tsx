import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * The step «Рахунки»: the count and period of a row (IMP-08@main-flows FR 6) and the balance for today with its name and
 * the note where the offered one came from (FR 8). Synthetic batches only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const at = `#${importPath(BATCH, "accounts")}`;
const SUGGESTED = { amount: "1500.00", currency: "UAH", source: "statement", date: "2025-11-20" };

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};

const row = (name: string, count: number | null, over: Record<string, unknown> = {}, file = F1) => ({
  parts: [{ fileId: file, key: null }],
  name,
  source: "statement",
  currency: "UAH",
  currencies: ["UAH"],
  period: { from: "2023-01-10", to: "2025-11-20" },
  rowCount: count,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
  ...over,
});

const api = (rows: unknown[]) =>
  fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
  });

const open = async (rows: unknown[]) => {
  const s = api(rows);
  renderAt(at, s.client);
  await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
  return s;
};
const dataRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);
const countCell = (i: number) => within(dataRows()[i]!).getAllByRole("cell")[1]!;
const group = (name: string, currency = "UAH") =>
  screen.getByRole("group", { name: `Залишок на сьогодні, ${currency}, для рахунку ${name}` });
const field = (name: string, currency = "UAH") =>
  within(group(name, currency)).getByRole("textbox") as HTMLInputElement;
const description = (input: HTMLElement) =>
  (input.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows FR 6: the count and the period of a row", () => {
  it("IMP-08@main-flows FR 6: the rows of statements are ordered by their count, an unknown one last", async () => {
    await open([row("Малий", 3), row("Невідомий", null, {}, F2), row("Великий", 120, {}, "f3")]);
    expect(
      dataRows().map((r) => within(r).getAllByRole("cell")[0]!.querySelector("strong")!.textContent),
    ).toEqual(["Великий", "Малий", "Невідомий"]);
  });

  it("IMP-08@main-flows FR 6: an unknown count is «—», read as «кількість невідома», and an unknown period shows nothing", async () => {
    await open([row("Готівка", null, { period: null })]);
    const cell = countCell(0);
    expect(within(cell).getByText("—").getAttribute("aria-hidden")).toBe("true");
    expect(within(cell).getByText("кількість невідома").className).toBe("ws-visually-hidden");
    expect(cell.textContent).toBe("—кількість невідома");
  });

  it("IMP-08@main-flows FR 6: a period of one day is printed once, not as «X – X»", async () => {
    await open([row("Готівка", 2, { period: { from: "2025-11-20", to: "2025-11-20" } })]);
    expect(countCell(0).textContent).toMatch(/^220\sлист\.\s2025\sр\.$/);
  });
});

describe("IMP-08@main-flows FR 8: the balance for today on «Рахунки»", () => {
  it("IMP-08@main-flows FR 8: the field has a visible label «Залишок на сьогодні» and no placeholder; the group names the account", async () => {
    await open([row("Готівка", 2)]);
    const input = field("Готівка");
    expect(within(group("Готівка")).getByRole("textbox", { name: "Залишок на сьогодні" })).toBe(input);
    expect(within(group("Готівка")).getByText("Залишок на сьогодні").className).toBe("ws-field-label");
    expect(input.getAttribute("placeholder")).toBeNull();
  });

  it("IMP-08@main-flows FR 8: an account of several currencies labels each field with its currency", async () => {
    await open([row("Мультивалютний", 2, { currencies: ["EUR", "UAH"] })]);
    for (const cur of ["EUR", "UAH"])
      expect(
        within(group("Мультивалютний", cur)).getByRole("textbox", { name: `Залишок на сьогодні, ${cur}` }),
      ).toBeTruthy();
  });

  it("IMP-08@main-flows FR 8: where the offered balance came from is under its field and describes it, until the value changes", async () => {
    await open([row("Моно", 2, { suggestedBalance: SUGGESTED, currencies: ["UAH", "USD"] })]);
    const input = field("Моно");
    expect(description(input)).toMatch(/З виписки, на 20\sлист\./);
    const note = screen.getByText(/^З виписки, на/);
    expect(note.className).toBe("ws-field-hint");
    expect(input.closest(".ws-field")!.contains(note)).toBe(true);
    expect(description(field("Моно", "USD"))).not.toMatch(/виписки/);
    expect(screen.getAllByText(/З виписки, на/)).toHaveLength(1);

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "7" } });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByText(/З виписки, на/)).toBeNull());
    expect(description(input)).not.toMatch(/виписки/);
  });

  it("IMP-08@main-flows FR 8: on a joined row the same note stands under the field, not among the row's facts", async () => {
    await open([
      row("Разом", 8, {
        parts: [
          { fileId: F1, key: null },
          { fileId: F2, key: null },
        ],
        suggestedBalance: SUGGESTED,
        joined: { status: "proven", reasons: [], gaps: [] },
      }),
    ]);
    const input = field("Разом");
    expect(description(input)).toMatch(/Залишок із виписки, на/);
    expect(input.closest(".ws-field")!.textContent).toContain("Залишок із виписки, на");
    expect(within(dataRows()[0]!).getAllByRole("cell")[0]!.textContent).not.toContain("Залишок із виписки");
  });

  it("IMP-08@main-flows FR 8: a balance left empty raises no error and no question", async () => {
    await open([row("Готівка", 2)]);
    const input = field("Готівка");
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
  });
});
