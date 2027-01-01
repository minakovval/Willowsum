import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { A, api, BASE, F, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** Security review of PR 2792 (ENG-09@engine FR 7, FR 13): which import is cancelled and what the screen says. Synthetic data. */
const A2 = "00000000-0000-4000-8000-000000000002";
const id = (n: number) => `00000000-0000-4000-8000-0000000000b${n}`;
const item = (n: number, over = {}) => ({
  batchId: id(n),
  fileId: `00000000-0000-4000-8000-0000000000c${n}`,
  fileName: `synthetic-${n}.csv`,
  accountId: A,
  appliedAt: `2026-06-0${n}T09:00:00Z`,
  transactions: 4,
  cancellable: true,
  ...over,
});
const side = { keep: [], remove: [] };
const SIDE = { accounts: side, categories: side, groups: side, wallets: side };
const counts = {
  batch: {},
  rollback: {
    transactions: 4,
    changed: 0,
    transfers: 0,
    skippedLater: 0,
    pairs: 0,
    removal: { keepChanged: SIDE, all: SIDE },
  },
};
const applied = { state: "applied", rollbackUntil: "2099-01-31T09:00:00Z", cancelAllowed: true };
const AFFECTED = `GET ${BASE}/${F}/affected-imports`;
const PUT = `PUT ${BASE}/${F}/fields/dateOrder`;
const change = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Порядок дати, Формат 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
  fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
};
const cancel = async (n: number) =>
  fireEvent.click(await screen.findByRole("button", { name: `Скасувати імпорт: synthetic-${n}.csv` }));
const confirmButton = async () => {
  const b = within(await screen.findByRole("dialog"))
    .getAllByRole("button")
    .at(-1)!;
  await waitFor(() => expect(b.getAttribute("aria-disabled")).toBeNull());
  return b;
};
const posts = (calls: { method: string; path: string }[]) =>
  calls.filter((c) => c.method === "POST").map((c) => c.path);

beforeEach(() => {
  resetAuthState();
  installMatchMedia({});
  window.sessionStorage.clear();
});

it("ENG-09@engine FR 7: pressing twice cancels the chosen import once and no other", async () => {
  const { client, calls } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1), item(2)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: ok(applied),
    [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
    [`POST /v1/import/batches/${id(1)}/rollback`]: ok({}),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  const b = await confirmButton();
  fireEvent.click(b);
  fireEvent.click(b);
  await screen.findByText("імпорт скасовано");
  expect(posts(calls)).toEqual([`/v1/import/batches/${id(1)}/rollback`]);
  const row = (n: number) => within(screen.getByText(`synthetic-${n}.csv`).closest("li")!);
  expect(row(1).getByText("імпорт скасовано")).toBeTruthy();
  expect(row(2).getByRole("button", { name: /^Скасувати імпорт/ })).toBeTruthy();
});

it("ENG-09@engine FR 7: an account opened next shows nothing of the one before, also when its answer comes late", async () => {
  let answer: (r: unknown) => void = () => undefined;
  const late = new Promise((r) => (answer = r));
  const { client, calls } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: (() => late) as never,
    [`GET /v1/accounts/${A2}`]: problem(500, "INTERNAL"),
    [`GET /v1/import/accounts/${A2}/formats`]: ok({ items: [] }),
  });
  renderAt(memory, client);
  await change();
  await waitFor(() => expect(calls.some((c) => c.path.endsWith("/affected-imports"))).toBe(true));
  act(() => {
    window.location.hash = `#/money/accounts/${A2}/memory`;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() =>
    expect(calls.some((c) => c.path.includes(A2) && c.path.endsWith("/formats"))).toBe(true),
  );
  await act(async () => {
    answer(ok({ items: [item(1)], more: false }));
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(document.body.textContent).not.toContain("synthetic-1");
});

it("ENG-09@engine FR 7: shown imports of one account go when another is opened", async () => {
  const { client, calls } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1)], more: false }),
    [`GET /v1/accounts/${A2}`]: problem(500, "INTERNAL"),
    [`GET /v1/import/accounts/${A2}/formats`]: ok({ items: [] }),
  });
  renderAt(memory, client);
  await change();
  await screen.findByText("synthetic-1.csv");
  act(() => {
    window.location.hash = `#/money/accounts/${A2}/memory`;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() =>
    expect(calls.some((c) => c.path.includes(A2) && c.path.endsWith("/formats"))).toBe(true),
  );
  expect(screen.queryByText("synthetic-1.csv")).toBeNull();
});

it("ENG-09@engine FR 7: a reader without the right to write asks for no imports and has no button", async () => {
  const { client, calls } = api({}, { write: false });
  renderAt(memory, client);
  await screen.findByText("Формат 1");
  await new Promise((r) => setTimeout(r, 30));
  expect(calls.some((c) => c.path.endsWith("/affected-imports"))).toBe(false);
  expect(screen.queryByRole("button", { name: /Скасувати імпорт|Змінити:/ })).toBeNull();
});

it("ENG-09@engine FR 7: while one cancellation opens, another cannot be asked for", async () => {
  let answer: (r: unknown) => void = () => undefined;
  const { client, calls } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1), item(2)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: (() => new Promise((r) => (answer = r))) as never,
    [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
    [`GET /v1/import/batches/${id(2)}`]: ok(applied),
    [`GET /v1/import/batches/${id(2)}/rollback`]: ok(counts),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  await cancel(2);
  await act(async () => answer(ok(applied)));
  await confirmButton();
  expect(calls.some((c) => c.path.startsWith(`/v1/import/batches/${id(2)}`))).toBe(false);
});

