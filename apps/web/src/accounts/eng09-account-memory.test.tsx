import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { api, BASE, card, F, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** ENG-09@engine «Пам'ять рахунку» on the screen: seen and erased (FR 6, FR 13). Synthetic data only. */
const OTHER = format({ id: "00000000-0000-4000-8000-0000000000f2", number: 2 });
const writes = (calls: { method: string }[]) => calls.filter((c) => c.method !== "GET");

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("ENG-09@engine: the way into the memory from the account card", () => {
  it("ENG-09@engine FR 13: the card of an account with something remembered links to the screen", async () => {
    const { client } = api();
    renderAt(card, client);
    const link = await screen.findByRole("link", { name: "Як ми читаємо файли цього рахунку" });
    expect(link.getAttribute("href")).toBe(memory);
  });

  it.each([
    ["nothing is remembered", { [`GET ${BASE}`]: ok({ items: [] }) }, 1],
    ["the server answers 404", { [`GET ${BASE}`]: problem(404, "NOT_FOUND") }, 1],
    ["the engine is off, and the list is not even asked", { "GET /v1/me/features": ok({ features: [] }) }, 0],
  ])("ENG-09@engine FR 13: no entry and no trace when %s", async (_, over, asked) => {
    const { client, calls } = api(over);
    renderAt(card, client);
    await screen.findByRole("heading", { level: 1, name: "Картка" });
    await waitFor(() => expect(calls.some((c) => c.path === "/v1/me/features")).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.path === BASE)).toHaveLength(asked);
    expect(screen.queryByRole("link", { name: "Як ми читаємо файли цього рахунку" })).toBeNull();
  });

  it("ENG-09@engine FR 13: the screen of an account the server does not show is «not found»", async () => {
    const { client } = api({ [`GET ${BASE}`]: problem(404, "NOT_FOUND") });
    renderAt(memory, client);
    expect(await screen.findByRole("heading", { name: /не знайдено/i })).toBeTruthy();
    expect(screen.queryByText("Як ми читаємо файли цього рахунку")).toBeNull();
  });
});

describe("ENG-09@engine: what is remembered", () => {
  it("ENG-09@engine FR 13: each field in a person's words with its column, its source and what is not told apart", async () => {
    const { client } = api();
    renderAt(memory, client);
    const region = await screen.findByRole("region", { name: "Формат 1" });
    expect(plain(region.textContent)).toContain("Підтверджено");
    const rows = within(region)
      .getAllByRole("listitem")
      .map((li) => plain(li.querySelector(".acm-main")!.textContent));
    expect(rows).toEqual([
      "Роздільник колоноккрапка з комоюз файлу",
      "Порядок датиспочатку день, потім місяцьколонка «datum» · ви відповіли",
      "Витрата чи надходженняяк позначено: мінус означає витратуколонка «bedrag» · ви відповіли",
      "Сумаодна колонка сумиколонка «bedrag» · ви відповіли",
      "Комісіяне розрізнено, питаємо щоразу",
    ]);
  });

  it("ENG-09@engine FR 13: a person who may only read sees no button that changes or erases", async () => {
    const { client } = api({}, { write: false });
    renderAt(memory, client);
    await screen.findByRole("region", { name: "Формат 1" });
    expect(screen.queryByRole("button", { name: /Змінити|Стерти|Видалити|Зберегти/ })).toBeNull();
  });

  it("ENG-09@engine FR 13: a failed read shows an error with «Спробувати ще раз»", async () => {
    let fail = true;
    const { client } = api({ [`GET ${BASE}`]: () => (fail ? "network" : ok({ items: [] })) });
    renderAt(memory, client);
    await screen.findByText("Не вдалося показати запам’ятоване.", { exact: false });
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /ще раз/i }));
    expect(await screen.findByText("Про файли цього рахунку ще нічого не запам’ятали")).toBeTruthy();
  });
});

