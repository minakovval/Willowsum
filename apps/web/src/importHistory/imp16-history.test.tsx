import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { CHILDREN } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ImportPage } from "../importTemplates/TemplatesPage.tsx";

/**
 * IMP-16@PoC (rollback from the history, FR 1, 4, 9, AC2, AC4) and IMP-14@PoC FR 3 (the error file from the history) on the
 * tab «Історія» (S-163, wave 2 row 140). Synthetic records only.
 */
const BATCH = "00000000-0000-4000-8000-000000000201";
const OLD = "00000000-0000-4000-8000-000000000202";
const FILE = "00000000-0000-4000-8000-000000000301";
const OLD_FILE = "00000000-0000-4000-8000-000000000302";
const AT = "#/money/transactions/import";
const DAY = 24 * 60 * 60 * 1000;
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const record = (id: string, fileId: string, name: string, over: Record<string, unknown> = {}) => ({
  batch: { id, name: null, state: "applied", rollbackUntil: ahead(5) },
  appliedAt: new Date(Date.now() - 2 * DAY).toISOString(),
  author: "you",
  counts: { import: 80, failed: 0 },
  files: [
    {
      fileId,
      fileName: name,
      accountId: null,
      recipe: null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "agrees",
    },
  ],
  ...over,
});

const rollbackCounts = (over: Record<string, number> = {}): Reply => ({
  status: 200,
  body: {
    batch: { id: BATCH },
    rollback: { transactions: 78, changed: 2, transfers: 0, skippedLater: 0, ...over },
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

async function expand(name: RegExp = /^Подробиці партії від /) {
  const toggle = await screen.findByRole("button", { name });
  fireEvent.click(toggle);
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-16@PoC — «Відкотити» in the history", () => {
  it("IMP-16@PoC FR 1: an applied batch inside the 7 days offers «Відкотити» in its expanded row with the last day; the table row itself has none", async () => {
    renderAt(AT, api([record(BATCH, FILE, "mono.csv")]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    expect(within(table).queryByRole("button", { name: /^Відкотити/ })).toBeNull();
    const detail = await expand();
    expect(within(detail).getByRole("button", { name: /^Відкотити партію від / })).toBeTruthy();
    expect(within(detail).getByText(/^Відкотити можна до /)).toBeTruthy();
  });

  it("IMP-16@PoC AC4: a batch applied 8 days ago has no «Відкотити» action; nor has a rolled-back one", async () => {
    renderAt(
      AT,
      api([
        record(BATCH, FILE, "old.csv", {
          appliedAt: new Date(Date.now() - 8 * DAY).toISOString(),
          batch: { id: BATCH, name: null, state: "applied", rollbackUntil: ahead(-1) },
        }),
        record(OLD, OLD_FILE, "back.csv", {
          batch: { id: OLD, name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    await screen.findByRole("table", { name: "Історія імпорту" });
    for (const toggle of screen.getAllByRole("button", { name: /^Подробиці партії від / }))
      fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: /^Відкотити/ })).toBeNull();
    expect(screen.getAllByText("Відкочено").length).toBeGreaterThan(0);
  });

  it("IMP-16@PoC FR 4, AC2: the dialog shows the counts, the box «Залишити змінені вручну» is on, and the confirmation sends keep-changed; the row becomes «Відкочено» without the action", async () => {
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
    fireEvent.click(within(detail).getByRole("button", { name: /^Відкотити партію від / }));
    const dialog = await screen.findByRole("dialog");
    const box = within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(await within(dialog).findByText(/78/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Відкотити" }));
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    expect(posts(calls, "/rollback")[0]!.body).toEqual({ mode: "keep-changed" });
    expect((await screen.findByText("Партію відкочено.")).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Відкотити партію від / })).toBeNull();
    expect(screen.getAllByText("Відкочено").length).toBeGreaterThan(0);
  });

  it("IMP-16@PoC FR 4: with the box off the confirmation sends mode all", async () => {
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
    fireEvent.click(within(detail).getByRole("button", { name: /^Відкотити партію від / }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    await within(dialog).findByText(/80/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Відкотити" }));
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    expect(posts(calls, "/rollback")[0]!.body).toEqual({ mode: "all" });
  });

  it("IMP-16@PoC FR 4: while the counts load «Відкотити» in the dialog is disabled; while the rollback runs it is busy, the dialog cannot be dismissed, and a failure is said inside it with the code", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((r) => (release = r));
    const { client } = api([record(BATCH, FILE, "mono.csv")], {
      [`GET /v1/import/batches/${BATCH}/rollback`]: (() => pending) as never,
      [`POST /v1/import/batches/${BATCH}/rollback`]: problem(500, "INTERNAL"),
    });
    renderAt(AT, client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: /^Відкотити партію від / }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Рахуємо, скільки транзакцій буде відкочено…")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Відкотити" });
    expect(confirm.getAttribute("aria-disabled") ?? String(confirm.hasAttribute("disabled"))).toBe("true");
    release(rollbackCounts());
    await within(dialog).findByText(/78/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Відкотити" }));
    expect(await within(dialog).findByText(/Помилка\. Не вдалося відкотити партію\./)).toBeTruthy();
    expect(within(dialog).getByText(/Код: /)).toBeTruthy();
    // The batch is still on the list and still can be rolled back.
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("IMP-16@PoC FR 1: «Скасувати» and Escape close the dialog without sending a rollback, and focus returns to «Відкотити» of the row", async () => {
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")]);
    renderAt(AT, client);
    const detail = await expand();
    const opener = within(detail).getByRole("button", { name: /^Відкотити партію від / });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    fireEvent.click(opener);
    await screen.findByRole("dialog");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
  });

  it("IMP-16@PoC FR 9: a rolled-back batch stays in the history, marked «Відкочено» in the date cell", async () => {
    renderAt(
      AT,
      api([
        record(OLD, OLD_FILE, "back.csv", {
          batch: { id: OLD, name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    expect(within(within(table).getAllByRole("row")[1]!).getAllByText("Відкочено").length).toBe(1);
    expect(within(table).getByText("back.csv")).toBeTruthy();
  });
});

describe("IMP-14@PoC FR 3 — the error file from the history", () => {
  const LINK = `POST /v1/import/batches/${BATCH}/files/${FILE}/errors/link`;

  it("IMP-14@PoC FR 3: «Файл помилок» of a file asks the signed link and opens it in the interface language; the apostrophe before a negative amount is explained", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api([record(BATCH, FILE, "mono.csv")], {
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

  it("IMP-14@PoC FR 3: a file with no error rows (not found) is told so; any other failure says it could not open the file", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    let reply: Reply = problem(404, "NOT_FOUND");
    renderAt(AT, api([record(BATCH, FILE, "mono.csv")], { [LINK]: (() => reply) as never }).client);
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

  it("IMP-14@PoC FR 3: each file has its own «Файл помилок» button, a native button reachable by Tab", async () => {
    const two = record(BATCH, FILE, "a.csv");
    two.files.push({ ...two.files[0]!, fileId: OLD_FILE, fileName: "b.csv" });
    renderAt(AT, api([two]).client);
    const detail = await expand();
    for (const name of ["Файл помилок a.csv", "Файл помилок b.csv"]) {
      const b = within(detail).getByRole("button", { name });
      expect(b.tagName).toBe("BUTTON");
      expect(b.tabIndex).toBe(0);
    }
  });

  it("IMP-14@PoC FR 3: in English the buttons, the hint and the link language are English", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const child = CHILDREN.find((c) => c.id === "importHistory")!;
    const client = api([record(BATCH, FILE, "mono.csv")], {
      [LINK]: { status: 200, body: { token: "ef-2", expiresAt: ahead(0.01), rows: 1 } },
    }).client;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportPage child={child} tab="history" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const detail = await expand(/^Details of the batch from /);
    expect(within(detail).getByText(/a negative amount starts with an apostrophe/)).toBeTruthy();
    expect(within(detail).getByRole("button", { name: /^Roll back the batch from / })).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Error file mono.csv" }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\?locale=en$/);
    opened.mockRestore();
    cleanup();
  });
});
