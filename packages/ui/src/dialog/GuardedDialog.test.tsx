import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { GuardedDialog } from "./GuardedDialog.tsx";

/** CMP-21@ds FR 6 for a short form in a plain `Dialog` (synthetic data). */
afterEach(cleanup);

const onClose = vi.fn();
const onSave = vi.fn();
beforeEach(() => {
  onClose.mockClear();
  onSave.mockClear();
});

function Form({ valid = true, error }: { valid?: boolean; error?: string }) {
  const [name, setName] = useState("Дім");
  const [open, setOpen] = useState(true);
  const close = () => {
    onClose();
    setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Відкрити
      </button>
      <GuardedDialog
        open={open}
        onClose={close}
        title="Назва простору"
        closeLabel="Закрити"
        error={error}
        actions={[
          { label: "Скасувати", onClick: close },
          { label: "Готово", variant: "primary", onClick: onSave },
        ]}
        unsaved={{ dirty: name !== "Дім", canSave: valid && name !== "", subject: "changes", onSave }}
      >
        <label>
          Назва
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </GuardedDialog>
    </>
  );
}

const field = () => screen.getByLabelText<HTMLInputElement>("Назва");
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const question = () => screen.getByRole("alertdialog");
const labels = () => [...question().querySelectorAll(".ws-dialog-action")].map((b) => b.textContent?.trim());
const unload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("GuardedDialog", () => {
  it.each(["Скасувати", "Закрити"])("CMP-21@ds FR 6: «%s» without changes closes at once", (name) => {
    render(<Form />);
    press(name);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each(["Скасувати", "Закрити"])(
    "CMP-21@ds FR 6: «%s» with changes turns the same dialog into the question with three actions",
    (name) => {
      render(<Form />);
      type("Квартира");
      press(name);
      expect(onClose).not.toHaveBeenCalled();
      expect(document.querySelectorAll("dialog")).toHaveLength(1);
      expect(within(question()).getByRole("heading", { name: "Зберегти зміни?" })).toBeTruthy();
      expect(question().textContent).toContain("Зміни не збережено.");
      expect(labels()).toEqual(["Редагувати далі", "Не зберігати", "Зберегти"]);
      expect(screen.queryByRole("button", { name: "Закрити" })).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
    },
  );

  it("CMP-21@ds FR 6: Esc asks; a second Esc and «Редагувати далі» return to the kept value, focus in the field", () => {
    render(<Form />);
    type("Квартира");
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.keyDown(question(), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(field().value).toBe("Квартира");
    press("Скасувати");
    expect(document.activeElement?.textContent?.trim()).toBe("Редагувати далі");
    press("Редагувати далі");
    expect(document.activeElement).toBe(field());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("CMP-21@ds FR 6: «Не зберігати» closes; «Зберегти» saves and the form is not closed by the question itself", () => {
    render(<Form />);
    type("Квартира");
    press("Скасувати");
    press("Зберегти");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    press("Не зберігати");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("CMP-21@ds FR 6: nothing can be saved — «Вийти без збереження?» with two actions", () => {
    render(<Form valid={false} />);
    type("Квартира");
    press("Скасувати");
    expect(within(question()).getByRole("heading", { name: "Вийти без збереження?" })).toBeTruthy();
    expect(labels()).toEqual(["Редагувати далі", "Не зберігати"]);
  });

  it("CMP-21@ds FR 6: a failed save is shown in the question", () => {
    render(<Form error="Помилка: не вдалося зберегти" />);
    type("Квартира");
    press("Скасувати");
    expect(within(question()).getByRole("alert").textContent).toContain("Помилка");
  });

  it("CMP-21@ds FR 6: the tab asks only while something is unsaved", () => {
    render(<Form />);
    expect(unload()).toBe(false);
    type("Квартира");
    expect(unload()).toBe(true);
    type("Дім");
    expect(unload()).toBe(false);
  });
});
