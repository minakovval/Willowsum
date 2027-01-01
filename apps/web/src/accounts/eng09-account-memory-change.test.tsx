import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { A, api, BASE, F, field, format, memory, ok } from "./eng09-account-memory.test-helper.ts";
import type { Affected } from "./memory/memoryModel.ts";

/** ENG-09@engine «Пам'ять рахунку» on the screen: a field changed (FR 7, FR 13). Synthetic data only. */
const imported = (n: number, over: Partial<Affected> = {}): Affected => ({
  batchId: `00000000-0000-4000-8000-0000000000b${n}`,
  fileId: `00000000-0000-4000-8000-0000000000c${n}`,
  fileName: `synthetic-${n}.csv`,
  accountId: A,
  appliedAt: `2026-06-0${n}T09:00:00Z`,
  transactions: 40 + n,
  cancellable: true,
  ...over,
});

const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};

const put = (name: string) => `PUT ${BASE}/${F}/fields/${name}`;
const affected = `GET ${BASE}/${F}/affected-imports`;
const writes = (calls: { method: string }[]) => calls.filter((c) => c.method !== "GET");

const changeButton = (name: string) => screen.findByRole("button", { name: `Змінити: ${name}, Формат 1` });

/** Turns the direction around and confirms the choice; nothing is sent yet. */
async function chooseReversed() {
  fireEvent.click(await changeButton("Витрата чи надходження"));
  fireEvent.click(screen.getByRole("radio", { name: "навпаки: мінус означає надходження" }));
  fireEvent.click(screen.getByRole("button", { name: "Готово" }));
}
const save = () => fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));

