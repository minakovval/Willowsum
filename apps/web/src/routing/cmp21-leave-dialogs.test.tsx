import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "@willowsum/i18n";
import { colors } from "@willowsum/ui";
import { SetOpeningBalanceDialog } from "../accounts/SetOpeningBalanceDialog.tsx";
import { UpdateBalanceDialog } from "../accounts/UpdateBalanceDialog.tsx";
import type { AccountDetail } from "../accounts/card.ts";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem } from "../auth/testing.tsx";
import type { Category, Tree } from "../categories/api.ts";
import { AppearanceDialog } from "../categories/dialogs.tsx";
import { GroupOrderDialog } from "../planning/budget/GroupOrderDialog.tsx";
import { ContributeButton } from "../planning/goals/ContributePopover.tsx";
import type { Goal } from "../planning/goals/model.ts";
import type { Transaction } from "../transactions/api.ts";
import { BulkDialog } from "../transactions/BulkDialog.tsx";
import {
  CategoryChangeDialog,
  DescriptionDialog,
  MerchantDialog,
  TypeDialog,
} from "../transactions/DetailEdits.tsx";
import { QuickCategory } from "../transactions/NewTransactionDialog.tsx";
import { SplitDialog } from "../transactions/SplitDialog.tsx";

/**
 * CMP-21@ds FR 6 in the short dialogs of the web app: closing with something entered asks, without it closes at once.
 * The question itself (actions, focus, `beforeunload`) is covered in packages/ui. Synthetic data only.
 */
const TODAY = "2026-03-10";
const ID = "00000000-0000-4000-8000-000000000101";

afterEach(cleanup);

