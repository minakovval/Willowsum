import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import { columnName, OriginalPane } from "./OriginalPane.tsx";

/**
 * IMP-08@poc FR 4, AC2, AC15 — the pane «оригінал» of the step «Перевірка розпізнавання» (S-171), part «UI of the pane»:
 * the grid of the file's cells from `GET …/files/{fileId}/review/original`, the pages «1 / N», the scale, the full screen,
 * the row open on the right marked in it and a row picked in it. The step itself (the layout beside the panel, the
 * question open on the right) is in `imp08b-review.test.tsx`. Synthetic cells only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "import.css"), "utf8");
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const FILE = "00000000-0000-4000-8000-0000000000f1";
const URL_PATH = `/v1/import/batches/${BATCH}/files/${FILE}/review/original`;

function page(n: number) {
  return {
    page: n,
    pages: 4,
    lines: 200,
    headerRow: n === 1 ? 1 : null,
    columns: 3,
    width: 5,
    rows: Array.from({ length: 50 }, (_, i) => {
      const row = (n - 1) * 50 + i + 1;
      return { row, cells: row === 1 ? ["Дата", "Опис", "Сума"] : ["01.03.2026", `SILPO ${row}`, "-38.10"] };
    }),
  };
}

function mount(
  over: Parameters<typeof fakeApi>[0] = {},
  props: Partial<Parameters<typeof OriginalPane>[0]> = {},
) {
  resetAuthState();
  const { client, calls } = fakeApi({
    [`GET ${URL_PATH}`]: (_c, u) => ({ status: 200, body: page(Number(u.searchParams.get("page") ?? "1")) }),
    ...over,
  });
  const picked: number[] = [];
  const view = render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={client}>
        <OriginalPane
          batchId={BATCH}
          fileId={FILE}
          selected={null}
          known={new Set([3, 9])}
          onPick={(r) => picked.push(r)}
          {...props}
        />
      </AuthApiProvider>
    </I18nProvider>,
  );
  return { ...view, calls, picked };
}

describe("IMP-08@poc FR 4, AC15 (UI of the pane): the original as a grid at 100 % with the pages «1 / N»", () => {
  it("IMP-08@poc FR 4: a table is a grid — column letters, row numbers, the cells as text; the header row is marked", async () => {
    mount();
    const grid = await screen.findByRole("table");
    expect(
      within(grid)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["", "A", "B", "C"]);
    const first = within(grid).getAllByRole("row")[1]!;
    expect(first.textContent).toBe("1ДатаОписСума");
    expect(first.hasAttribute("data-header")).toBe(true);
    expect(screen.getByText("Показано перші 3 колонок із 5.")).toBeTruthy();
    expect(columnName(25)).toBe("Z");
    expect(columnName(26)).toBe("AA");
  });

  it("IMP-08@poc AC15: it opens at 100 % on page «1 / 4» and the pages, the scale and the full screen are named controls", async () => {
    const { calls } = mount();
    await screen.findByRole("table");
    expect(screen.getByText("1 / 4")).toBeTruthy();
    expect(screen.getByText("100 %")).toBeTruthy();
    for (const name of [
      "Попередня сторінка",
      "Наступна сторінка",
      "Зменшити масштаб",
      "Збільшити масштаб",
      "Відкрити на весь екран",
    ])
      expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(calls.filter((c) => c.path === URL_PATH).map((c) => c.origin + c.path)).toHaveLength(1);
  });

  it("IMP-08@poc FR 4: the next page is read from the API and shown as «2 / 4»; the first page has no previous one", async () => {
    const { calls } = mount();
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Попередня сторінка" }));
    expect(screen.getByText("1 / 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Наступна сторінка" }));
    expect(await screen.findByText("2 / 4")).toBeTruthy();
    await screen.findByText("SILPO 51");
    expect(calls.map((c) => c.path === URL_PATH)).toContain(true);
  });

  it("IMP-08@poc FR 4: the scale goes 75, 100, 125, 150 % and the full screen opens and closes with Escape", async () => {
    const { container } = mount();
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Збільшити масштаб" }));
    expect(screen.getByText("125 %")).toBeTruthy();
    expect(screen.getByRole("table").getAttribute("style")).toContain("font-size: 125%");
    fireEvent.click(screen.getByRole("button", { name: "Зменшити масштаб" }));
    fireEvent.click(screen.getByRole("button", { name: "Зменшити масштаб" }));
    expect(screen.getByText("75 %")).toBeTruthy();
    const pane = container.querySelector(".imp-orig")!;
    fireEvent.click(screen.getByRole("button", { name: "Відкрити на весь екран" }));
    expect(pane.hasAttribute("data-full")).toBe(true);
    fireEvent.keyDown(pane, { key: "Escape" });
    expect(pane.hasAttribute("data-full")).toBe(false);
  });

  it("IMP-08@poc AC15: from 1280 px the original takes all but a right panel of 400 px, the grid scrolls inside the pane and never the page", () => {
    expect(css).toMatch(
      /@media \(min-width: 1100px\) \{\s*\.imp-review-body \{\s*grid-template-columns: minmax\(0, 1fr\) 400px;/,
    );
    expect(css).toMatch(/\.imp-orig-scroll \{[^}]*overflow: auto;/);
    expect(css).toMatch(/\.imp-orig \{[^}]*min-width: 0;/);
  });
});

describe("DS-14@accounts FR 12: the opened original beside the questions", () => {
  it("DS-14@accounts FR 12: a tall original ends above the pinned action bar, not under it", () => {
    // The pane is pinned below the header of the shell (DS-14@ds) and above the action bar.
    expect(css).toMatch(
      /\.imp-q-original \{[^}]*max-height: calc\(\s*100vh - var\(--ws-shell-sticky-top\) - var\(--ws-space-4\) - var\(--ws-action-bar-height\)\s*\);/,
    );
  });
});

describe("IMP-08@poc AC2 (UI of the pane): the row open on the right is marked in the original, and the other way", () => {
  it("IMP-08@poc AC2: the selected row is marked with a bar and aria-current, not by colour alone; its page is the one shown", async () => {
    mount({}, { selected: 3 });
    const row = (await screen.findByText("SILPO 3")).closest("tr")!;
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.hasAttribute("data-selected")).toBe(true);
    expect(css).toMatch(/\.imp-orig-grid tr\[data-selected\] th \{[^}]*box-shadow: inset 3px 0 0/);
  });

  it("IMP-08@poc AC2: a row on another page brings its page", async () => {
    const { calls } = mount({}, { selected: 120 });
    await screen.findByText("SILPO 120");
    expect(screen.getByText("3 / 4")).toBeTruthy();
    expect(calls.some((c) => c.path === URL_PATH)).toBe(true);
  });

  it("IMP-08@poc AC2: a row the review lists can be picked in the original; one it does not list has no button", async () => {
    const { picked } = mount();
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("radio", { name: "Рядок 9: показати у переліку" }));
    expect(picked).toEqual([9]);
    expect(screen.queryByRole("radio", { name: "Рядок 4: показати у переліку" })).toBeNull();
  });
});

describe("IMP-08@poc FR 16 (UI of the pane): loading, error and empty states of the pane", () => {
  it("IMP-08@poc FR 16: while the page is read the pane shows a skeleton; a refusal shows its code and a retry that reads again", async () => {
    let fail = true;
    const { calls } = mount({
      [`GET ${URL_PATH}`]: () =>
        fail
          ? { status: 500, body: { code: "INTERNAL", title: "x", status: 500 } }
          : { status: 200, body: page(1) },
    });
    expect(screen.getByRole("status", { name: "Завантажуємо оригінал…" })).toBeTruthy();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося показати оригінал файлу.");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /Спробувати ще раз/ }));
    await screen.findByRole("table");
    expect(calls.filter((c) => c.path === URL_PATH)).toHaveLength(2);
  });

  it("IMP-08@poc FR 16: a file without rows says so", async () => {
    mount({
      [`GET ${URL_PATH}`]: () => ({
        status: 200,
        body: { page: 1, pages: 1, lines: 0, headerRow: null, columns: 0, width: 0, rows: [] },
      }),
    });
    expect(await screen.findByText("У файлі немає рядків.")).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 16 (UI of the pane): the cells of the original are isolated for bidirectional text", () => {
  it("IMP-08@main-flows FR 16: every cell of the original is wrapped in a bdi, so an Arabic cell does not reorder the cells beside it", async () => {
    const arabic = "مقهى الصنوبر";
    const { client } = fakeApi({
      [`GET ${URL_PATH}`]: () => ({
        status: 200,
        body: { ...page(1), rows: [{ row: 1, cells: [arabic, "-12.50", "EUR"] }] },
      }),
    });
    resetAuthState();
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={client}>
          <OriginalPane batchId={BATCH} fileId={FILE} selected={null} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const cell = await screen.findByText(arabic);
    expect(cell.tagName).toBe("BDI");
    expect(cell.parentElement?.tagName).toBe("TD");
    expect(within(cell.closest("tr")!).getByText("-12.50").tagName).toBe("BDI");
  });
});
