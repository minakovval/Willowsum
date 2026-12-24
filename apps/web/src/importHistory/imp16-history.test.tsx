import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { CHILDREN } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ImportPage } from "../importTemplates/TemplatesPage.tsx";

/**
 * IMP-16@poc (rollback from the history, FR 1, 4, 9, AC2, AC4) and IMP-14@poc FR 3 (the error file from the history) on the
 * tab «Історія» (S-163, wave 2 row 140). Synthetic records only.
 */
const BATCH = "00000000-0000-4000-8000-000000000201";
const OLD = "00000000-0000-4000-8000-000000000202";
const FILE = "00000000-0000-4000-8000-000000000301";
const OLD_FILE = "00000000-0000-4000-8000-000000000302";
const AT = "#/money/transactions/import";
const DAY = 24 * 60 * 60 * 1000;
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const record = (
  id: string,
  fileId: string,
  name: string,
  over: Record<string, unknown> = {},
  errorRows = 0,
) => ({
  batch: { id, name: null, state: "applied", rollbackUntil: ahead(5) },
  appliedAt: new Date(Date.now() - 2 * DAY).toISOString(),
  author: "you",
  counts: { import: 80, failed: 0 },
  createdAccounts: [],
  createdCategories: [],
  transactions: 80,
  files: [
    {
      fileId,
      fileName: name,
      accountId: null,
      recipe: null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "agrees",
      errorRows,
    },
  ],
  ...over,
});

const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
const rollbackCounts = (over: Record<string, number> = {}): Reply => ({
  status: 200,
  body: {
    batch: { id: BATCH },
    rollback: {
      transactions: 78,
      changed: 2,
      transfers: 0,
      skippedLater: 0,
      pairs: 0,
      removal: { keepChanged: SIDE, all: SIDE },
      ...over,
    },
  },
});

function api(items: unknown[], extra: Record<string, Reply | (() => Reply)> = {}) {
  return fakeApi({
    "GET /v1/import/history": { status: 200, body: { items, nextCursor: null } },
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => rollbackCounts(),
    ...extra,
  });
}

const posts = (calls: { method: string; path: string; body?: unknown }[], suffix: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(suffix));