function mount(node: ReactNode, handlers: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(handlers);
  render(
    <I18nProvider>
      <AuthApiProvider value={api.client}>{node}</AuthApiProvider>
    </I18nProvider>,
  );
  return api;
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const question = () => screen.getByRole("alertdialog");
const actions = () => [...question().querySelectorAll(".ws-dialog-action")].map((b) => b.textContent?.trim());
const THREE = ["Редагувати далі", "Не зберігати", "Зберегти"];
const TWO = ["Редагувати далі", "Не зберігати"];

/** The question names `sentence` with `buttons`; «Не зберігати» then gives up. */
function asksThenDiscards(sentence: string, buttons: readonly string[], closed: () => void) {
  expect(question().textContent).toContain(sentence);
  expect(actions()).toEqual(buttons);
  expect(closed).not.toHaveBeenCalled();
  press("Не зберігати");
  expect(closed).toHaveBeenCalledTimes(1);
}

const account = {
  id: ID,
  group: "cash",
  name: "Поточний",
  institution: null,
  number: null,
  source: "manual",
  currencies: [{ currency: "EUR", balance: { amount: "100.00", currency: "EUR" }, balanceDate: TODAY }],
} as unknown as AccountDetail;

const transaction = {
  id: ID,
  type: "expense",
  date: "2026-03-01",
  amount: { amount: "-120.00", currency: "EUR" },
  counterparty: "Крамниця",
  description: null,
  split: null,
} as unknown as Transaction;

/** A press that starts and ends on the backdrop of the open dialog. */
const backdrop = () => {
  const dialog = document.querySelector("dialog")!;
  fireEvent.mouseDown(dialog);
  fireEvent.click(dialog);
};

describe("CMP-21@ds FR 6: balance dialogs", () => {
  const BALANCE = [
    [
      "«Оновити залишок»",
      (onCancel: () => void) => (
        <UpdateBalanceDialog
          account={account}
          today={TODAY}
          onCancel={onCancel}
          onUpdated={vi.fn()}
          onGone={vi.fn()}
        />
      ),
    ],
    [
      "«Вказати залишок»",
      (onCancel: () => void) => (
        <SetOpeningBalanceDialog
          account={account}
          currency="EUR"
          today={TODAY}
          onCancel={onCancel}
          onSet={vi.fn()}
          onGone={vi.fn()}
        />
      ),
    ],
  ] as const;

  it.each(BALANCE)(
    "CMP-21@poc: %s has «✕»; it and a press on the backdrop close an empty form and ask after a typed amount",
    (_, dialog) => {
      const empty = vi.fn();
      mount(dialog(empty));
      press("Закрити");
      backdrop();
      expect(empty).toHaveBeenCalledTimes(2);
      cleanup();
      const onCancel = vi.fn();
      mount(dialog(onCancel));
      type(/залишок/i, "150");
      for (const leave of [() => press("Закрити"), backdrop]) {
        leave();
        expect(question().textContent).toContain("Залишок не збережено.");
        expect(within(question()).queryByRole("button", { name: "Закрити" })).toBeNull();
        press("Редагувати далі");
      }
      expect(onCancel).not.toHaveBeenCalled();
    },
  );

  it.each(BALANCE)(
    "CMP-21@ds FR 6: %s asks after a typed amount and closes at once without one",
    (_, dialog) => {
      const empty = vi.fn();
      mount(dialog(empty));
      press("Скасувати");
      expect(empty).toHaveBeenCalledTimes(1);
      cleanup();
      const onCancel = vi.fn();
      mount(dialog(onCancel));
      type(/залишок/i, "150");
      press("Скасувати");
      asksThenDiscards("Залишок не збережено.", THREE, onCancel);
    },
  );

  it("CMP-21@ds FR 6: «Зберегти» of the question sends the balance; a refused amount is told there", async () => {
    const api = mount(
      <UpdateBalanceDialog
        account={account}
        today={TODAY}
        onCancel={vi.fn()}
        onUpdated={vi.fn()}
        onGone={vi.fn()}
      />,
      { [`POST /v1/accounts/${ID}/balance`]: problem(500, "INTERNAL") },
    );
    type(/залишок/i, "150");
    press("Скасувати");
    press("Зберегти");
    await waitFor(() => expect(within(question()).getByRole("alert")).toBeTruthy());
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    press("Редагувати далі");
    expect(field(/залишок/i).value).toContain("150");
  });
});

describe("CMP-21@ds FR 6: dialogs of one transaction", () => {
  it("CMP-21@ds FR 6: «Змінити опис» asks about a changed description; too long a one cannot be saved", () => {
    const onClose = vi.fn();
    mount(<DescriptionDialog transaction={transaction} onClose={onClose} onSaved={vi.fn()} />);
    type(/Опис/, "х".repeat(2001));
    press("Закрити");
    expect(within(question()).getByRole("heading", { name: "Вийти без збереження?" })).toBeTruthy();
    asksThenDiscards("Опис не збережено.", TWO, onClose);
  });

  it("CMP-21@ds FR 6: «Змінити отримувача» asks about a changed name", () => {
    const onClose = vi.fn();
    mount(<MerchantDialog transaction={transaction} merchant={null} onClose={onClose} onSaved={vi.fn()} />);
    type(/Назва/, "Крамниця біля дому");
    press("Скасувати");
    asksThenDiscards("Назву отримувача / платника не збережено.", THREE, onClose);
  });

  it("CMP-21@ds FR 6: «Змінити категорію» asks only when the choice differs", async () => {
    const onClose = vi.fn();
    mount(
      <CategoryChangeDialog
        transaction={transaction}
        merchant="Крамниця"
        currentId={null}
        currentSource="manual"
        rulesOn={false}
        onClose={onClose}
        onSaved={vi.fn()}
      />,
      {
        "GET /v1/categories": {
          status: 200,
          body: {
            groups: [
              {
                id: "g1",
                name: "Дім",
                kind: "expense",
                categories: [{ id: "c1", name: "Ремонт", hidden: false }],
              },
            ],
          },
        },
      },
    );
    await screen.findByRole("dialog");
    const trigger = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("dialog button[aria-haspopup]");
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("option", { name: /Ремонт/ }));
    press("Скасувати");
    asksThenDiscards("Зміну категорії не збережено.", THREE, onClose);
  });

  it("CMP-21@ds FR 6: «Змінити тип» asks once another type is chosen, not before", () => {
    const onClose = vi.fn();
    mount(<TypeDialog transaction={transaction} refund={false} onClose={onClose} onSaved={vi.fn()} />);
    press("Скасувати");
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: "Дохід" }));
    press("Скасувати");
    asksThenDiscards("Новий тип не збережено.", THREE, onClose);
  });

  it("CMP-21@ds FR 6: «Нова категорія» asks about a typed name", () => {
    const onCancel = vi.fn();
    mount(
      <QuickCategory
        groups={[{ id: "g1", name: "Дім", kind: "expense" } as never]}
        onCancel={onCancel}
        onCreated={vi.fn()}
      />,
    );
    type(/Назва/, "Сад");
    press("Скасувати");
    asksThenDiscards("Категорію не збережено.", THREE, onCancel);
  });

  const split = (onClose: () => void, onSave = vi.fn()) =>
    mount(
      <SplitDialog
        transaction={transaction}
        summary="Крамниця · −120,00 €"
        categories={[{ id: "c1", name: "Ремонт", kind: "expense" } as never]}
        today={TODAY}
        onSave={onSave}
        onSaved={vi.fn()}
        onClose={onClose}
      />,
    );

  it("CMP-21@ds FR 6: «Розділити транзакцію» unchanged closes at once by «✕», «Скасувати» and Esc", () => {
    const onClose = vi.fn();
    split(onClose);
    press("Скасувати");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("CMP-21@ds FR 6: «Розділити транзакцію» with a typed part asks with two actions; «Редагувати далі» keeps it and its focus", () => {
    const onClose = vi.fn();
    split(onClose);
    const amount = screen.getAllByRole<HTMLInputElement>("textbox")[0]!;
    fireEvent.change(amount, { target: { value: "20" } });
    amount.focus();
    fireEvent.keyDown(amount, { key: "Escape" });
    expect(question().textContent).toContain("Поділ транзакції не збережено.");
    expect(actions()).toEqual(TWO);
    press("Редагувати далі");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(amount.value).toContain("20");
    expect(document.activeElement).toBe(amount);
    press("Скасувати");
    asksThenDiscards("Поділ транзакції не збережено.", TWO, onClose);
  });

  it("CMP-21@ds FR 6: a mass change with a typed value asks; an empty one closes at once", async () => {
    const onClose = vi.fn();
    mount(
      <BulkDialog
        action="addTags"
        count={2}
        selection={{ kind: "ids", ids: [ID] }}
        names={new Map()}
        onClose={onClose}
        onStarted={vi.fn()}
      />,
      {
        "POST /v1/bulk-actions/preview": {
          status: 200,
          body: {
            action: "transactions.add-tags",
            count: 2,
            changes: 2,
            skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
            examples: [],
            background: false,
            undoable: true,
          },
        },
      },
    );
    press("Скасувати");
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    type(/Теги/, "дім");
    await screen.findByText(/Зміниться 2/);
    press("Скасувати");
    asksThenDiscards("Масову зміну не застосовано.", THREE, onClose);
    // The dialog's component stays mounted for the next run: the given-up value is gone.
    await waitFor(() => expect(field(/Теги/).value).toBe(""));
  });
});

