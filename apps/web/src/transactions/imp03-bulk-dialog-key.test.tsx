import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, type Reply } from "../auth/testing.tsx";
import { BulkDialog } from "./BulkDialog.tsx";

/** DAT-03@poc, ARC-07 FR 4: the run of the shared dialog as «Транзакції» use it. Synthetic data only. */
const id = "00000000-0000-4000-8000-000000000101";

afterEach(cleanup);

function open(answers: (() => Reply | Promise<Reply>)[]) {
  const api = fakeApi({
    "POST /v1/bulk-actions/preview": {
      status: 200,
      body: {
        action: "transactions.add-tags",
        count: 1,
        changes: 1,
        skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
        examples: [],
        background: false,
        undoable: true,
      },
    },
    "POST /v1/bulk-actions": () => answers.shift()!(),
  });
  const post = vi.spyOn(api.client, "POST");
  const onClose = vi.fn();
  const onStarted = vi.fn();
  render(
    <I18nProvider>
      <AuthApiProvider value={api.client}>
        <BulkDialog
          action="addTags"
          count={1}
          selection={{ kind: "ids", ids: [id] }}
          names={new Map()}
          onClose={onClose}
          onStarted={onStarted}
        />
      </AuthApiProvider>
    </I18nProvider>,
  );
  const keys = () =>
    (post.mock.calls as unknown as [string, unknown][])
      .filter(([path]) => path === "/v1/bulk-actions")
      .map(
        ([, init]) =>
          (init as { params: { header: { "Idempotency-Key": string } } }).params.header["Idempotency-Key"],
      );
  const run = async () => {
    const button = screen.getByRole("button", { name: "Додати теги" });
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled") ?? String((button as HTMLButtonElement).disabled)).toBe(
        "false",
      ),
    );
    fireEvent.click(button);
  };
  const type = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  return { keys, run, type, onClose, onStarted };
}

describe("DAT-03@poc: the run of a bulk action", () => {
  it("ARC-07 FR 4: «Спробувати ще раз» repeats the key; another value takes a new one", async () => {
    const failed = () => problem(500, "INTERNAL");
    const d = open([failed, failed, failed]);
    d.type("дім");
    await d.run();
    fireEvent.click(await screen.findByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(d.keys()).toHaveLength(2));
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    d.type("дім, сад");
    await d.run();
    await waitFor(() => expect(d.keys()).toHaveLength(3));
    const [first, retry, changed] = d.keys();
    expect(first).toBeTruthy();
    expect(retry).toBe(first);
    expect(changed).not.toBe(first);
  });

  it("Escape does not close the dialog while the action is being started", async () => {
    let answer: (r: Reply) => void = () => undefined;
    const d = open([() => new Promise<Reply>((resolve) => (answer = resolve))]);
    d.type("дім");
    await d.run();
    await waitFor(() => expect(d.keys()).toHaveLength(1));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(d.onClose).not.toHaveBeenCalled();
    answer(problem(500, "INTERNAL"));
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    // CMP-21@ds FR 6: the typed tags are not applied, so Esc asks first.
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(d.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Не зберігати" }));
    expect(d.onClose).toHaveBeenCalledTimes(1);
  });
});
