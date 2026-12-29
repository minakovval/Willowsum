import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { api, BASE, F, field, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** ENG-09@engine «Пам'ять рахунку»: a choice after a re-read, lost answers, the editor. Synthetic data only. */
const put = (name: string) => `PUT ${BASE}/${F}/fields/${name}`;
const columns = (names: string[]) => names.map((name, i) => ({ column: i + 1, name }));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const open = async (name: string) =>
  fireEvent.click(await screen.findByRole("button", { name: `Змінити: ${name}, Формат 1` }));
const radio = (name: string | RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
const column = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const writes = (calls: { method: string }[]) =>
  calls.filter((c) => c.method !== "GET") as { body?: unknown }[];
const REMOVED = "Деякі зміни прибрано";
const UNTOUCHED = /Ваші зміни лишилися на екрані/;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

it("ENG-09@engine FR 13: a choice of column roles is dropped when the number of columns changed", async () => {
  let now = format({
    columns: columns(["datum", "bedrag"]),
    fields: [field("roles", ["date", "date"], [1, 2])],
  });
  const { client } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [put("roles")]: () => {
      now = format({ version: 4, columns: columns(["datum", "bedrag", "saldo"]), fields: now.fields });
      return problem(409, "TEMPLATE_CHANGED");
    },
  });
  renderAt(memory, client);
  await open("Що в колонках");
  fireEvent.click(screen.getByRole("button", { name: (n) => n.startsWith("колонка «bedrag»: що в ній") }));
  fireEvent.click(screen.getByRole("option", { name: /^Опис/ }));
  press("Готово");
  press("Зберегти");
  await screen.findByText(REMOVED);
  expect(screen.getByText("Змін немає")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(UNTOUCHED);
});

it.each([
  ["a conflict", put("amount"), problem(409, "TEMPLATE_CHANGED")],
  ["a failed deletion", `DELETE ${BASE}/${F}`, problem(500, "INTERNAL")],
])("ENG-09@engine FR 13: after %s the screen says that a choice was removed", async (_, request, answer) => {
  const names = (list: string[], version: number) =>
    format({ version, columns: columns(list), fields: [field("amount", "single", [2])] });
  let now = names(["datum", "bedrag", "netto"], 3);
  const { client } = api({
    [`GET ${BASE}`]: () => ok({ items: [now] }),
    [request]: () => {
      now = names(["datum", "bedrag", "saldo"], 4);
      return answer;
    },
  });
  renderAt(memory, client);
  await open("Сума");
  column("Колонка суми", "3");
  press("Готово");
  if (request.startsWith("PUT")) press("Зберегти");
  else {
    press("Видалити формат 1");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити" }));
  }
  await screen.findByText(REMOVED);
  expect(document.body.textContent).not.toMatch(UNTOUCHED);
});

it.each([
  { held: 2, title: "Зміни збережено", left: "Змін немає" },
  { held: 1, title: "Не вдалося зберегти", left: "Змін: 1. Діятимуть із наступного файлу" },
])(
  "ENG-09@engine FR 13: a lost answer to «Зберегти», the memory holds $held of 2 choices",
  async ({ held, title, left }) => {
    let now = format();
    const { client, calls } = api({
      [`GET ${BASE}`]: () => ok({ items: [now] }),
      [put("direction")]: () => {
        now = format({
          version: 4,
          fields: [
            field("direction", { rule: "reversed" }, [2]),
            held === 2
              ? field("dateOrder", null, [], { undistinguished: true, ground: null })
              : field("dateOrder", "dmy", [1]),
          ],
        });
        return "network";
      },
    });
    renderAt(memory, client);
    await open("Витрата чи надходження");
    radio(/^навпаки/);
    press("Готово");
    await open("Порядок дати");
    press("Питати щоразу");
    press("Зберегти");
    await screen.findByText(title);
    expect(screen.getByText(left)).toBeTruthy();
    expect(writes(calls)).toHaveLength(1);
  },
);

const threeColumns = () => ({
  formats: [
    format({
      columns: columns(["datum", "bedrag", "netto"]),
      fields: [field("direction", { rule: "as-marked" }, [2]), field("amount", "single", [2])],
    }),
  ],
});
async function reverse() {
  await open("Витрата чи надходження");
  radio(/^навпаки/);
  press("Готово");
}

it("ENG-09@engine FR 13: an unsaved sign rule follows the sum to its new column", async () => {
  const { client, calls } = api(
    { [put("direction")]: ok(format({ version: 4 })), [put("amount")]: ok(format({ version: 5 })) },
    threeColumns(),
  );
  renderAt(memory, client);
  await reverse();
  await open("Сума");
  column("Колонка суми", "3");
  press("Готово");
  press("Зберегти");
  await waitFor(() => expect(writes(calls)).toHaveLength(2));
  expect(writes(calls)[0]!.body).toEqual({ expectedVersion: 3, value: { rule: "reversed" }, columns: [3] });
});

it.each([
  [
    "takes two columns",
    () => {
      radio("окремо списання й зарахування");
      column("Колонка зарахування", "3");
      press("Готово");
    },
  ],
  ["is not told", () => press("Питати щоразу")],
])("ENG-09@engine FR 13: an unsaved sign rule goes away when the sum %s", async (_, change) => {
  const { client } = api({}, threeColumns());
  renderAt(memory, client);
  await reverse();
  await open("Сума");
  change();
  expect(screen.getByText("Змін: 1. Діятимуть із наступного файлу")).toBeTruthy();
  expect(plain(document.body.textContent)).not.toContain("навпаки");
});

it("ENG-09@engine FR 13: one column chosen twice cannot be confirmed, with the reason", async () => {
  const { client } = api({}, threeColumns());
  renderAt(memory, client);
  await open("Сума");
  radio("окремо списання й зарахування");
  column("Колонка зарахування", "2");
  const done = screen.getByRole("button", { name: "Готово" });
  expect(done.getAttribute("aria-disabled")).toBe("true");
  const reason = document.getElementById(done.getAttribute("aria-describedby")!.split(" ")[0]!);
  expect(reason?.textContent).toBe("Виберіть дві різні колонки");
});

it.each(["Кодування файлу", "Витрата чи надходження", "Сума"])(
  "ENG-09@engine FR 13: the editor of «%s» takes the focus",
  async (name) => {
    const { client } = api(
      {},
      {
        formats: [format({ fields: [field("encoding", "utf-8"), ...format().fields] })],
      },
    );
    renderAt(memory, client);
    await open(name);
    const controls = "select, input, button";
    const first = document.querySelector(".acm-wide")!.querySelector(controls);
    await waitFor(() => expect(document.activeElement).toBe(first));
  },
);