describe("CMP-21@ds FR 6: planning and categories", () => {
  const goal = {
    id: ID,
    name: "Відпустка",
    collected: { amount: "100.00", currency: "EUR" },
    target: { amount: "1000.00", currency: "EUR" },
    part: { kind: "manual" },
  } as unknown as Goal;

  it("CMP-21@ds FR 6: «Внести» with an amount asks on «Скасувати», Esc and a press outside; without one it just closes", async () => {
    mount(<ContributeButton goal={goal} today={TODAY} onAdded={vi.fn()} />);
    press(/Внести/);
    press("Скасувати");
    expect(screen.queryByRole("dialog")).toBeNull();
    press(/Внести/);
    type(/Сума/, "25");
    for (const leave of [
      () => press("Скасувати"),
      () => fireEvent.keyDown(field(/Сума/), { key: "Escape" }),
      () => fireEvent.pointerDown(document.body),
    ]) {
      await act(async () => leave());
      expect(question().textContent).toContain("Внесок не збережено.");
      expect(actions()).toEqual(THREE);
      await act(async () => press("Редагувати далі"));
      expect(field(/Сума/).value).toContain("25");
    }
    await act(async () => press("Скасувати"));
    await act(async () => press("Не зберігати"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("CMP-21@ds FR 6, CMP-02@ds AC42: «Внести» with a refused date asks and does not offer to save the earlier one", async () => {
    mount(<ContributeButton goal={goal} today={TODAY} onAdded={vi.fn()} />);
    press(/Внести/);
    type(/Сума/, "25");
    fireEvent.paste(field(/Дата/), { clipboardData: { getData: () => "31.2.2026" } });
    await act(async () => press("Скасувати"));
    expect(actions()).toEqual(TWO);
    await act(async () => press("Редагувати далі"));
    // The form is back with the date it keeps, seen in the field: now it may be saved.
    expect(field(/Сума/).value).toContain("25");
    await act(async () => press("Скасувати"));
    expect(actions()).toEqual(THREE);
  });

  it("CMP-21@ds FR 6: «Змінити порядок» asks once a group has moved", () => {
    const onClose = vi.fn();
    const groups = [
      { id: "a", name: "Дім", kind: "expense" },
      { id: "b", name: "Їжа", kind: "expense" },
    ] as unknown as Tree["groups"];
    mount(<GroupOrderDialog groups={groups} open onClose={onClose} onDone={vi.fn()} />);
    press("Скасувати");
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    press(/Дім.*нижче|Вниз.*Дім|Дім.*вниз/i);
    press("Скасувати");
    asksThenDiscards("Новий порядок груп не збережено.", THREE, onClose);
  });

  it("CMP-21@ds FR 6: «Іконка і колір» asks once another colour is chosen", () => {
    const onClose = vi.fn();
    const category = {
      id: "c1",
      name: "Ремонт",
      icon: "shapes",
      color: colors["chart-cat-1"].light,
      iconTone: "white",
    };
    const other = { ...category, id: "c2", name: "Сад", color: colors["chart-cat-2"].light };
    const tree = {
      groups: [{ id: "g1", name: "Дім", kind: "expense", categories: [category, other] }],
    } as unknown as Tree;
    mount(
      <AppearanceDialog
        category={category as unknown as Category}
        tree={tree}
        onClose={onClose}
        onDone={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("radio", { name: /Сад/ }).at(-1)!);
    press("Скасувати");
    asksThenDiscards("Іконку й колір не збережено.", THREE, onClose);
  });
});