async function expand(name: RegExp = /^Подробиці імпорту від /) {
  const toggle = await screen.findByRole("button", { name });
  fireEvent.click(toggle);
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-16@poc — «Відкотити» in the history", () => {
  it("IMP-16@poc FR 1: an applied batch inside its 30 days offers «Відкотити» in its expanded row with the last day; the table row itself has none", async () => {
    renderAt(AT, api([record(BATCH, FILE, "mono.csv")]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    expect(within(table).queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull();
    const detail = await expand();
    expect(within(detail).getByRole("button", { name: /^Скасувати імпорт/ })).toBeTruthy();
    expect(within(detail).getByText(/^Імпорт можна скасувати до /)).toBeTruthy();
  });

  it("IMP-16@poc AC4: a batch applied 31 days ago (the older slice says 8) has no «Відкотити» action; nor has a rolled-back one", async () => {
    renderAt(
      AT,
      api([
        record(BATCH, FILE, "old.csv", {
          appliedAt: new Date(Date.now() - 31 * DAY).toISOString(),
          batch: { id: BATCH, name: null, state: "applied", rollbackUntil: ahead(-1) },
        }),
        record(OLD, OLD_FILE, "back.csv", {
          batch: { id: OLD, name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    await screen.findByRole("table", { name: "Історія імпорту" });
    for (const toggle of screen.getAllByRole("button", { name: /^Подробиці імпорту від / }))
      fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull();
    expect(screen.getAllByText("Імпорт скасовано").length).toBeGreaterThan(0);
  });

  it("IMP-16@import AC9, AC10: a batch past its 30 days has no action; one of another author for an Editor has neither the action nor «Строк скасування минув»", async () => {
    renderAt(
      AT,
      api([
        record(BATCH, FILE, "old.csv", {
          appliedAt: new Date(Date.now() - 31 * DAY).toISOString(),
          batch: { id: BATCH, name: null, state: "applied", rollbackUntil: ahead(-1), cancelAllowed: true },
        }),
        record(OLD, OLD_FILE, "their.csv", {
          batch: { id: OLD, name: null, state: "applied", rollbackUntil: ahead(5), cancelAllowed: false },
        }),
      ]).client,
    );
    await screen.findByRole("table", { name: "Історія імпорту" });
    for (const toggle of screen.getAllByRole("button", { name: /^Подробиці імпорту від / }))
      fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull();
    expect(screen.getAllByText("Строк скасування минув.")).toHaveLength(1);
  });

  it("IMP-16@poc FR 4, AC2: the dialog shows the counts, the box «Залишити змінені вручну» is on, and the confirmation sends keep-changed; the row becomes «Відкочено» without the action", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`POST /v1/import/batches/${BATCH}/rollback`]: {
        status: 200,
        body: {
          batch: { id: BATCH, state: "rolled-back" },
          rollback: { rolledBack: 78, kept: 2, restored: 0 },
        },
      },
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    const box = within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect((await within(dialog).findAllByText(/78/)).length).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    expect(posts(calls, "/rollback")[0]!.body).toEqual({ mode: "keep-changed" });
    expect((await screen.findByText("Імпорт скасовано.")).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Скасувати імпорт/ })).toBeNull();
    expect(screen.getAllByText("Імпорт скасовано").length).toBeGreaterThan(0);
  });

  it("IMP-16@poc FR 4: with the box off the confirmation sends mode all", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`POST /v1/import/batches/${BATCH}/rollback`]: {
        status: 200,
        body: {
          batch: { id: BATCH, state: "rolled-back" },
          rollback: { rolledBack: 80, kept: 0, restored: 0 },
        },
      },
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    await within(dialog).findAllByText(/80/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    expect(posts(calls, "/rollback")[0]!.body).toEqual({ mode: "all" });
  });

  it("IMP-16@poc FR 4: while the counts load «Відкотити» in the dialog is disabled", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((r) => (release = r));
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`GET /v1/import/batches/${BATCH}/rollback`]: (() => pending) as never,
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Рахуємо, скільки транзакцій буде відкочено…")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Скасувати імпорт" });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm);
    expect(posts(calls, "/rollback")).toHaveLength(0);
    release(rollbackCounts());
    await within(dialog).findAllByText(/78/);
    expect(
      within(dialog).getByRole("button", { name: "Скасувати імпорт" }).getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("IMP-16@poc FR 4: while the rollback runs the confirmation is busy and says «Відкочуємо…», the dialog cannot be dismissed (Escape, «Скасувати», «✕»), and when it ends with an error the dialog opens again", async () => {
    let fail: (r: Reply) => void = () => undefined;
    const running = new Promise<Reply>((r) => (fail = r));
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`POST /v1/import/batches/${BATCH}/rollback`]: (() => running) as never,
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findAllByText(/78/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    const busy = await within(dialog).findByRole("button", { name: "Відкочуємо…" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect(posts(calls, "/rollback")).toHaveLength(1);
    // Nothing closes it while the request runs, and a second press sends nothing.
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Не скасовувати" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрити" }));
    fireEvent.click(busy);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(posts(calls, "/rollback")).toHaveLength(1);
    fail(problem(500, "INTERNAL"));
    expect(await within(dialog).findByText(/Помилка\. Не вдалося відкотити імпорт\./)).toBeTruthy();
    expect(within(dialog).getByText(/Код: /)).toBeTruthy();
    expect(dialog.getAttribute("aria-busy")).toBeNull();
    // The batch is still on the list and can be rolled back again; Escape works again.
    expect(within(dialog).getByRole("button", { name: "Скасувати імпорт" })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(detail).getByRole("button", { name: /^Скасувати імпорт/ })).toBeTruthy();
  });

  it("IMP-16@poc FR 1: a rollback refused because the time has passed (IMPORT_ROLLBACK_EXPIRED) says so in the dialog and the batch stays in the history as it was", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`POST /v1/import/batches/${BATCH}/rollback`]: problem(409, "IMPORT_ROLLBACK_EXPIRED"),
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findAllByText(/78/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    expect(await within(dialog).findByText(/Помилка\. Строк скасування минув\./)).toBeTruthy();
    expect(posts(calls, "/rollback")).toHaveLength(1);
    expect(screen.queryByText("Імпорт скасовано.")).toBeNull();
    expect(screen.queryByText("Імпорт скасовано")).toBeNull();
  });

  it("IMP-16@poc FR 1: a rollback refused because the batch changed (BATCH_STATE_CONFLICT) asks to refresh the page and does not mark the batch rolled back", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
      [`POST /v1/import/batches/${BATCH}/rollback`]: problem(409, "BATCH_STATE_CONFLICT"),
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Скасувати імпорт/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findAllByText(/78/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    expect(
      await within(dialog).findByText(/Помилка\. Стан імпорту змінився: оновіть сторінку\./),
    ).toBeTruthy();
    expect(posts(calls, "/rollback")).toHaveLength(1);
    expect(screen.queryByText("Імпорт скасовано.")).toBeNull();
    expect(screen.queryByText("Імпорт скасовано")).toBeNull();
  });

  it("IMP-16@poc FR 1: «Скасувати» and Escape close the dialog without sending a rollback, and focus returns to «Відкотити» of the row", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")]);
    renderAt(AT, client);
    const detail = await expand();
    const opener = within(detail).getByRole("button", { name: /^Скасувати імпорт/ });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Не скасовувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    fireEvent.click(opener);
    await screen.findByRole("dialog");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
  });

  it("IMP-16@poc FR 9: a rolled-back batch stays in the history, marked «Відкочено» in the date cell", async () => {
    renderAt(
      AT,
      api([
        record(OLD, OLD_FILE, "back.csv", {
          batch: { id: OLD, name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    expect(within(within(table).getAllByRole("row")[1]!).getAllByText("Імпорт скасовано").length).toBe(1);
    expect(within(table).getByText("back.csv")).toBeTruthy();
  });
});

describe("IMP-14@poc FR 3 — the error file from the history", () => {
  const LINK = `POST /v1/import/batches/${BATCH}/files/${FILE}/errors/link`;

  it("IMP-14@poc FR 3, FLW-10@poc AC2 (history part): «Файл помилок» of an applied file asks the signed link and opens it in the interface language; the apostrophe before a negative amount is explained", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api([record(BATCH, FILE, "mono.csv", {}, 3)], {
      [LINK]: { status: 200, body: { token: "ef-1", expiresAt: ahead(0.01), rows: 3 } },
    });
    renderAt(AT, client);
    const detail = await expand();
    expect(within(detail).getByText(/перед від’ємною сумою стоїть апостроф/)).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Файл помилок mono.csv" }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\/v1\/import\/error-files\/ef-1\?locale=uk$/);
    expect(posts(calls, "/errors/link")).toHaveLength(1);
    opened.mockRestore();
  });

  it("IMP-14@poc FR 3: a file with no error rows (not found) is told so; any other failure says it could not open the file", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    let reply: Reply = problem(404, "NOT_FOUND");
    renderAt(AT, api([record(BATCH, FILE, "mono.csv", {}, 3)], { [LINK]: (() => reply) as never }).client);
    const detail = await expand();
    const button = within(detail).getByRole("button", { name: "Файл помилок mono.csv" });
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe("У файлі mono.csv немає рядків з помилками.");
    reply = problem(500, "INTERNAL");
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Не вдалося відкрити файл помилок. Спробуйте ще раз.",
      ),
    );
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it("IMP-14@poc FR 3: each file has its own «Файл помилок» button, a native button reachable by Tab", async () => {
    const two = record(BATCH, FILE, "a.csv", {}, 2);
    two.files.push({ ...two.files[0]!, fileId: OLD_FILE, fileName: "b.csv", errorRows: 1 });
    renderAt(AT, api([two]).client);
    const detail = await expand();
    for (const name of ["Файл помилок a.csv", "Файл помилок b.csv"]) {
      const b = within(detail).getByRole("button", { name });
      expect(b.tagName).toBe("BUTTON");
      expect(b.tabIndex).toBe(0);
    }
  });

  it("IMP-14@poc FR 3: in English the buttons, the hint and the link language are English", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const child = CHILDREN.find((c) => c.id === "importHistory")!;
    const client = api([record(BATCH, FILE, "mono.csv", {}, 3)], {
      [LINK]: { status: 200, body: { token: "ef-2", expiresAt: ahead(0.01), rows: 1 } },
    }).client;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportPage child={child} tab="history" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const detail = await expand(/^Details of the import from /);
    expect(within(detail).getByText(/a negative amount starts with an apostrophe/)).toBeTruthy();
    expect(within(detail).getByRole("button", { name: /^Cancel import/ })).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Error file mono.csv" }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\?locale=en$/);
    opened.mockRestore();
    cleanup();
  });
});

describe("IMP-01@poc FR 9, IMP-14@poc FR 1 — the error rows of a file in the history", () => {
  it("IMP-01@poc FR 9, IMP-14@poc FR 1: a file with no row in its error file shows neither «Файл помилок» nor the apostrophe hint", async () => {
    renderAt(AT, api([record(BATCH, FILE, "mono.csv", {}, 0)]).client);
    const detail = await expand();
    expect(within(detail).getByRole("button", { name: "Оригінал mono.csv" })).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: /^Файл помилок/ })).toBeNull();
    expect(within(detail).queryByText(/апостроф/)).toBeNull();
    expect(within(detail).queryByText(/Рядків у файлі помилок/)).toBeNull();
  });

  it("IMP-01@poc FR 9, IMP-14@poc FR 1: only the file with error rows has the button and its count; the hint shows once", async () => {
    const two = record(BATCH, FILE, "a.csv", {}, 0);
    two.files.push({ ...two.files[0]!, fileId: OLD_FILE, fileName: "b.csv", errorRows: 7 });
    renderAt(AT, api([two]).client);
    const detail = await expand();
    expect(within(detail).queryByRole("button", { name: "Файл помилок a.csv" })).toBeNull();
    expect(within(detail).getByRole("button", { name: "Файл помилок b.csv" })).toBeTruthy();
    expect(within(detail).getAllByText("Рядків у файлі помилок: 7")).toHaveLength(1);
    expect(within(detail).getAllByText(/апостроф/)).toHaveLength(1);
    expect(within(detail).getByText("З помилками")).toBeTruthy();
  });
});
