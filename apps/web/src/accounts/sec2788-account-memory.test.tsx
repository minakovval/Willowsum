import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { A, api, BASE, F, format, memory, ok } from "./eng09-account-memory.test-helper.ts";

/** Security review of PR 2788 (ENG-09@engine FR 6, FR 13): what the memory screen may keep showing. Synthetic data. */
const B = "00000000-0000-4000-8000-000000000002";
const F2 = "00000000-0000-4000-8000-0000000000f2";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

const remove = async (number: number) => {
  fireEvent.click(await screen.findByRole("button", { name: `Видалити формат ${number}` }));
  const dialog = await screen.findByRole("alertdialog", { name: `Видалити формат ${number}?` });
  fireEvent.click(within(dialog).getByRole("button", { name: "Видалити формат" }));
  return dialog;
};

it("ENG-09@engine FR 13: another account's screen keeps nothing of the first while it loads", async () => {
  const { client } = api({
    [`GET /v1/accounts/${B}`]: "network",
    [`GET /v1/import/accounts/${B}/formats`]: "network",
  });
  renderAt(memory, client);
  await screen.findByRole("region", { name: "Формат 1" });
  act(() => {
    window.location.hash = memory.replace(A, B);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
  expect(screen.queryByText(/4417/)).toBeNull();
  await screen.findByText("Не вдалося показати запам’ятоване.", { exact: false });
});

it("ENG-09@engine FR 6: a failed deletion leaves no «Формат видалено» of an earlier one", async () => {
  let there = [format(), format({ id: F2, number: 2 })];
  const { client } = api({
    [`GET ${BASE}`]: () => ok({ items: there }),
    [`DELETE ${BASE}/${F}`]: () => {
      there = there.slice(1);
      return ok({ deleted: 1 });
    },
    [`DELETE ${BASE}/${F2}`]: problem(500, "INTERNAL"),
  });
  renderAt(memory, client);
  await remove(1);
  await screen.findByText("Формат видалено");
  const dialog = await remove(2);
  await within(dialog).findByText("Не вдалося видалити. Спробуйте ще раз.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("region", { name: "Формат 2" })).toBeTruthy();
  expect(screen.queryByText("Формат видалено")).toBeNull();
});

it("ENG-09@engine FR 13: a lost answer to a deletion is told by the list, even when the rights cannot be read", async () => {
  let gone = false;
  const { client } = api({
    [`GET ${BASE}`]: () => ok({ items: gone ? [] : [format()] }),
    "GET /v1/me/permissions": () =>
      gone ? "network" : ok({ role: "owner", permissions: ["household.data.write"] }),
    [`DELETE ${BASE}/${F}`]: () => {
      gone = true;
      return "network";
    },
  });
  renderAt(memory, client);
  await remove(1);
  await screen.findByText("Формат видалено");
  expect(screen.queryByRole("region", { name: "Формат 1" })).toBeNull();
});
