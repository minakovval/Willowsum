import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { LeaveOutErrors, PER_REQUEST, type LeaveOutHandle } from "./leaveOut.tsx";
import { createRef, type ComponentProps } from "react";

/**
 * IMP-01@PoC FR 11: all rows with an error are left out, and brought back, in one confirmed action. Invented rows only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const PATH = `/v1/import/batches/${BATCH}`;

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
const summary = (errors: number, leftOut: number) => ({
  rowCount: errors,
  files: [{ fileId: F1, rows: range(2, errors), leftOut: range(2 + errors, leftOut) }],
  accounts:
    errors === 0
      ? []
      : [
          {
            fileId: F1,
            accountId: ACCOUNT,
            name: "Назва з файлу",
            rows: errors - 1,
            sums: [
              { currency: "EUR", income: "0", expense: "-120.50" },
              { currency: "USD", income: "30", expense: "0" },
            ],
            unknownAmountRows: 3,
            unknownCurrencyRows: 2,
          },
          {
            fileId: F1,
            accountId: null,
            name: null,
            rows: 1,
            sums: [],
            unknownAmountRows: 1,
            unknownCurrencyRows: 0,
          },
        ],
});

interface Options {
  errors?: number;
  leftOut?: number;
  fail?: (call: Call) => boolean;
  accounts?: Reply;
  props?: Partial<ComponentProps<typeof LeaveOutErrors>>;
  /** Rows with an error in a second file. */
  second?: number;
}

function setup({ errors = 23, leftOut = 0, fail, accounts, props, second = 0 }: Options = {}) {
  const state = { errors, leftOut };
  const changed = vi.fn();
  const api = fakeApi({
    [`GET ${PATH}/error-rows`]: () => {
      const body = summary(state.errors, state.leftOut);
      if (second > 0) {
        body.rowCount += second;
        body.files.push({ fileId: F2, rows: range(900, second), leftOut: [] });
        body.accounts.push({ ...body.accounts[1]!, fileId: F2, rows: second });
      }
      return { status: 200, body };
    },
    "GET /v1/accounts": () =>
      accounts ?? {
        status: 200,
        body: { items: [{ id: ACCOUNT, name: "Картка «Тест»", status: "active" }], nextCursor: null },
      },
    [`POST ${PATH}/decisions`]: (c) => {
      if (fail?.(c)) return problem(500, "INTERNAL_ERROR");
      const sent = (c.body as { decisions: { action: string }[] }).decisions;
      const moved = sent.length;
      if (sent[0]?.action === "exclude") {
        state.errors -= moved;
        state.leftOut += moved;
      } else {
        state.errors += moved;
        state.leftOut -= moved;
      }
      return { status: 200, body: { saved: moved } };
    },
  });
  const view = (
    <I18nProvider>
      <AuthApiProvider value={api.client}>
        <LeaveOutErrors
          batchId={BATCH}
          fileNames={new Map([[F1, "bank.csv"]])}
          round={0}
          onChanged={changed}
          {...props}
        />
      </AuthApiProvider>
    </I18nProvider>
  );
  render(view);
  const posts = () => api.calls.filter((c) => c.method === "POST");
  return { ...api, posts, changed };
}

const button = (name: RegExp) => screen.findByRole("button", { name });
const LEAVE = /Пропустити всі рядки з помилкою/;
const UNDO = /Повернути пропущені рядки/;

beforeAll(() => installMatchMedia());
afterEach(() => {
  cleanup();
  resetAuthState();
});

