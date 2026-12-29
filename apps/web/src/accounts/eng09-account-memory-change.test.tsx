import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { api, BASE, F, field, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** ENG-09@engine «Пам'ять рахунку» on the screen: a field changed (FR 7, FR 13). Synthetic data only. */
const put = (name: string) => `PUT ${BASE}/${F}/fields/${name}`;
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
  it("ENG-09@engine FR 7, FR 13: the change is saved with one PUT and nothing else is written", async () => {
    const { client, calls } = api({ [put("direction")]: changedAnswer() });
    renderAt(memory, client);
    await chooseReversed();
    expect(writes(calls)).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Змінити: Витрата чи надходження, Формат 1",
      ),
    );
    save();
    await screen.findByText("Зміни збережено");
    expect(screen.getByText("Діятимуть із наступного файлу.")).toBeTruthy();
    expect(screen.getByText("Змін немає")).toBeTruthy();
    expect(writes(calls)).toEqual([
      expect.objectContaining({
        method: "PUT",
        body: { expectedVersion: 3, value: { rule: "reversed" }, columns: [2] },
      }),
    ]);
  });

  it("ENG-09@engine FR 13: two fields are saved one after another, each with the version the one before answered, and «питати щоразу» too", async () => {
    const { client, calls } = api({
      [put("direction")]: ok(format({ version: 4 })),
      [put("dateOrder")]: ok(format({ version: 5 })),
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
        { [put(name)]: ok(format({ version: 4 })) },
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
      label: "Дата операції",
      act: () => set("Дата операції", "3"),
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
      label: "Стани операцій",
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
        { [put(was.field)]: ok(format({ version: 4 })) },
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
  it("ENG-09@engine FR 13: a second press on «Зберегти» while it runs sends nothing", async () => {
    const { client, calls } = api({ [put("direction")]: changedAnswer() });
    renderAt(memory, client);
    await chooseReversed();
    save();
    save();
    await screen.findByText("Зміни збережено");
    expect(writes(calls)).toHaveLength(1);
  });

  it("ENG-09@engine FR 13: after a save failed halfway only the unsaved choice stays and is sent again", async () => {
    let fail = true;
    const { client, calls } = api({
      [put("direction")]: ok(format({ version: 4 })),
      [put("dateOrder")]: () => (fail ? "network" : ok(format({ version: 5 }))),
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
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити" }));
    await screen.findByText("Формат видалено");
    expect(screen.queryByText("Спершу завершіть зміну поля")).toBeNull();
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
