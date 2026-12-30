import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { useState } from "react";
import { installMatchMedia } from "../test-utils/matchMedia.ts";
import { Field } from "../field/Field.tsx";
import { FormDialog } from "./FormDialog.tsx";
import type { UnsavedSubject } from "./unsaved.tsx";

/** CMP-21@ds FR 6: the question of a create or edit dialog (UX guide 9.7, 20.1). Synthetic data only. */
function Goal({
  subject = "goal",
  onClose = () => undefined,
  onSubmit = () => undefined,
  error,
}: {
  subject?: UnsavedSubject;
  onClose?: () => void;
  onSubmit?: () => void;
  error?: string;
}) {
  const [name, setName] = useState("");
  return (
    <FormDialog
      open
      subject={subject}
      onClose={onClose}
      title="Нова ціль"
      closeLabel="Закрити"
      fields={[{ id: "name", label: "Назва", required: true, empty: name === "" }]}
      submitLabel="Створити"
      error={error}
      onSubmit={onSubmit}
    >
      {() => (
        <>
          <Field label="Назва" value={name} onChange={setName} />
          <label>
            Нотатка
            <input />
          </label>
        </>
      )}
    </FormDialog>
  );
}

const mount = (ui: React.ReactElement, locale: Locale = "uk") =>
  render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
const type = (name: RegExp, value: string) =>
  fireEvent.input(screen.getByRole("textbox", { name }), { target: { value } });
const press = (name: string) => act(() => screen.getByRole("button", { name }).click());
const buttons = () =>
  within(screen.getByRole("alertdialog"))
    .getAllByRole("button")
    .map((b) => b.textContent);
const variants = () =>
  within(screen.getByRole("alertdialog"))
    .getAllByRole("button")
    .map((b) => b.getAttribute("data-variant"));
const tabAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => installMatchMedia({ width: 1280 }));
afterEach(cleanup);

describe("CMP-21@ds FR 6: what the question says", () => {
  it.each([
    ["uk", "goal", "Ціль не збережено. Якщо не зберегти, введене зникне."],
    ["en", "goal", "The goal is not saved. If you don’t save, what you entered will be lost."],
    ["uk", "rule", "Правило не збережено. Якщо не зберегти, введене зникне."],
  ] as const)("CMP-21@ds AC26 (%s): names the %s", (locale, subject, text) => {
    mount(<Goal subject={subject} />, locale);
    type(/Назва/, "Відпустка");
    press(locale === "en" ? "Cancel" : "Скасувати");
    expect(screen.getByRole("alertdialog").textContent).toContain(text);
    expect(buttons()).toHaveLength(3);
    // Only «Зберегти» is filled: the refusal beside it is not a danger button (UX guide 7.1, 7.6).
    expect(variants()).toEqual(["secondary", "secondary", "primary"]);
  });

  it("CMP-21@ds AC31: a form that cannot be saved — «Вийти без збереження?» with two actions; Esc returns to the form", () => {
    mount(<Goal />);
    type(/Нотатка/, "на літо");
    press("Скасувати");
    const dialog = screen.getByRole("alertdialog", { name: "Вийти без збереження?" });
    expect(buttons()).toEqual(["Редагувати далі", "Не зберігати"]);
    expect(variants()).toEqual(["secondary", "danger"]);
    expect(dialog.textContent).toContain("Якщо вийти, введене зникне.");
    expect(dialog.textContent).not.toContain("заповніть");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Нова ціль" })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: /Нотатка/ }).value).toBe("на літо");
  });

  it("CMP-21@ds AC29: «Зберегти» submits the form, and a failed save is shown in the question", () => {
    const submit = vi.fn();
    const view = mount(<Goal onSubmit={submit} />);
    type(/Назва/, "Відпустка");
    press("Скасувати");
    press("Зберегти");
    expect(submit).toHaveBeenCalledTimes(1);
    view.rerender(
      <I18nProvider initialLocale="uk">
        <Goal onSubmit={submit} error="Помилка: не вдалося зберегти." />
      </I18nProvider>,
    );
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toContain("Помилка");
  });

  it("CMP-21@ds AC28: closing the tab asks only while the form differs from what it opened with", () => {
    const view = mount(<Goal />);
    expect(tabAsks()).toBe(false);
    type(/Назва/, "Відпустка");
    expect(tabAsks()).toBe(true);
    type(/Назва/, "");
    expect(tabAsks()).toBe(false);
    type(/Нотатка/, "а");
    expect(tabAsks()).toBe(true);
    view.unmount();
    expect(tabAsks()).toBe(false);
  });
});