describe("IMP-01@poc FR 11: rows with an error are left out in one action", () => {
  it("IMP-01@poc FR 11: nothing is written before the confirmation, which names the count, accounts, sums, unknown sums and the balances", async () => {
    const { posts } = setup();
    fireEvent.click(await button(LEAVE));
    const dialog = await screen.findByRole("dialog");
    const text = plain(dialog.textContent ?? "");
    expect(text).toContain("Буде пропущено: 23 рядки");
    expect(text).toContain("Картка «Тест»: 22 рядки");
    expect(text).toContain("витрати 120,50 €");
    expect(text).toContain("надходження 30,00 $");
    expect(text).toContain("Суму не прочитано: 3 рядки. Ця сума невідома.");
    expect(text).toContain("Валюту не визначено: 2 рядки");
    // A row of an unknown account stands under the file's name; its sum is never shown as 0.
    expect(text).toContain("bank.csv: 1 рядок");
    expect(text).not.toMatch(/(^|\s)0,00/);
    expect(text).toContain("Залишки рахунків після цього можуть не збігатися з банком.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(0);
  });

  it("IMP-01@poc FR 11: more rows than one request takes are sent in parts, then brought back the same way", async () => {
    const user = userEvent.setup();
    const many = PER_REQUEST + 50;
    const { posts, changed } = setup({ errors: many });
    await user.click(await button(LEAVE));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Пропустити" }));
    expect(await screen.findByText(new RegExp(`Пропущено: ${many}\\s+рядків`))).toBeTruthy();
    expect(screen.queryByRole("button", { name: LEAVE })).toBeNull();
    const sizes = () => posts().map((c) => (c.body as { decisions: unknown[] }).decisions.length);
    expect(sizes()).toEqual([PER_REQUEST, 50]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByText(new RegExp(`Пропущено: ${many}`))),
    );
    expect((posts()[0]!.body as { decisions: unknown[] }).decisions[0]).toEqual({
      kind: "row",
      fileId: F1,
      row: 2,
      action: "exclude",
    });
    expect(changed).toHaveBeenCalled();
    await user.click(await button(UNDO));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Поки вони з помилкою, імпорт не можна застосувати.");
    await user.click(within(dialog).getByRole("button", { name: "Повернути" }));
    await waitFor(() => expect(sizes()).toEqual([PER_REQUEST, 50, PER_REQUEST, 50]));
    expect((posts()[2]!.body as { decisions: { action: string }[] }).decisions[0]!.action).toBe("include");
    expect(await button(LEAVE)).toBeTruthy();
  });

  it("IMP-01@poc FR 11: a part that fails says how many rows were saved and can be tried again", async () => {
    const user = userEvent.setup();
    let n = 0;
    setup({ errors: PER_REQUEST + 50, fail: () => ++n === 2 });
    await user.click(await button(LEAVE));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Пропустити" }));
    await waitFor(() =>
      expect(plain(dialog.textContent ?? "")).toContain("Не вдалося зберегти все: виконано 200 з 250."),
    );
    await user.click(within(dialog).getByRole("button", { name: "Пропустити" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/Пропущено: 250\s+рядків/)).toBeTruthy();
  });

  it("IMP-01@poc FR 11: without the accounts the file's name of the account stands", async () => {
    setup({ accounts: problem(500, "INTERNAL_ERROR") });
    fireEvent.click(await button(LEAVE));
    expect((await screen.findByRole("dialog")).textContent).toContain("Назва з файлу");
  });

  it("IMP-01@poc FR 11: rows that cannot be counted are said, and counted again on request", async () => {
    let n = 0;
    const api = fakeApi({
      [`GET ${PATH}/error-rows`]: () =>
        ++n === 1 ? problem(500, "INTERNAL_ERROR") : { status: 200, body: summary(2, 0) },
    });
    render(
      <I18nProvider>
        <AuthApiProvider value={api.client}>
          <LeaveOutErrors batchId={BATCH} fileNames={new Map()} round={0} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Не вдалося порахувати рядки з помилкою.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Порахувати ще раз" }));
    expect(await button(LEAVE)).toBeTruthy();
  });

  it("IMP-01@poc FR 11: with no row with an error there is no action", async () => {
    const { calls } = setup({ errors: 0 });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("IMP-01@poc FR 11: on «Перевірка» the button over the questions needs two files; bringing back is asked from a card", async () => {
    const user = userEvent.setup();
    const ref = createRef<LeaveOutHandle>();
    const counted = vi.fn();
    const { posts } = setup({ errors: 2, leftOut: 3, props: { inCards: true, ref, onCounted: counted } });
    await waitFor(() => expect(counted).toHaveBeenLastCalledWith(new Map([[F1, 3]])));
    expect(screen.queryByRole("button")).toBeNull();
    act(() => ref.current!.restore(F1));
    const dialog = await screen.findByRole("dialog");
    expect(plain(dialog.textContent ?? "")).toContain("Повернеться: 3 рядки");
    expect(posts()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Повернути" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(screen.queryByText(/Повернуто/, { selector: "p[role=status]" })).toBeNull();
    cleanup();
    setup({ errors: 2, second: 4, props: { inCards: true } });
    expect(await button(/Пропустити всі рядки з помилкою \(6\s+рядків\)/)).toBeTruthy();
  });

  it("IMP-01@poc FR 11: a request for one file confirms and writes that file's rows only", async () => {
    const user = userEvent.setup();
    const ref = createRef<LeaveOutHandle>();
    const { posts } = setup({ errors: 2, second: 4, props: { inCards: true, ref } });
    await button(/Пропустити всі рядки/);
    act(() => ref.current!.skip(F2));
    const dialog = await screen.findByRole("dialog");
    expect(plain(dialog.textContent ?? "")).toContain("Буде пропущено: 4 рядки");
    expect(dialog.textContent).not.toContain("Картка «Тест»");
    expect(posts()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Пропустити" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const sent = (posts()[0]!.body as { decisions: { fileId: string }[] }).decisions;
    expect(sent.map((d) => d.fileId)).toEqual([F2, F2, F2, F2]);
  });
});
