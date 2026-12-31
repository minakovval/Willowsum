import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, problem, type Reply } from "../../auth/testing.tsx";
import { FileRow } from "./FileRow.tsx";
import { readingOf } from "./test/fixtures.ts";
import type { Reading } from "./readingApi.ts";

/** ENG-08@engine FR 2: the row of the file under its column names. Synthetic data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";

const NAMES = ["Ref", "Date", "Description", "Card amount", "Paid", "Cur", "Balance", "", "Code", "Town"];
const ROLES = [null, "date", "description", null, null, "currency", "balance", null, null, null];
const CELLS = ["R-1", "26.11.2026", "Teal Kettle", "-46.75", "-46.75", "EUR", "103267.02", "n1", "K", "Brim"];

const readingWith = (names: readonly (string | null)[] = NAMES): Reading => {
  const columns = names.map((header, column) => ({ column, header, role: ROLES[column] ?? null }));
  const variants = [3, 4].map((amount) => ({ answers: { tables: { "0": { roles: { amount } } } } }));
  return readingOf([{ field: "amount", variants }], { tables: [{ ...readingOf([]).tables[0]!, columns }] });
};

function show(reading: Reading | null, reply?: () => Reply, locale: Locale = "uk") {
  const header = reading?.tables[0]!.columns.map((c) => c.header ?? "") ?? NAMES;
  const { client } = fakeApi({
    [`GET /v1/import/batches/${BATCH}/files/${F1}/review/original`]:
      reply ??
      (() =>
        original(1, [
          { row: 1, cells: header },
          { row: 2, cells: CELLS },
        ])),
  });
  return render(
    <I18nProvider initialLocale={locale}>
      <AuthApiProvider value={client}>
        <FileRow batchId={BATCH} fileId={F1} row={2} reading={reading} asked={["0:amount"]} />
      </AuthApiProvider>
    </I18nProvider>,
  );
}

const original = (headerRow: number, rows: { row: number; cells: readonly string[] }[]): Reply => ({
  status: 200,
  body: { page: 1, pages: 1, headerRow, rows },
});
const headers = () => screen.getAllByRole("columnheader").map((h) => h.textContent);
const cells = () => screen.getAllByRole("cell").map((c) => c.textContent);

afterEach(cleanup);

describe("ENG-08@engine FR 2: the row of the file", () => {
  it("ENG-08@engine FR2: the file's own names over its cells; the asked columns are marked, not by colour alone", async () => {
    show(readingWith());
    const table = await screen.findByRole("table");
    expect(screen.getByRole("table", { name: /Рядок\s2\sфайлу/ })).toBe(table);
    expect(headers()).toEqual([
      "Date",
      "Description",
      "Card amount (про цю колонку питання)",
      "Paid (про цю колонку питання)",
      "Cur",
      "Balance",
    ]);
    expect(cells()).toEqual(["26.11.2026", "Teal Kettle", "-46.75", "-46.75", "EUR", "103267.02"]);
    const [date, , sum] = within(table).getAllByRole("cell");
    expect(sum!.className).toContain("imp-filerow-asked");
    expect(sum!.className).toContain("imp-filerow-sum");
    expect(date!.className).toBe("");
    expect(sum!.querySelector("bdi")).not.toBeNull();
  });

  it("ENG-08@engine FR2: «Показати весь рядок» says how many columns are left, shows them and folds back; en too", async () => {
    const user = userEvent.setup();
    show(readingWith());
    const more = await screen.findByRole("button", { name: "Показати весь рядок" });
    expect(screen.getByText("ще 4 колонки")).toBeTruthy();
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    expect(headers()).toHaveLength(10);
    expect(headers()).toContain("H · без назви");
    const less = screen.getByRole("button", { name: "Згорнути рядок" });
    expect(less.getAttribute("aria-expanded")).toBe("true");
    await user.click(less);
    expect(headers()).toHaveLength(6);
    cleanup();
    show(readingWith(NAMES.slice(0, 7)), undefined, "en");
    expect(await screen.findByText("1 more column")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show the whole row" })).toBeTruthy();
  });

  it("ENG-08@engine FR2: a file with no header shows the letters, no guessed names; nothing hidden, no link", async () => {
    show(readingWith(NAMES.slice(0, 6).map(() => null)));
    await screen.findByRole("table");
    expect(headers()[0]).toBe("A · без назви");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ENG-08@engine FR2: without the reading, or without the page of the names, one line with no names", async () => {
    for (const reading of [null, readingWith()]) {
      const replies = [original(60, [{ row: 2, cells: CELLS }]), problem(500, "INTERNAL")];
      const { container, unmount } = show(reading, () => replies.shift()!);
      expect(await screen.findByText("Teal Kettle")).toBeTruthy();
      expect(container.textContent).toMatch(/^У файлі: R-1 · 26\.11\.2026 · Teal Kettle/);
      expect(screen.queryByRole("table")).toBeNull();
      unmount();
    }
  });

  it("ENG-08@engine FR14: a read that fails or throws is said in the row's place, and another try reads again", async () => {
    const replies = [problem(500, "INTERNAL"), { status: 200, body: {} }];
    const { container } = show(
      readingWith(),
      () => replies.shift() ?? original(1, [{ row: 2, cells: CELLS }]),
    );
    const busy = () => container.querySelector('[aria-busy="true"]');
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(busy()).not.toBeNull();
      expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося показати рядок файлу.");
      fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    }
    expect(await screen.findByText("Teal Kettle")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ENG-08@engine FR2: a page read without the row says nothing", async () => {
    const { container } = show(readingWith(), () => original(1, []));
    await vi.waitFor(() => expect(container.textContent).toBe(""));
  });
});