it("ENG-09@engine FR 7: an import no longer applied opens no cancellation", async () => {
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: ok({ ...applied, state: "cancelled" }),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  await screen.findByText("Скасувати цей імпорт не можна");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("ENG-09@engine FR 7: after a second change the late answer to the first does not replace the list", async () => {
  let answer: (r: unknown) => void = () => undefined;
  let asked = 0;
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [`PUT ${BASE}/${F}/fields/delimiter`]: ok(format({ version: 5 })),
    [AFFECTED]: (() => {
      asked += 1;
      return asked === 1 ? new Promise((r) => (answer = r)) : ok({ items: [item(2)], more: false });
    }) as never,
  });
  renderAt(memory, client);
  await change();
  await waitFor(() => expect(asked).toBe(1));
  fireEvent.click(await screen.findByRole("button", { name: "Змінити: Роздільник колонок, Формат 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Питати щоразу" }));
  fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
  await screen.findByText("synthetic-2.csv");
  await act(async () => {
    answer(ok({ items: [item(1)], more: false }));
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(screen.queryByText("synthetic-1.csv")).toBeNull();
  expect(screen.getByText("synthetic-2.csv")).toBeTruthy();
});

it.each([
  ["no answer", "network" as const],
  ["503", problem(503, "INTERNAL")],
])(
  "ENG-09@engine FR 7: %s to a cancellation the server may still finish is told as unknown",
  async (_, reply) => {
    const { client } = api({
      [PUT]: ok(format({ version: 4 })),
      [AFFECTED]: ok({ items: [item(1)], more: false }),
      [`GET /v1/import/batches/${id(1)}`]: ok(applied),
      [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
      [`POST /v1/import/batches/${id(1)}/rollback`]: reply,
    });
    renderAt(memory, client);
    await change();
    await cancel(1);
    fireEvent.click(await confirmButton());
    await screen.findByText(/^Невідомо, чи скасовано імпорт/);
    expect(document.body.textContent).not.toMatch(/Імпорт не скасовано/);
  },
);

it("ENG-09@engine FR 7: a person whose right to cancel was taken is not offered the cancellation", async () => {
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: ok({ ...applied, cancelAllowed: false }),
    [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  await screen.findByText("Скасувати цей імпорт не можна");
});

it("ENG-09@engine FR 7: the row and the dialog name the import by the same moment", async () => {
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: ok(applied),
    [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  const title = plain((await screen.findByRole("dialog")).textContent).match(/імпорт від (.+?)\?/)![1]!;
  expect(plain(screen.getByText("synthetic-1.csv").closest("li")!.textContent)).toContain(title);
});

it("ENG-09@engine FR 7: an import of two affected files is one row with both names, one count and one button", async () => {
  const two = item(1, { fileId: "00000000-0000-4000-8000-0000000000c9", fileName: "synthetic-9.csv" });
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1), two], more: false }),
  });
  renderAt(memory, client);
  await change();
  const button = await screen.findByRole("button", {
    name: "Скасувати імпорт: synthetic-1.csv, synthetic-9.csv",
  });
  expect(screen.getAllByRole("button", { name: /^Скасувати імпорт/ })).toHaveLength(1);
  const row = button.closest("li")!;
  expect([...row.querySelectorAll("bdi")].map((b) => b.textContent)).toEqual([
    "synthetic-1.csv",
    "synthetic-9.csv",
  ]);
  expect(plain(row.textContent).match(/Транзакцій в імпорті: 4/g)).toHaveLength(1);
});

it.each([
  ["rolled-back", "імпорт скасовано"],
  ["cancelled", "Скасувати цей імпорт не можна"],
])(
  "ENG-09@engine FR 7: the button of an import found %s goes and the focus moves to the list heading",
  async (state, told) => {
    const { client } = api({
      [PUT]: ok(format({ version: 4 })),
      [AFFECTED]: ok({ items: [item(1)], more: false }),
      [`GET /v1/import/batches/${id(1)}`]: ok({ ...applied, state }),
    });
    renderAt(memory, client);
    await change();
    await cancel(1);
    await screen.findByText(told);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Раніше додано за старою відповіддю" }),
      ),
    );
  },
);

it("ENG-09@engine FR 7: only the row being opened is busy", async () => {
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1), item(2)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: (() => new Promise(() => undefined)) as never,
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  const button = (n: number) => screen.getByRole("button", { name: `Скасувати імпорт: synthetic-${n}.csv` });
  expect(button(1).getAttribute("aria-busy")).toBe("true");
  expect(button(2).getAttribute("aria-busy")).toBeNull();
});

it("ENG-09@engine FR 7: an expired cancellation closes the row with no retry", async () => {
  const { client } = api({
    [PUT]: ok(format({ version: 4 })),
    [AFFECTED]: ok({ items: [item(1)], more: false }),
    [`GET /v1/import/batches/${id(1)}`]: ok(applied),
    [`GET /v1/import/batches/${id(1)}/rollback`]: ok(counts),
    [`POST /v1/import/batches/${id(1)}/rollback`]: problem(409, "IMPORT_ROLLBACK_EXPIRED"),
  });
  renderAt(memory, client);
  await change();
  await cancel(1);
  fireEvent.click(await confirmButton());
  await screen.findByText("Скасувати цей імпорт не можна");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull();
  expect(document.body.textContent).not.toMatch(/Спробуйте ще раз/);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Раніше додано за старою відповіддю" }),
    ),
  );
});