describe("ENG-09@engine: erasing", () => {
  const eraseAll = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Стерти все" }));
    return screen.findByRole("alertdialog", { name: "Стерти все запам’ятоване?" });
  };

  it("ENG-09@engine AC12: «Стерти все» with a confirmation erases every format and no imported operation", async () => {
    const { client, calls } = api({ [`DELETE ${BASE}`]: ok({ deleted: 1 }) });
    renderAt(memory, client);
    const dialog = await eraseAll();
    expect(writes(calls)).toHaveLength(0);
    expect(dialog.textContent).toContain("Уже додані транзакції лишаться.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Стерти" }));
    await screen.findByText("Запам’ятоване стерто");
    expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
    expect(writes(calls).map((c) => c.method)).toEqual(["DELETE"]);
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
  });

  it("ENG-09@engine AC5: one saved format is deleted after a confirmation, imported operations are not touched", async () => {
    const { client, calls } = api(
      { [`DELETE ${BASE}/${F}`]: ok({ deleted: 1 }) },
      { formats: [format(), OTHER] },
    );
    renderAt(memory, client);
    fireEvent.click(await screen.findByRole("button", { name: "Видалити формат 1" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити формат 1?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
    await screen.findByText("Формат видалено");
    expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "Формат 2" })).toBeTruthy();
    expect(writes(calls).map((c) => (c as unknown as { path: string }).path)).toEqual([`${BASE}/${F}`]);
  });

  it("ENG-09@engine FR 13: a failed erasing says so in the dialog and keeps what is remembered", async () => {
    const { client } = api({ [`DELETE ${BASE}`]: "network" });
    renderAt(memory, client);
    const dialog = await eraseAll();
    fireEvent.click(within(dialog).getByRole("button", { name: "Стерти" }));
    await within(dialog).findByText("Не вдалося видалити. Спробуйте ще раз.");
    expect(screen.getByRole("region", { name: "Формат 1", hidden: true })).toBeTruthy();
  });

  it("ENG-09@engine FR 6: a format deleted elsewhere leaves the screen when its deletion is refused", async () => {
    let there = [format(), OTHER];
    const { client } = api({
      [`GET ${BASE}`]: () => ok({ items: there }),
      [`DELETE ${BASE}/${F}`]: () => {
        there = [OTHER];
        return problem(404, "NOT_FOUND");
      },
    });
    renderAt(memory, client);
    fireEvent.click(await screen.findByRole("button", { name: "Видалити формат 1" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити формат 1?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
    await screen.findByText("Формат видалено");
    expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "Формат 2" })).toBeTruthy();
  });

  it("ENG-09@engine FR 13: an erasing whose answer is lost shows that nothing is left", async () => {
    let there = [format()];
    const { client } = api({
      [`GET ${BASE}`]: () => ok({ items: there }),
      [`DELETE ${BASE}`]: () => {
        there = [];
        return "network";
      },
    });
    renderAt(memory, client);
    const dialog = await eraseAll();
    fireEvent.click(within(dialog).getByRole("button", { name: "Стерти" }));
    await screen.findByText("Запам’ятоване стерто");
    expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
  });

  it("ENG-09@engine FR 13: a failed erasing without a connection to read again keeps the screen", async () => {
    let online = true;
    const { client } = api({
      [`GET ${BASE}`]: () => (online ? ok({ items: [format()] }) : "network"),
      [`DELETE ${BASE}`]: () => {
        online = false;
        return "network";
      },
    });
    renderAt(memory, client);
    const dialog = await eraseAll();
    fireEvent.click(within(dialog).getByRole("button", { name: "Стерти" }));
    await within(dialog).findByText("Не вдалося видалити. Спробуйте ще раз.");
    expect(screen.getByRole("region", { name: "Формат 1", hidden: true })).toBeTruthy();
  });

  it("ENG-09@engine FR 13: a second press while the erasing runs sends nothing", async () => {
    const { client, calls } = api({ [`DELETE ${BASE}`]: ok({ deleted: 1 }) });
    renderAt(memory, client);
    const dialog = await eraseAll();
    const confirm = within(dialog).getByRole("button", { name: "Стерти" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText("Запам’ятоване стерто");
    expect(writes(calls)).toHaveLength(1);
  });
});

describe("UX-09@accounts: the way back from the memory of an account", () => {
  it("UX-09@accounts: breadcrumbs «Гроші › Рахунки › рахунок», and no second link back", async () => {
    const { client } = api();
    renderAt(memory, client);
    await screen.findByRole("region", { name: "Формат 1" });
    const nav = screen.getByRole("navigation", { name: "Хлібні крихти" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent).slice(0, 2)).toEqual(["Гроші", "Рахунки"]);
    expect(links[2]!.getAttribute("href")).toBe(card);
    expect(screen.queryByRole("link", { name: "Повернутися до картки рахунку" })).toBeNull();
  });
});