const changedAnswer = () =>
  ok(format({ version: 4, fields: [field("direction", { rule: "reversed" }, [2])] }));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("ENG-09@engine: a change", () => {
  it("ENG-09@engine AC11: a changed direction answer is saved, the applied imports are shown, nothing is cancelled by itself", async () => {
    const { client, calls } = api({
      [put("direction")]: changedAnswer(),
      [affected]: (_, url) => {
        expect(url.search).toBe("?field=direction&version=4");
        return ok({ items: [imported(1)], more: false });
      },
    });
    renderAt(memory, client);
    await chooseReversed();
    expect(writes(calls)).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Змінити: Витрата чи надходження, Формат 1",
      ),
    );
    save();
    const list = await screen.findByRole("region", { name: "Раніше додано за старою відповіддю" });
    expect(plain(list.textContent)).toContain("synthetic-1.csv");
    expect(plain(list.textContent)).toContain("Транзакцій в імпорті: 41");
    expect(screen.getByText("Діятимуть із наступного файлу.")).toBeTruthy();
    expect(screen.getByText("Змін немає")).toBeTruthy();
    expect(writes(calls)).toEqual([
      expect.objectContaining({
        method: "PUT",
        body: { expectedVersion: 3, value: { rule: "reversed" }, columns: [2] },
      }),
    ]);
  });

  it("ENG-09@engine FR 7, edge case 1: after the sign rule changed, both applied imports are listed with «Скасувати імпорт», which opens the existing cancellation", async () => {
    const two = [imported(1), imported(2)];
    const { client, calls } = api({
      [put("direction")]: changedAnswer(),
      [affected]: ok({ items: two, more: false }),
      [`GET /v1/import/batches/${two[1]!.batchId}`]: ok({
        state: "applied",
        rollbackUntil: "2027-01-31T09:00:00Z",
      }),
      [`GET /v1/import/batches/${two[1]!.batchId}/rollback`]: ok({
        batch: {},
        rollback: {
          transactions: 42,
          changed: 0,
          transfers: 0,
          skippedLater: 0,
          pairs: 0,
          removal: { keepChanged: SIDE, all: SIDE },
        },
      }),
      [`POST /v1/import/batches/${two[1]!.batchId}/rollback`]: ok({}),
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByRole("button", { name: "Скасувати імпорт: synthetic-1.csv" });
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт: synthetic-2.csv" }));
    const dialog = await screen.findByRole("dialog");
    expect(writes(calls).map((c) => c.method)).toEqual(["PUT"]);
    const confirm = within(dialog).getAllByRole("button").at(-1)!;
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await screen.findByText("імпорт скасовано");
    expect(screen.queryByRole("button", { name: "Скасувати імпорт: synthetic-2.csv" })).toBeNull();
    expect(screen.getByRole("button", { name: "Скасувати імпорт: synthetic-1.csv" })).toBeTruthy();
  });

  it("ENG-09@engine FR 7, edge case 3: an import the server does not list leaves no card, no count and no hint", async () => {
    const { client, calls } = api({
      [put("direction")]: changedAnswer(),
      [affected]: ok({ items: [], more: false }),
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Зміни збережено");
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/affected-imports"))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Раніше додано за старою відповіддю" })).toBeNull();
    // UX-09@ds FR 2: the menu of «Гроші» has its own «Імпорт», so the hint is looked for outside the navigation.
    const page = document.body.cloneNode(true) as HTMLElement;
    for (const nav of page.querySelectorAll("nav")) nav.remove();
    expect(page.textContent).not.toMatch(/імпорт/i);
  });

  it("ENG-09@engine FR 7: an import that cannot be cancelled says so and has no button", async () => {
    const { client } = api({
      [put("direction")]: changedAnswer(),
      [affected]: ok({ items: [imported(1, { cancellable: false })], more: false }),
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Скасувати цей імпорт не можна");
    expect(screen.queryByRole("button", { name: /Скасувати імпорт/ })).toBeNull();
  });

  it("ENG-09@engine FR 13: two fields are saved one after another, each with the version the one before answered, and «питати щоразу» too", async () => {
    const { client, calls } = api({
      [put("direction")]: ok(format({ version: 4 })),
      [put("dateOrder")]: ok(format({ version: 5 })),
      [affected]: ok({ items: [], more: false }),
    });
    renderAt(memory, client);
    await chooseReversed();
    fireEvent.click(await changeButton("Порядок дати"));
    fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
    save();
    await screen.findByText("Зміни збережено");
    expect(writes(calls).map((c) => (c as { body?: unknown }).body)).toEqual([
      { expectedVersion: 3, value: { rule: "reversed" }, columns: [2] },
      { expectedVersion: 4, undistinguished: true },
    ]);
  });

  it("ENG-09@engine FR 13: a choice equal to what is remembered is no change", async () => {
    const { client } = api();
    renderAt(memory, client);
    fireEvent.click(await changeButton("Порядок дати"));
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(screen.getByText("Змін немає")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).toBe("true");
  });

  it.each([
    ["encoding", "utf-8", [], "Кодування файлу", null],
    ["delimiter", ";", [], "Роздільник колонок", "кома"],
    ["number", ".", [2], "Вигляд числа", /кома перед центами/],
    ["balanceMeaning", "money", [2], "Залишок", "ваш борг"],
    ["balance", "printed", [2], "Залишок у файлі", "у файлі немає"],
    ["fee", "included", [2], "Комісія", "комісії немає"],
    ["amount", "debit-credit", [2, 3], "Сума", "одна колонка суми"],
  ] as const)(
    "ENG-09@engine FR 13: «%s» is changed with its own control",
    async (name, value, columns, label, pick) => {
      const { client, calls } = api(
        { [put(name)]: ok(format({ version: 4 })), [affected]: ok({ items: [], more: false }) },
        { formats: [format({ fields: [field(name, value, [...columns])] })] },
      );
      renderAt(memory, client);
      fireEvent.click(await changeButton(label));
      if (pick) fireEvent.click(screen.getByRole("radio", { name: pick }));
      else {
        fireEvent.change(screen.getByRole("combobox", { name: label }), {
          target: { value: "windows-1251" },
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Готово" }));
      save();
      await screen.findByText("Зміни збережено");
      const expected = {
        encoding: ["windows-1251", []],
        delimiter: [",", []],
        number: [",", [2]],
        balanceMeaning: ["debt", [2]],
        balance: ["none", []],
        fee: ["none", []],
        amount: ["single", [2]],
      }[name];
      expect((writes(calls)[0] as { body?: unknown }).body).toEqual({
        expectedVersion: 3,
        value: expected[0],
        columns: expected[1],
      });
    },
  );

  const set = (name: string, value: string) =>
    fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
  const search = (name: string, option: RegExp) => {
    // A list longer than 8 opens from a button named by its label and value (CMP-03).
    fireEvent.click(screen.getByRole("button", { name: (n) => n.startsWith(name) }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  };
  it.each([
    {
      was: field("headerRows", 1),
      label: "Рядків заголовка",
      act: () =>
        fireEvent.change(screen.getByRole("textbox", { name: "Рядків заголовка" }), {
          target: { value: "3" },
        }),
      sent: [3, []],
    },
    {
      was: field("primaryDate", null, [1]),
      label: "Дата транзакції",
      act: () => set("Дата транзакції", "3"),
      sent: [null, [3]],
    },
    {
      was: field("currency", { kind: "one", code: "EUR" }),
      label: "Валюта рахунку",
      act: () => search("Валюта рахунку", /^PLN$/),
      sent: [{ kind: "one", code: "PLN" }, []],
    },
    {
      was: field("direction", { rule: "type", types: [{ value: "bij", side: "in" }] }, [3]),
      label: "Витрата чи надходження",
      act: () => set("Що означає «bij»", "out"),
      sent: [{ rule: "type", types: [{ value: "bij", side: "out" }] }, [3]],
    },
    {
      was: field("states", [{ value: "ok", meaning: "passed" }], [3]),
      label: "Стани транзакцій",
      act: () => set("Стан «ok»", "void"),
      sent: [[{ value: "ok", meaning: "void" }], [3]],
    },
    {
      was: field("roles", ["date"], [1]),
      label: "Що в колонках",
      act: () => search("колонка «datum»: що в ній", /^Опис/),
      sent: [["description"], [1]],
    },
    {
      was: field("amount", "single", [2]),
      label: "Сума",
      act: () => {
        fireEvent.click(screen.getByRole("radio", { name: "окремо списання й зарахування" }));
        expect(screen.getByRole("button", { name: "Готово" }).getAttribute("aria-disabled")).toBe("true");
        set("Колонка зарахування", "3");
      },
      sent: ["debit-credit", [2, 3]],
    },
    {
      was: field("balanceMeaning", null, [], { undistinguished: true, ground: null }),
      label: "Залишок",
      act: () => {
        fireEvent.click(screen.getByRole("radio", { name: "ваші гроші" }));
        set("Колонка", "3");
      },
      sent: ["money", [3]],
    },
  ])(
    "ENG-09@engine FR 13: the control of «$label» sends what was chosen",
    async ({ was, label, act, sent }) => {
      const { client, calls } = api(
        { [put(was.field)]: ok(format({ version: 4 })), [affected]: ok({ items: [], more: false }) },
        { formats: [format({ fields: [was] })] },
      );
      renderAt(memory, client);
      fireEvent.click(await changeButton(label));
      act();
      fireEvent.click(screen.getByRole("button", { name: "Готово" }));
      save();
      await screen.findByText("Зміни збережено");
      expect((writes(calls)[0] as { body?: unknown }).body).toEqual({
        expectedVersion: 3,
        value: sent[0],
        columns: sent[1],
      });
    },
  );

  it("ENG-09@engine FR 13: a remembered version changed meanwhile is read again, the choice stays and nothing is sent again by itself", async () => {
    let version = 3;
    const { client, calls } = api({
      [`GET ${BASE}`]: () => ok({ items: [format({ version })] }),
      [put("direction")]: () => {
        version = 7;
        return problem(409, "TEMPLATE_CHANGED");
      },
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Пам’ять тим часом змінилася");
    expect(screen.getByText("навпаки: мінус означає надходження", { exact: false })).toBeTruthy();
    expect(calls.filter((c) => c.method === "GET" && c.path === BASE)).toHaveLength(2);
    expect(writes(calls)).toHaveLength(1);
    save();
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect((writes(calls)[1] as { body?: { expectedVersion?: number } }).body?.expectedVersion).toBe(7);
  });

  it("ENG-09@engine FR 13: a failed write shows an error and keeps the choice", async () => {
    const { client } = api({ [put("direction")]: "network" });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Не вдалося зберегти");
    expect(screen.getByText("навпаки: мінус означає надходження", { exact: false })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).toBeNull();
  });
});

describe("ENG-09@engine: when a request fails or is repeated", () => {
  const rows = [imported(1), imported(2)];
  const listed = (more = false) => ({
    [put("direction")]: changedAnswer(),
    [affected]: ok({ items: rows, more }),
  });
  const cancelButton = (n: number) =>
    screen.findByRole("button", { name: `Скасувати імпорт: synthetic-${n}.csv` });
  const row = (n: number) => screen.getByText(`synthetic-${n}.csv`).closest("li")!;
  const preview = {
    state: "applied",
    rollbackUntil: "2027-01-31T09:00:00Z",
  };
  const counts = {
    batch: {},
    rollback: {
      transactions: 41,
      changed: 0,
      transfers: 0,
      skippedLater: 0,
      pairs: 0,
      removal: { keepChanged: SIDE, all: SIDE },
    },
  };

  it("ENG-09@engine FR 7: a failed list of imports is an error with a retry, and the saved change stays", async () => {
    let fail = true;
    const { client } = api({
      [put("direction")]: changedAnswer(),
      [affected]: () => (fail ? "network" : ok({ items: rows, more: false })),
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Не вдалося перевірити, які імпорти це зачепило");
    expect(screen.getByText("Зміни збережено")).toBeTruthy();
    expect(screen.getByText("навпаки: мінус означає надходження")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/імпортів немає/i);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /ще раз/i }));
    await cancelButton(1);
  });

  it("ENG-09@engine FR 7: a list cut short says that there are older imports", async () => {
    const { client } = api(listed(true));
    renderAt(memory, client);
    await chooseReversed();
    save();
    await screen.findByText("Є й давніші імпорти.");
  });

  it("ENG-09@engine FR 7: an import whose cancellation cannot be opened keeps its row with the reason", async () => {
    const { client } = api({ ...listed(), [`GET /v1/import/batches/${rows[0]!.batchId}`]: "network" });
    renderAt(memory, client);
    await chooseReversed();
    save();
    fireEvent.click(await cancelButton(1));
    await within(row(1)).findByText("Не вдалося відкрити скасування. Спробуйте ще раз.");
    expect(within(row(2)).queryByRole("alert")).toBeNull();
    expect((await cancelButton(2)).getAttribute("aria-disabled")).toBeNull();
  });

  it("ENG-09@engine FR 7: a failed cancellation is explained on its row, the other rows still work", async () => {
    const { client } = api({
      ...listed(),
      [`GET /v1/import/batches/${rows[0]!.batchId}`]: ok(preview),
      [`GET /v1/import/batches/${rows[0]!.batchId}/rollback`]: ok(counts),
      [`POST /v1/import/batches/${rows[0]!.batchId}/rollback`]: problem(403, "FORBIDDEN"),
      [`GET /v1/import/batches/${rows[1]!.batchId}`]: ok(preview),
      [`GET /v1/import/batches/${rows[1]!.batchId}/rollback`]: ok(counts),
    });
    renderAt(memory, client);
    await chooseReversed();
    save();
    fireEvent.click(await cancelButton(1));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getAllByRole("button").at(-1)!;
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await within(row(1)).findByText("Імпорт не скасовано. Спробуйте ще раз.");
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Не скасовувати" })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(row(1)).getByText("Імпорт не скасовано. Спробуйте ще раз.")).toBeTruthy();
    expect(await cancelButton(1)).toBeTruthy();
    fireEvent.click(await cancelButton(2));
    await screen.findByRole("dialog");
  });

  it("ENG-09@engine FR 13: a second press on «Зберегти» while it runs sends nothing", async () => {
    const { client, calls } = api(listed());
    renderAt(memory, client);
    await chooseReversed();
    save();
    save();
    await cancelButton(1);
    expect(writes(calls)).toHaveLength(1);
  });

  it("ENG-09@engine FR 13: after a save failed halfway only the unsaved choice stays and is sent again", async () => {
    let fail = true;
    const { client, calls } = api({
      [put("direction")]: ok(format({ version: 4 })),
      [put("dateOrder")]: () => (fail ? "network" : ok(format({ version: 5 }))),
      [affected]: ok({ items: [], more: false }),
    });
    renderAt(memory, client);
    await chooseReversed();
    fireEvent.click(await changeButton("Порядок дати"));
    fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
    save();
    await screen.findByText("Не вдалося зберегти");
    expect(screen.getByText("Змін: 1. Діятимуть із наступного файлу")).toBeTruthy();
    fail = false;
    save();
    await screen.findByText("Зміни збережено");
    expect((writes(calls).at(-1) as { body?: unknown }).body).toEqual({
      expectedVersion: 4,
      undistinguished: true,
    });
    expect(writes(calls)).toHaveLength(3);
  });

  it("ENG-09@engine FR 13: a format deleted while one of its fields is being changed does not block «Зберегти»", async () => {
    const other = format({ id: "00000000-0000-4000-8000-0000000000f2", number: 2 });
    const { client } = api({ [`DELETE ${BASE}/${F}`]: ok({ deleted: 1 }) }, { formats: [format(), other] });
    renderAt(memory, client);
    fireEvent.click(await changeButton("Порядок дати"));
    fireEvent.click(screen.getByRole("button", { name: "Видалити формат 1" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити формат 1?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
    await screen.findByText("Формат видалено");
    expect(screen.queryByText("Спершу завершіть зміну поля")).toBeNull();
  });
});

describe("ENG-09@engine: what else on the screen follows", () => {
  const one = imported(1);
  const answers = {
    [put("direction")]: changedAnswer(),
    [affected]: ok({ items: [one], more: false }),
    [`GET /v1/import/batches/${one.batchId}`]: ok({
      state: "applied",
      rollbackUntil: "2027-01-31T09:00:00Z",
    }),
    [`GET /v1/import/batches/${one.batchId}/rollback`]: ok({
      batch: {},
      rollback: {
        transactions: 41,
        changed: 0,
        transfers: 0,
        skippedLater: 0,
        pairs: 0,
        removal: { keepChanged: SIDE, all: SIDE },
      },
    }),
    [`POST /v1/import/batches/${one.batchId}/rollback`]: ok({}),
  };

  async function cancelImport() {
    await chooseReversed();
    save();
    fireEvent.click(await screen.findByRole("button", { name: "Скасувати імпорт: synthetic-1.csv" }));
    const confirm = within(await screen.findByRole("dialog"))
      .getAllByRole("button")
      .at(-1)!;
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await screen.findByText("імпорт скасовано");
  }

  it("ENG-09@engine FR 7: «Стерти все» takes the list of affected imports away with the memory", async () => {
    const { client } = api({ ...answers, [`DELETE ${BASE}`]: ok({ deleted: 1 }) });
    renderAt(memory, client);
    await cancelImport();
    fireEvent.click(screen.getByRole("button", { name: "Стерти все" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Стерти" }));
    await screen.findByText("Запам’ятоване стерто");
    expect(screen.queryByRole("region", { name: "Раніше додано за старою відповіддю" })).toBeNull();
  });

  it("ENG-09@engine FR 7: after «Скасувати імпорт» the number on «Транзакції» is read again", async () => {
    let count = 41;
    const { client } = api({
      ...answers,
      "GET /v1/transaction-review": () => ok({ count, unreviewed: null }),
      [`POST /v1/import/batches/${one.batchId}/rollback`]: () => {
        count = 3;
        return ok({});
      },
    });
    renderAt(memory, client);
    const link = () => screen.getAllByRole("link", { name: /^Транзакції/ })[0]!;
    await waitFor(() => expect(link().textContent).toContain("41"));
    await cancelImport();
    await waitFor(() => expect(link().textContent).not.toContain("41"));
    expect(link().textContent).toContain("3");
  });
});

describe("ENG-09@engine: the direction of a sum in two columns", () => {
  const COLUMNS = "списання й зарахування в різних колонках";
  const two = format({
    fields: [field("direction", { rule: "as-marked" }, [2]), field("amount", "debit-credit", [2, 3])],
  });
  const answers = {
    [put("direction")]: ok(format({ version: 4 })),
    [put("amount")]: ok(format({ version: 5 })),
    [affected]: ok({ items: [], more: false }),
  };
  const openDirection = async () => fireEvent.click(await changeButton("Витрата чи надходження"));
  const done = () => fireEvent.click(screen.getByRole("button", { name: "Готово" }));
  const amountInTwo = async () => {
    fireEvent.click(await changeButton("Сума"));
    fireEvent.click(screen.getByRole("radio", { name: "окремо списання й зарахування" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Колонка зарахування" }), {
      target: { value: "3" },
    });
    done();
  };

  it("ENG-09@engine FR 13: two columns is offered where the remembered sum stands on two, and sends both", async () => {
    const { client, calls } = api(answers, { formats: [two] });
    renderAt(memory, client);
    await openDirection();
    fireEvent.click(screen.getByRole("radio", { name: COLUMNS }));
    done();
    save();
    await screen.findByText("Зміни збережено");
    expect((writes(calls)[0] as { body?: unknown }).body).toEqual({
      expectedVersion: 3,
      value: { rule: "columns" },
      columns: [2, 3],
    });
  });

  it("ENG-09@engine FR 13: an unsaved change of the sum counts, and undoing it takes the rule of two columns back", async () => {
    const { client, calls } = api(answers);
    renderAt(memory, client);
    await openDirection();
    expect(screen.queryByRole("radio", { name: COLUMNS })).toBeNull();
    expect(screen.queryByRole("radio", { name: /за словами/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Не змінювати" }));
    await amountInTwo();
    await openDirection();
    fireEvent.click(screen.getByRole("radio", { name: COLUMNS }));
    done();
    expect(screen.getByText("Змін: 2. Діятимуть із наступного файлу")).toBeTruthy();
    fireEvent.click(await changeButton("Сума"));
    fireEvent.click(screen.getByRole("radio", { name: "одна колонка суми" }));
    done();
    expect(screen.getByText("Змін немає")).toBeTruthy();
    expect(writes(calls)).toHaveLength(0);
  });

  it("ENG-09@engine FR 13: a rule not told apart takes both columns of the sum and asks no third", async () => {
    const { client, calls } = api(answers, {
      formats: [
        format({
          fields: [
            field("direction", null, [], { undistinguished: true, ground: null }),
            field("amount", "debit-credit", [2, 3]),
          ],
        }),
      ],
    });
    renderAt(memory, client);
    await openDirection();
    fireEvent.click(screen.getByRole("radio", { name: COLUMNS }));
    expect(screen.queryByRole("combobox", { name: "Колонка" })).toBeNull();
    done();
    save();
    await screen.findByText("Зміни збережено");
    expect((writes(calls)[0] as { body?: unknown }).body).toEqual({
      expectedVersion: 3,
      value: { rule: "columns" },
      columns: [2, 3],
    });
  });
});
