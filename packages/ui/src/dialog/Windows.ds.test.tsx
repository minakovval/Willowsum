import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Dialog } from "./Dialog.tsx";
import { FormDialog } from "./FormDialog.tsx";

/** Release ds, row C5b: DS-14@ds on the three dialogs. Synthetic texts only. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const dialogEl = () => document.querySelector<HTMLDialogElement>("dialog.ws-dialog");

type Kind = "Dialog" | "ConfirmDialog" | "FormDialog";

function Page({ kind }: { kind: Kind }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const windows: Record<Kind, ReactNode> = {
    Dialog: (
      <Dialog
        open={open}
        onClose={close}
        title="Нова витрата"
        closeLabel="Закрити"
        actions={[{ label: "Скасувати", onClick: close }]}
      />
    ),
    ConfirmDialog: (
      <ConfirmDialog
        open={open}
        onClose={close}
        title="Видалити витрату?"
        text="Її не буде в звітах."
        closeLabel="Закрити"
        cancelLabel="Скасувати"
        confirmLabel="Видалити"
        onConfirm={close}
      />
    ),
    FormDialog: open ? (
      <FormDialog
        open
        title="Нова ціль"
        submitLabel="Додати ціль"
        dirty={false}
        onClose={close}
        onSubmit={close}
        fields={[{ id: "name", label: "Назва", empty: true }]}
      >
        {() => <input type="text" aria-label="Назва" />}
      </FormDialog>
    ) : null,
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Відкрити
      </button>
      {windows[kind]}
    </>
  );
}

describe("DS-14@ds dialogs", () => {
  it.each(["Dialog", "ConfirmDialog", "FormDialog"] as const)(
    "DS-14@ds AC2: Esc closes the %s and focus returns to the button that opened it",
    (kind) => {
      render(<Page kind={kind} />);
      const opener = screen.getByRole("button", { name: "Відкрити" });
      opener.focus();
      act(() => opener.click());
      expect(dialogEl()).not.toBeNull();
      expect(document.activeElement).not.toBe(opener);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(dialogEl()).toBeNull();
      expect(document.activeElement).toBe(opener);
    },
  );

  it("DS-14@ds EC1: the opener was redrawn while the dialog was open — focus returns to the new element with the same role and name", () => {
    function Redrawn() {
      const [open, setOpen] = useState(false);
      const [gen, setGen] = useState(0);
      return (
        <>
          <button type="button" key={gen} onClick={() => setOpen(true)}>
            Відкрити
          </button>
          <button type="button" onClick={() => setGen(1)}>
            Перемалювати
          </button>
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            title="Нова витрата"
            closeLabel="Закрити"
            actions={[{ label: "Скасувати", onClick: () => setOpen(false) }]}
          />
        </>
      );
    }
    render(<Redrawn />);
    const old = screen.getByRole("button", { name: "Відкрити" });
    old.focus();
    act(() => old.click());
    act(() => screen.getByRole("button", { name: "Перемалювати", hidden: true }).click());
    const fresh = screen.getByRole("button", { name: "Відкрити", hidden: true });
    expect(old.isConnected).toBe(false);
    fireEvent.keyDown(dialogEl()!, { key: "Escape" });
    expect(dialogEl()).toBeNull();
    expect(document.activeElement).toBe(fresh);
  });
});
