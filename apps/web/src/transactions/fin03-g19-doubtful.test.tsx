import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState, type Reply } from "../auth/testing.tsx";
import { DoubtfulPairs } from "./DoubtfulPairs.tsx";

/**
 * G19 (FIN-03@main-flows FR 5, AC3, AC4): the doubtful pairs «Можливий дубль» at the top of «До розбору», with
 * «Об'єднати» and «Не дубль» on the merged G5 server part. The fake API answers as the server does. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const eur = (amount: string) => ({ amount, currency: "EUR" });

const pair = (over: Record<string, unknown> = {}) => ({
  first: { transactionId: A, accountId: ACC, amount: eur("-9.99"), date: "2025-10-05" },
  second: { transactionId: B, accountId: ACC, amount: eur("-10.99"), date: "2025-10-05" },
  reason: "amount",
  amountDifference: eur("1.00"),
  ...over,
});

function space(over: Record<string, Reply | (() => Reply)> = {}, pairs = [pair()]) {
  const open = { items: [...pairs] };
  const api = fakeApi({
    "GET /v1/duplicate-proposals": () => ({
      status: 200,
      body: { count: open.items.length, items: open.items, more: false },
    }),
    "GET /v1/accounts": {
      status: 200,
      body: { items: [{ id: ACC, name: "Поточний", number: { last4: "4417" } }], nextCursor: null },
    },
    [`POST /v1/transactions/${A}/not-duplicate`]: () => {
      open.items.length = 0;
      return { status: 200, body: {} };
    },
    [`POST /v1/transactions/${A}/merge`]: () => {
      open.items.length = 0;
      return { status: 200, body: {} };
    },
    ...over,
  });
  return api;
}

const show = (api: ReturnType<typeof fakeApi>, locale: "uk" | "en" = "uk") =>
  render(
    <I18nProvider initialLocale={locale}>
      <AuthApiProvider value={api.client}>
        <DoubtfulPairs />
      </AuthApiProvider>
    </I18nProvider>,
  );
const posts = (api: ReturnType<typeof fakeApi>, tail: string) =>
  api.calls.filter((c) => c.method === "POST" && c.path.endsWith(tail));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("FIN-03@main-flows FR 5: «Можливий дубль» pairs in «До розбору»", () => {
  it("FIN-03@main-flows AC3: Spotify −9,99 € and −10,99 € show as «Можливий дубль» with the difference; «Не дубль» sends the pair and the pair leaves", async () => {
    const api = space();
    show(api);
    const card = await screen.findByRole("row", { name: "Можливий дубль" });
    expect(plain(card.textContent)).toContain("−9,99 €");
    expect(plain(card.textContent)).toContain("−10,99 €");
    expect(plain(card.textContent)).toContain("Різниця в сумі 1,00 €");
    expect(screen.getByRole("heading", { name: "Можливі дублі · 1" })).toBeTruthy();
    await act(async () =>
      within(card)
        .getByRole("button", { name: /^Не дубль:/ })
        .click(),
    );
    expect(posts(api, "/not-duplicate")[0]?.body).toEqual({ counterpartId: B });
    await waitFor(() => expect(screen.queryByRole("row")).toBeNull());
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("FIN-03@main-flows AC4: «Об'єднати» merges the second into the first and the pair leaves the list", async () => {
    const api = space();
    show(api);
    const card = await screen.findByRole("row", { name: "Можливий дубль" });
    await act(async () =>
      within(card)
        .getByRole("button", { name: /^Об’єднати:/ })
        .click(),
    );
    expect(posts(api, "/merge")[0]?.body).toEqual({ duplicateId: B });
    await waitFor(() => expect(screen.queryByRole("row")).toBeNull());
  });

  it("FIN-03@main-flows FR 5: a refused decision says why and keeps the pair; no pairs, or a list that cannot be read, show nothing", async () => {
    const refused = space({
      [`POST /v1/transactions/${A}/merge`]: {
        status: 409,
        body: { type: "about:blank", title: "x", status: 409, code: "TRANSACTION_IN_TRANSFER" },
      },
    });
    show(refused);
    const card = await screen.findByRole("row", { name: "Можливий дубль" });
    await act(async () =>
      within(card)
        .getByRole("button", { name: /^Об’єднати:/ })
        .click(),
    );
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("row", { name: "Можливий дубль" })).toBeTruthy();
    cleanup();
    const none = space({}, []);
    const { container } = show(none);
    await waitFor(() => expect(none.calls.some((c) => c.path === "/v1/accounts")).toBe(true));
    expect(container.textContent).toBe("");
    cleanup();
    const broken = space({ "GET /v1/duplicate-proposals": { status: 500, body: {} } });
    const again = show(broken);
    await waitFor(() => expect(broken.calls.some((c) => c.path === "/v1/duplicate-proposals")).toBe(true));
    expect(again.container.textContent).toBe("");
  });

  it("FIN-03@main-flows FR 5: both sides of a pair show their text, the description or else the counterparty, so two like pairs are told apart", async () => {
    const api = space({}, [
      pair({
        first: {
          transactionId: A,
          accountId: ACC,
          amount: eur("-9.99"),
          date: "2025-10-05",
          counterparty: null,
          description: "Spotify (таблиця)",
        },
        second: {
          transactionId: B,
          accountId: ACC,
          amount: eur("-10.99"),
          date: "2025-10-05",
          counterparty: "SPOTIFY AB",
          description: null,
        },
      }),
    ]);
    show(api);
    const card = await screen.findByRole("row", { name: "Можливий дубль" });
    expect(within(card).getByText("Spotify (таблиця)")).toBeTruthy();
    expect(within(card).getByText("SPOTIFY AB")).toBeTruthy();
  });

  it("FIN-03@main-flows FR 5: an item without both sides is left out and does not break the list", async () => {
    const api = space({}, [{ reason: "amount" } as unknown as ReturnType<typeof pair>]);
    show(api);
    await waitFor(() => expect(api.calls.some((c) => c.path === "/v1/accounts")).toBe(true));
    expect(screen.queryByRole("row")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("FIN-03@main-flows FR 5: the texts exist in English", async () => {
    show(space(), "en");
    const card = await screen.findByRole("row", { name: "Possible duplicate" });
    expect(within(card).getByRole("button", { name: /^Not a duplicate:/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /^Merge:/ })).toBeTruthy();
  });
});

describe("FIN-03@main-flows FR 5, AC19: one list to compare, what differs is marked and said", () => {
  const C = "00000000-0000-4000-8000-0000000000c1";
  const D = "00000000-0000-4000-8000-0000000000d1";
  const OTHER = "00000000-0000-4000-8000-000000000002";
  const side = (transactionId: string, date: string, description: string, amount = "-85", account = ACC) => ({
    transactionId,
    accountId: account,
    amount: eur(amount),
    date,
    description,
  });
  const like = (first: string, second: string, over: Record<string, unknown> = {}) => ({
    first: side(first, "2025-11-03", "Кав'ярня «Ранок»"),
    second: side(second, "2025-11-04", "Кав'ярня «Ранок»"),
    ...over,
  });
  const marks = (row: HTMLElement) => [...row.querySelectorAll("mark")].map((m) => plain(m.textContent));
  const rows = async () => await screen.findAllByRole("row", { name: "Можливий дубль" });

  it("FIN-03@main-flows AC19: only the dates that differ are marked; the intro names the one account and says the sums are the same", async () => {
    show(space({}, [like(A, B) as never]));
    const [row] = await rows();
    expect(marks(row!)).toEqual(["3 лист. 2025 р.", "4 лист. 2025 р."]);
    expect(plain(row!.textContent)).toContain("Різниця 1 день");
    expect(plain(row!.textContent)).not.toContain("Назви різні");
    expect(plain(row!.textContent)).not.toContain("Поточний");
    expect(
      screen.getByText(
        "Поточний ··4417. У кожній парі рахунок і сума однакові, а дати близькі. Кольором виділено те, чим вони відрізняються.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Перша транзакція",
      "Друга транзакція",
      "Сума",
      "Чому тут",
      "Дії",
    ]);
  });

  it("FIN-03@main-flows AC19: on the same day the dates are not marked and different names are; such pairs go last", async () => {
    show(
      space({}, [
        {
          first: side(A, "2025-11-03", "Аптека «Липа»"),
          second: side(B, "2025-11-03", "Книгарня «Сова»"),
        } as never,
        like(C, D) as never,
      ]),
    );
    const [first, last] = await rows();
    expect(plain(first!.textContent)).toContain("Кав'ярня «Ранок»");
    expect(marks(last!)).toEqual(["Аптека «Липа»", "Книгарня «Сова»"]);
    expect(plain(last!.textContent)).toContain("Той самий день");
    expect(plain(last!.textContent)).toContain("Назви різні");
  });

  it("FIN-03@main-flows AC19: different sums show both, marked; several accounts are named in the rows, not in the intro", async () => {
    show(
      space({}, [
        like(A, B, {
          second: side(B, "2025-11-05", "Кав'ярня «Ранок»", "-86"),
          reason: "refund",
          amountDifference: eur("1.00"),
        }) as never,
        like(C, D, {
          first: side(C, "2025-11-03", "Тренажерний зал", "-85", OTHER),
          second: side(D, "2025-11-08", "Тренажерний зал", "-85", OTHER),
          reason: "date",
        }) as never,
      ]),
    );
    const [sums, far] = await rows();
    expect(marks(sums!).filter((m) => m.includes("€"))).toEqual(["−85,00 €", "−86,00 €"]);
    // Each sum is in the cell of its own transaction; the «Сума» column says only that they differ.
    const cells = within(sums!)
      .getAllByRole("cell")
      .map((c) => plain(c.textContent));
    expect(cells[0]).toContain("−85,00 €");
    expect(cells[0]).not.toContain("−86,00 €");
    expect(cells[1]).toContain("−86,00 €");
    expect(cells[2]).toBe("Різні");
    expect(plain(sums!.textContent)).toContain("Різниця 2 дні");
    expect(plain(sums!.textContent)).toContain("Різниця в сумі 1,00 €");
    expect(plain(sums!.textContent)).toContain("Схоже на повернення");
    expect(plain(sums!.textContent)).toContain("Поточний ··4417");
    expect(plain(far!.textContent)).toContain("Різниця 5 днів");
    expect(marks(far!).filter((m) => m.includes("€"))).toEqual([]);
    expect(
      screen.getByText("У кожній парі рахунок однаковий. Кольором виділено те, чим вони відрізняються."),
    ).toBeTruthy();
  });

  it("FIN-03@main-flows FR 5: a refused decision shows in its own row; the buttons' names tell the rows apart; focus moves to the next row", async () => {
    const open = {
      items: [
        like(A, B),
        like(C, D, {
          first: side(C, "2025-11-10", "Міський трамвай"),
          second: side(D, "2025-11-10", "Міський трамвай"),
        }),
      ],
    };
    const api = space({
      "GET /v1/duplicate-proposals": () => ({
        status: 200,
        body: { count: open.items.length, items: open.items, more: false },
      }),
      [`POST /v1/transactions/${C}/merge`]: {
        status: 409,
        body: { type: "about:blank", title: "x", status: 409, code: "TRANSACTION_IN_TRANSFER" },
      },
      [`POST /v1/transactions/${A}/not-duplicate`]: () => {
        open.items.shift();
        return { status: 200, body: {} };
      },
    });
    show(api);
    const [first, second] = await rows();
    const names = screen
      .getAllByRole("button", { name: /^Об’єднати:/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(2);
    await act(async () =>
      within(second!)
        .getByRole("button", { name: /^Об’єднати:/ })
        .click(),
    );
    expect(within(second!).getByRole("alert")).toBeTruthy();
    expect(within(first!).queryByRole("alert")).toBeNull();
    await act(async () =>
      within(first!)
        .getByRole("button", { name: /^Не дубль:/ })
        .click(),
    );
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    await waitFor(() => expect(document.activeElement?.closest("tr")).toBe(second));
  });

  it("FIN-03@main-flows AC19: names that differ only in spaces are the same name", async () => {
    show(
      space({}, [
        like(A, B, {
          first: side(A, "2025-11-03", "  ATB   MARKET "),
          second: side(B, "2025-11-04", "ATB MARKET"),
        }) as never,
      ]),
    );
    const [row] = await rows();
    expect(marks(row!)).toEqual(["3 лист. 2025 р.", "4 лист. 2025 р."]);
    expect(plain(row!.textContent)).not.toContain("Назви різні");
  });

  it.each(["TRANSACTION_IN_TRANSFER", "VERSION_CONFLICT", "NOT_FOUND"])(
    "FIN-03@main-flows FR 5: %s asks to refresh the list — «Оновити список» reads it again",
    async (code) => {
      const api = space({
        [`POST /v1/transactions/${A}/merge`]: {
          status: 409,
          body: { type: "about:blank", title: "x", status: 409, code },
        },
      });
      show(api);
      const row = await screen.findByRole("row", { name: "Можливий дубль" });
      await act(async () =>
        within(row)
          .getByRole("button", { name: /^Об’єднати:/ })
          .click(),
      );
      expect(within(row).getByRole("alert").querySelector("svg")).toBeTruthy();
      const reads = () => api.calls.filter((c) => c.path === "/v1/duplicate-proposals").length;
      expect(reads()).toBe(1);
      await act(async () => within(row).getByRole("button", { name: "Оновити список" }).click());
      await waitFor(() => expect(reads()).toBe(2));
      expect(within(row).queryByRole("alert")).toBeNull();
      expect(document.activeElement?.closest("tr")).toBe(row);
    },
  );

  it("FIN-03@main-flows FR 5: another error of a row has no «Оновити список»", async () => {
    show(space({ [`POST /v1/transactions/${A}/merge`]: { status: 500, body: {} } }));
    const row = await screen.findByRole("row", { name: "Можливий дубль" });
    await act(async () =>
      within(row)
        .getByRole("button", { name: /^Об’єднати:/ })
        .click(),
    );
    expect(within(row).getByRole("alert")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Оновити список" })).toBeNull();
  });

  it("FIN-03@main-flows AC19: the words of a pair exist in English", async () => {
    show(space({}, [like(A, B) as never]), "en");
    const row = await screen.findByRole("row", { name: "Possible duplicate" });
    expect(row.textContent).toContain("day apart");
    expect(screen.getByRole("columnheader", { name: "Why here" })).toBeTruthy();
  });
});

describe("FIN-03@main-flows FR 5: a pair identical in date, name and amount says where each record came from", () => {
  type Origin = { kind: "manual" } | { kind: "file"; fileName: string; row: number };
  const file = (fileName: string, row: number): Origin => ({ kind: "file", fileName, row });
  const manual: Origin = { kind: "manual" };
  const side = (transactionId: string, origin: Origin | undefined, date = "2025-11-03") => ({
    transactionId,
    accountId: ACC,
    amount: eur("-85"),
    date,
    description: "Кав'ярня «Ранок»",
    ...(origin ? { origin } : {}),
  });
  const open = async (
    first: Origin | undefined,
    second: Origin | undefined,
    locale: "uk" | "en" = "uk",
    date = "2025-11-03",
    sameFile?: boolean,
  ) => {
    const item = {
      first: side(A, first),
      second: side(B, second, date),
      ...(sameFile === undefined ? {} : { sameFile }),
    };
    show(space({}, [item as never]), locale);
    const row = await screen.findByRole("row", {
      name: locale === "uk" ? "Можливий дубль" : "Possible duplicate",
    });
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => plain(c.textContent));
    const marks = [...row.querySelectorAll("mark")].map((m) => plain(m.textContent));
    return { row, cells, marks, why: cells[3]! };
  };

  it("FIN-03@main-flows FR 5: two files, different names and rows — the name and the row are marked in both cells", async () => {
    const { cells, marks, why } = await open(
      file("monobank-lystopad.csv", 12),
      file("monobank-hruden.csv", 3),
    );
    expect(cells[0]).toContain("Файл monobank-lystopad.csv, рядок 12");
    expect(cells[1]).toContain("Файл monobank-hruden.csv, рядок 3");
    expect(marks).toEqual(["monobank-lystopad.csv", "рядок 12", "monobank-hruden.csv", "рядок 3"]);
    expect(why).toContain("З різних файлів");
  });

  it("FIN-03@main-flows FR 5: two files, different names, the same row — only the names are marked", async () => {
    const { marks } = await open(file("monobank-lystopad.csv", 7), file("monobank-hruden.csv", 7));
    expect(marks).toEqual(["monobank-lystopad.csv", "monobank-hruden.csv"]);
  });

  it("FIN-03@main-flows FR 5: one file, different rows — only the rows are marked", async () => {
    const { marks, why } = await open(
      file("vypyska.csv", 12),
      file("vypyska.csv", 14),
      "uk",
      "2025-11-03",
      true,
    );
    expect(marks).toEqual(["рядок 12", "рядок 14"]);
    expect(why).toContain("З різних рядків файлу");
  });

  it("FIN-03@main-flows FR 5: two files of one name, different rows — said by words, only the rows are marked", async () => {
    const { marks, why } = await open(
      file("statement.csv", 12),
      file("statement.csv", 14),
      "uk",
      "2025-11-03",
      false,
    );
    expect(why).toContain("З різних файлів з однаковою назвою");
    expect(why).not.toContain("З різних рядків файлу");
    expect(marks).toEqual(["рядок 12", "рядок 14"]);
  });

  it("FIN-03@main-flows FR 5: two files of one name, the same row — said by words, nothing is marked", async () => {
    const { cells, marks, why } = await open(
      file("statement.csv", 5),
      file("statement.csv", 5),
      "uk",
      "2025-11-03",
      false,
    );
    expect(cells[0]).toContain("Файл statement.csv, рядок 5");
    expect(why).toContain("З різних файлів з однаковою назвою");
    expect(marks).toEqual([]);
  });

  it("FIN-03@main-flows FR 5: two files of one name — the words exist in English", async () => {
    const { why } = await open(file("statement.csv", 5), file("statement.csv", 5), "en", "2025-11-03", false);
    expect(why).toContain("From different files with the same name");
  });

  it("FIN-03@main-flows FR 5: manual and file — «entered by hand», the file's name and its row are marked", async () => {
    const { marks, why } = await open(manual, file("vypyska.csv", 2));
    expect(marks).toEqual(["Введено вручну", "vypyska.csv", "рядок 2"]);
    expect(why).toContain("Одна введена вручну");
  });

  it("FIN-03@main-flows FR 5: an unknown origin shows what is known and marks nothing", async () => {
    const { cells, marks, why } = await open(undefined, file("vypyska.csv", 2));
    expect(cells[0]).not.toContain("Файл");
    expect(cells[1]).toContain("Файл vypyska.csv, рядок 2");
    expect(marks).toEqual([]);
    expect(why).toBe("Той самий день");
  });

  it("FIN-03@main-flows FR 5: both entered by hand — said in both cells, nothing differs", async () => {
    const { cells, marks, why } = await open(manual, manual);
    expect(cells[0]).toContain("Введено вручну");
    expect(cells[1]).toContain("Введено вручну");
    expect(marks).toEqual([]);
    expect(why).toBe("Той самий день");
  });

  it("FIN-03@main-flows AC19: a pair with another date shows no origin", async () => {
    const { row, marks } = await open(file("a.csv", 1), file("b.csv", 2), "uk", "2025-11-04");
    expect(plain(row.textContent)).not.toContain("Файл");
    expect(marks).toEqual(["3 лист. 2025 р.", "4 лист. 2025 р."]);
  });

  it("FIN-03@main-flows FR 5: the origin's words exist in English", async () => {
    const { cells, why } = await open(manual, file("statement.csv", 7), "en");
    expect(cells[0]).toContain("Entered by hand");
    expect(cells[1]).toContain("File statement.csv, row 7");
    expect(why).toContain("One entered by hand");
  });
});
