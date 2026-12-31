import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { A, api, BASE, F, field, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** Security review of PR 2789 (ENG-09@engine FR 1, FR 13): a choice stays on the column it was made for. Synthetic data. */
const NAMES = ["datum", "bedrag", "netto", "saldo"];
const table = (names: (string | null)[], version: number, amount: number) =>
  format({
    version,
    columns: names.map((name, i) => ({ column: i + 1, name })),
    fields: [field("amount", "single", [amount])],
  });
const before = table(NAMES, 3, 2);
/** Another import saved the next version: a new first column moves every number by one. */
const after = table(["nummer", ...NAMES], 4, 3);
const PUT = `PUT ${BASE}/${F}/fields/amount`;

type Sent = { method: string; body?: unknown };
const puts = (calls: { method: string }[]) => calls.filter((c) => c.method === "PUT") as Sent[];
const save = () => fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));

async function chooseNetto() {
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Сума, Формат 1" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Колонка суми" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Готово" }));
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

it("ENG-09@engine FR 13: a chosen column is named on the screen before it is saved", async () => {
  const { client } = api({}, { formats: [before] });
  renderAt(memory, client);
  await chooseNetto();
  const row = screen.getByRole("button", { name: "Змінити: Сума, Формат 1" }).closest("li")!;
  expect(plain(row.textContent)).toContain("колонка «netto»");
  expect(plain(row.textContent)).not.toContain("колонка «bedrag»");
});

it("ENG-09@engine FR 1: after a conflict that moved the columns the choice stays on its own column", async () => {
  let now = before;
  const { client, calls } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [PUT]: () => {
      if (now === after) return ok(after);
      now = after;
      return problem(409, "TEMPLATE_CHANGED");
    },
  });
  renderAt(memory, client);
  await chooseNetto();
  save();
  await screen.findByText("Пам’ять тим часом змінилася");
  save();
  await waitFor(() => expect(puts(calls)).toHaveLength(2));
  expect(puts(calls)[1]!.body).toEqual({ expectedVersion: 4, value: "single", columns: [4] });
});

it("ENG-09@engine FR 1: a re-read after a failed deletion moves no choice to another column", async () => {
  let now = before;
  const { client, calls } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [`DELETE ${BASE}/${F}`]: () => {
      now = after;
      return problem(500, "INTERNAL");
    },
    [PUT]: ok(after),
  });
  renderAt(memory, client);
  await chooseNetto();
  fireEvent.click(screen.getByRole("button", { name: "Видалити формат 1" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
  await within(dialog).findByText("Не вдалося видалити. Спробуйте ще раз.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  save();
  await waitFor(() => expect(puts(calls)).toHaveLength(1));
  expect(puts(calls)[0]!.body).toEqual({ expectedVersion: 4, value: "single", columns: [4] });
});

it("ENG-09@engine FR 1: a choice whose column is gone is dropped, not sent for another one", async () => {
  let now = before;
  const { client, calls } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [PUT]: () => {
      now = table(["datum", "bedrag", "saldo"], 4, 2);
      return problem(409, "TEMPLATE_CHANGED");
    },
  });
  renderAt(memory, client);
  await chooseNetto();
  save();
  await screen.findByText("Змін немає");
  expect(puts(calls)).toHaveLength(1);
});

it("ENG-09@engine FR 13: after a refusal the choices that follow are not sent", async () => {
  const { client, calls } = api({
    [`PUT ${BASE}/${F}/fields/dateOrder`]: problem(409, "TEMPLATE_CHANGED"),
    [`PUT ${BASE}/${F}/fields/direction`]: ok(format({ version: 4 })),
  });
  renderAt(memory, client);
  for (const name of ["Порядок дати", "Витрата чи надходження"]) {
    fireEvent.click(await screen.findByRole("button", { name: `Змінити: ${name}, Формат 1` }));
    fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
  }
  save();
  await screen.findByText("Пам’ять тим часом змінилася");
  expect(puts(calls)).toHaveLength(1);
  expect(screen.getByText("Змін: 2. Діятимуть із наступного файлу")).toBeTruthy();
});

it("ENG-09@engine FR 7: an import cancelled elsewhere meanwhile opens no cancellation", async () => {
  const batchId = "00000000-0000-4000-8000-0000000000b1";
  const { client } = api({
    [`PUT ${BASE}/${F}/fields/dateOrder`]: ok(format({ version: 4 })),
    [`GET ${BASE}/${F}/affected-imports`]: ok({
      items: [
        {
          batchId,
          fileId: "00000000-0000-4000-8000-0000000000c1",
          fileName: "synthetic-1.csv",
          accountId: A,
          appliedAt: "2026-06-01T09:00:00Z",
          transactions: 4,
          cancellable: true,
        },
      ],
      more: false,
    }),
    [`GET /v1/import/batches/${batchId}`]: ok({
      state: "rolled-back",
      rollbackUntil: "2027-01-31T09:00:00Z",
    }),
  });
  renderAt(memory, client);
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Порядок дати, Формат 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
  save();
  fireEvent.click(await screen.findByRole("button", { name: "Скасувати імпорт: synthetic-1.csv" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("ENG-09@engine FR 1: a sign rule chosen after the sum moved stands on the new column of the sum", async () => {
  const { client, calls } = api({
    [PUT]: ok(format({ version: 4 })),
    [`PUT ${BASE}/${F}/fields/direction`]: ok(format({ version: 5 })),
  });
  renderAt(memory, client);
  await chooseNetto();
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Витрата чи надходження, Формат 1" }));
  const [asMarked, reversed] = screen.getAllByRole("radio");
  fireEvent.click(reversed!);
  fireEvent.click(asMarked!);
  fireEvent.click(screen.getByRole("button", { name: "Готово" }));
  save();
  await waitFor(() => expect(puts(calls)).toHaveLength(2));
  expect(puts(calls)[1]!.body).toEqual({ expectedVersion: 4, value: { rule: "as-marked" }, columns: [3] });
});

it.each([
  { was: NAMES, now: ["netto", ...NAMES] },
  { was: ["netto", "bedrag", "netto"], now: ["datum", "bedrag", "netto", "saldo"] },
])("ENG-09@engine FR 1: a choice whose column has a namesake ($was → $now) is dropped", async (names) => {
  let now = table(names.was, 3, 2);
  const { client, calls } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [PUT]: () => {
      now = table(names.now, 4, 2);
      return problem(409, "TEMPLATE_CHANGED");
    },
  });
  renderAt(memory, client);
  await chooseNetto();
  save();
  await screen.findByText("Деякі зміни прибрано");
  expect(screen.getByText("Змін немає")).toBeTruthy();
  expect(puts(calls)).toHaveLength(1);
});

it("ENG-09@engine FR 1: an editor open during a re-read that moved the columns starts anew", async () => {
  let now = before;
  const { client } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [`DELETE ${BASE}/${F}`]: () => {
      now = after;
      return problem(500, "INTERNAL");
    },
  });
  renderAt(memory, client);
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Сума, Формат 1" }));
  const chosen = () => {
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Колонка суми" });
    return select.selectedOptions[0]!.textContent;
  };
  fireEvent.change(screen.getByRole("combobox", { name: "Колонка суми" }), { target: { value: "4" } });
  expect(chosen()).toContain("saldo");
  fireEvent.click(screen.getByRole("button", { name: "Видалити формат 1" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
  await within(dialog).findByText("Не вдалося видалити. Спробуйте ще раз.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  // Kept as it was, the number 4 would now be «netto», which nobody chose.
  expect(chosen()).toContain("bedrag");
});
