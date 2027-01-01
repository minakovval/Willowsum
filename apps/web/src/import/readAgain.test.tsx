import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { shared } from "./api.ts";
import { armApply } from "./applyIntent.ts";
import { CheckCard } from "./engine/CheckCard.tsx";
import { FileRows } from "./engine/ReadRows.tsx";
import { tellReadAgain, useOnReadAgain } from "./readAgain.ts";
import { POLLING } from "./useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/** ENG-08@engine FR 16, AC 22: a draft read by the new engine after the space left it. Synthetic data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const BASE = `/v1/import/batches/${BATCH}`;
const NAMES: Record<string, string> = { [F1]: "synthetic-first.csv", [F2]: "synthetic-second.xlsx" };
const TITLE = "Прочитайте файл ще раз";
const AGAIN = "Прочитати ще раз";
const ok = (body: unknown): Reply => ({ status: 200, body });
const refused = (status: number, code: string): Reply => {
  const reply = problem(status, code) as Exclude<Reply, "network">;
  return {
    ...reply,
    body: { ...(reply.body as object), errors: [{ in: "path", path: "batchId", issue: "read-again" }] },
  };
};

interface Model {
  files?: string[];
  /** Whether the server says the files are to be read again. */
  again?: boolean;
  /** Reads of the parse that stay pending after the files are read again. */
  pending?: number;
  /** The state of every file once read again. */
  readState?: "parsed" | "failed";
  post?: () => Reply | undefined;
  over?: Record<string, (c: Call) => Reply | Promise<Reply>>;
}

function api(m: Model = {}) {
  const files = m.files ?? [F1];
  const state = { again: m.again ?? true, pending: 0, read: false };
  const parsed = () => {
    const pending = state.pending > 0;
    if (pending) state.pending -= 1;
    const failed = state.read && !pending && m.readState === "failed";
    return ok({
      batch: { id: BATCH, state: "needs-review" },
      progress: {
        pending: pending ? files.length : 0,
        parsed: pending || failed ? 0 : files.length,
        failed: failed ? files.length : 0,
      },
      files: files.map((fileId, i) => ({
        fileId,
        position: i + 1,
        state: pending ? "pending" : failed ? "failed" : "parsed",
        engineVersion: "1",
        accountId: fileId === F1 ? ACC1 : null,
        rowCount: 3,
        ...(failed && { error: { code: "PARSE_FAILED" } }),
        ...(fileId === F2 && { card: { categoryQuestion: { default: "bank", choice: "bank" } } }),
        checks: { currency: "EUR", flags: [] },
        ...(state.again && !pending && { readAgain: true }),
      })),
    });
  };
  const handlers: Record<string, (c: Call) => Reply | Promise<Reply>> = {
    [`GET ${BASE}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: files.length, rejected: 0 },
        fileList: files.map((id, i) => ({
          id,
          position: i + 1,
          fileName: NAMES[id],
          status: "accepted",
          format: "csv",
          sizeBytes: 100,
        })),
      }),
    [`GET ${BASE}/parse`]: parsed,
    [`POST ${BASE}/parse`]: () => {
      const reply = m.post?.();
      if (reply) return reply;
      state.again = false;
      state.read = true;
      state.pending = m.pending ?? 0;
      return ok({ id: BATCH, state: "processing" });
    },
    [`GET ${BASE}/readiness`]: () =>
      ok({
        ready: !state.again,
        refusals: [],
        codes: [],
        files: [],
        ...(state.again && {
          readAgain: {
            code: "read-again",
            message: { uk: TITLE, en: "Read the file again" },
            files: files.map((fileId) => ({ fileId })),
          },
        }),
      }),
    [`GET ${BASE}/accounts`]: () =>
      ok({
        accounts: [
          {
            parts: [{ fileId: F1, key: null }],
            name: "…4417",
            source: "statement",
            currency: "EUR",
            period: null,
            rowCount: 3,
            decision: null,
            accountId: null,
            into: null,
            awaitsConfirmation: false,
          },
        ],
      }),
    "GET /v1/accounts": () => ok({ items: [], nextCursor: null }),
    [`POST ${BASE}/decisions`]: () => ok({ version: 2 }),
    [`GET ${BASE}/decisions`]: () => ok({ decisions: [], nextCursor: null }),
    ...m.over,
  };
  for (const id of files) {
    handlers[`GET ${BASE}/files/${id}/categories`] ??= () => ok({ applicable: false, items: [] });
  }
  const fake = fakeApi(handlers);
  const posts = (end: string) =>
    fake.calls.filter((c) => c.method === "POST" && c.path === `${BASE}${end}`).map((c) => c.body);
  return { ...fake, posts, state };
}

const open = (
  step: "files" | "accounts" | "categories" | "review" | "result",
  client: ReturnType<typeof api>["client"],
) => renderAt(`#${importPath(BATCH, step === "files" ? undefined : step)}`, client);
/** Every write but the page's own note of the step it is on. */
const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET" && c.method !== "PUT");
/** One file or several: «файл» or «файли». */
const HEADING = /^Прочитайте файли? ще раз$/;
const panel = () => screen.findByRole("heading", { name: HEADING });
const press = async () => {
  const button = await screen.findByRole("button", { name: AGAIN });
  await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
  await userEvent.click(button);
};
const gone = () => waitFor(() => expect(screen.queryByRole("heading", { name: HEADING })).toBeNull());

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});
afterEach(() => {
  cleanup();
  POLLING.ms = 1000;
});

describe("ENG-08@engine AC22: the panel «Прочитайте файл ще раз»", () => {
  it("ENG-08@engine AC22: «Перевірка» shows the panel instead of its content — names, why, the button and the cancel", async () => {
    const { client, posts } = api({ files: [F1, F2] });
    open("review", client);
    await panel();
    expect(await screen.findByText(NAMES[F1]!)).toBeTruthy();
    expect(screen.getByText(NAMES[F2]!)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Прочитайте файли ще раз" })).toBeTruthy();
    expect(screen.getByText(/Спосіб читання файлів змінився/)).toBeTruthy();
    expect(screen.getByRole("button", { name: AGAIN })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Скасувати імпорт" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Застосувати/ })).toBeNull();
    expect(posts("/decisions")).toEqual([]);
  });

  for (const step of ["accounts", "categories", "result"] as const)
    it(`ENG-08@engine FR 16: «${step}» shows the panel and saves nothing by itself`, async () => {
      const { client, calls } = api();
      open(step, client);
      await panel();
      expect(await screen.findByText(NAMES[F1]!)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Застосувати/ })).toBeNull();
      expect(screen.queryByRole("table", { name: "Рахунки з файлів імпорту" })).toBeNull();
      expect(writes(calls)).toEqual([]);
    });

  it("ENG-08@engine FR 16: «Файли» — the panel above the list, «Далі» waits, no step is passed by itself", async () => {
    const { client, calls } = api();
    open("files", client);
    await panel();
    const next = screen.getByRole("button", { name: /^Далі/ });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(writes(calls)).toEqual([]);
  });

  it("ENG-08@engine FR 16: one press reads all the named files again with what the re-read passes; a double press sends once", async () => {
    const { client, posts } = api({ files: [F1, F2], pending: 3 });
    open("review", client);
    const button = await screen.findByRole("button", { name: AGAIN });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.dblClick(button);
    await gone();
    expect(posts("/parse")).toEqual([
      {
        files: [
          { fileId: F1, accountId: ACC1 },
          { fileId: F2, asStatement: true },
        ],
      },
    ]);
  });

  it("ENG-08@engine FR 16: the re-reading shows the progress, then the step loads afresh", async () => {
    const { client, state } = api({ pending: 1000 });
    open("accounts", client);
    await press();
    expect(await screen.findByRole("progressbar")).toBeTruthy();
    state.pending = 0;
    await gone();
    expect(await screen.findByRole("table", { name: "Рахунки з файлів імпорту" })).toBeTruthy();
  });

  it("ENG-08@engine FR 16: a failed request keeps the panel with the error and a retry", async () => {
    let tries = 0;
    const { client, posts } = api({ post: () => (tries++ === 0 ? problem(500, "INTERNAL") : undefined) });
    open("review", client);
    await press();
    const alert = await screen.findByText("Не вдалося оновити стан файлів.");
    expect(screen.getByRole("heading", { name: TITLE })).toBeTruthy();
    // One way to try again, and the focus of the pressed button is not lost.
    expect(screen.queryByRole("button", { name: AGAIN })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: TITLE })));
    await userEvent.click(
      within(alert.closest('[role="alert"]') as HTMLElement).getByRole("button", {
        name: "Спробувати ще раз",
      }),
    );
    await gone();
    expect(posts("/parse")).toHaveLength(2);
  });

  it("ENG-08@engine FR 16: a file still to be read again after the reading is a failure, not an endless progress", async () => {
    const { client } = api({ post: () => ok({ id: BATCH, state: "processing" }) });
    open("review", client);
    await press();
    expect(await screen.findByText("Не вдалося оновити стан файлів.")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("ENG-08@engine FR 16: a file that cannot be read now goes the unreadable-file way", async () => {
    const { client } = api({ readState: "failed" });
    open("review", client);
    await press();
    await gone();
    expect(await screen.findByRole("link", { name: /файл/i })).toBeTruthy();
  });

  it("ENG-08@engine FR 16: switched off while «Рахунки» saves — 422 «read-again» leads to the panel", async () => {
    const { client, state, posts } = api({
      again: false,
      over: {
        [`POST ${BASE}/decisions`]: () => {
          state.again = true;
          return refused(422, "IMPORT_DECISION_INVALID");
        },
      },
    });
    open("accounts", client);
    await panel();
    expect(posts("/decisions")).toHaveLength(1);
    expect(screen.queryByText(/зайнят/i)).toBeNull();
  });

  it("ENG-08@engine FR 16: switched off before the apply — 409 «read-again» leads to the panel", async () => {
    const { client, state, posts } = api({
      again: false,
      over: {
        [`POST ${BASE}/apply`]: () => {
          state.again = true;
          return refused(409, "IMPORT_NOT_READY");
        },
        [`GET ${BASE}/files/${F1}/comparison`]: () =>
          ok({ reimport: false, rows: [], missing: [], counts: {} }),
      },
    });
    armApply(BATCH);
    open("result", client);
    await panel();
    expect(posts("/apply")).toHaveLength(1);
  });

  it("ENG-08@engine FR 16: 503 MODULE_UNAVAILABLE is the load error with a retry, not the panel", async () => {
    for (const step of ["accounts", "review", "categories", "result"] as const) {
      const { client, calls } = api({
        over: {
          [`GET ${BASE}/parse`]: () => problem(503, "MODULE_UNAVAILABLE"),
          [`GET ${BASE}/readiness`]: () => problem(503, "MODULE_UNAVAILABLE"),
        },
      });
      open(step, client);
      expect(await screen.findByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: HEADING })).toBeNull();
      expect(writes(calls)).toEqual([]);
      cleanup();
      resetAuthState();
    }
  });

  it("ENG-08@engine FR 16: the step row marks no step after «Файли» done, though the refusals are empty", async () => {
    const { client, state } = api({
      again: false,
      over: {
        [`POST ${BASE}/apply`]: () => {
          state.again = true;
          return refused(409, "IMPORT_NOT_READY");
        },
        [`GET ${BASE}/files/${F1}/comparison`]: () =>
          ok({ reimport: false, rows: [], missing: [], counts: {} }),
      },
    });
    // Switched off in the middle: the marks of before are not kept.
    armApply(BATCH);
    const view = open("result", client);
    await panel();
    const states = () =>
      [...view.container.querySelectorAll(".ws-stepper-step")].map((e) => e.getAttribute("data-state"));
    await waitFor(() => expect(states()[0]).toBe("done"));
    expect(states().slice(1, -1)).not.toContain("done");
  });

  it("ENG-08@engine FR 16: the step row drops the marks of before the refusal while they are read anew", async () => {
    let refuse = () => {};
    const refusal = new Promise<void>((resolve) => (refuse = resolve));
    let answer = () => {};
    const anew = new Promise<void>((resolve) => (answer = resolve));
    const readiness = { ready: true, refusals: [], codes: [], files: [] };
    const { client, state } = api({
      again: false,
      over: {
        [`POST ${BASE}/apply`]: async () => {
          await refusal;
          state.again = true;
          return refused(409, "IMPORT_NOT_READY");
        },
        [`GET ${BASE}/readiness`]: async () => {
          if (!state.again) return ok(readiness);
          await anew;
          const readAgain = { code: "read-again", message: { uk: TITLE, en: "Read the file again" } };
          return ok({ ...readiness, ready: false, readAgain: { ...readAgain, files: [{ fileId: F1 }] } });
        },
        [`GET ${BASE}/files/${F1}/comparison`]: () =>
          ok({ reimport: false, rows: [], missing: [], counts: {} }),
      },
    });
    armApply(BATCH);
    const view = open("result", client);
    const states = () =>
      [...view.container.querySelectorAll(".ws-stepper-step")].map((e) => e.getAttribute("data-state"));
    // The marks of before the refusal are on the screen.
    await waitFor(() => expect(states().slice(0, 2)).toEqual(["done", "done"]));
    refuse();
    await panel();
    expect(states().slice(1, -1)).not.toContain("done");
    answer();
    await waitFor(() => expect(states()[0]).toBe("done"));
    expect(states().slice(1, -1)).not.toContain("done");
  });

  it("ENG-08@engine FR 16: a read after the refusal does not join a request sent before it", async () => {
    const { client } = api();
    const answers: (() => void)[] = [];
    const load = vi.fn(() => new Promise<void>((done) => answers.push(done)));
    const before = shared(client, "parse/held", load);
    tellReadAgain(BATCH);
    const after = shared(client, "parse/held", load);
    expect(load).toHaveBeenCalledTimes(2);
    // The forgotten request ends first: the newer one is still the one to join.
    answers[0]!();
    await before;
    expect(shared(client, "parse/held", load)).toBe(after);
    answers[1]!();
    await after;
  });

  it("ENG-08@engine FR 16: the step row keeps no «done» while the marks are asked anew", async () => {
    let held = false;
    const { client } = api({
      again: false,
      over: {
        [`GET ${BASE}/readiness`]: () =>
          held ? new Promise<Reply>(() => {}) : ok({ ready: true, refusals: [], codes: [], files: [] }),
      },
    });
    const view = open("review", client);
    const states = () =>
      [...view.container.querySelectorAll(".ws-stepper-step")].map((e) => e.getAttribute("data-state"));
    await waitFor(() => expect(states()).toContain("done"));
    held = true;
    await act(async () => tellReadAgain(BATCH));
    expect(states()).toHaveLength(5);
    expect(states()).not.toContain("done");
  });

  it("ENG-08@engine FR 16: the focus goes to the title when nothing holds it, and the button is reached by Tab", async () => {
    const { client } = api();
    open("review", client);
    const title = await panel();
    await waitFor(() => expect(document.activeElement).toBe(title));
    const button = screen.getByRole("button", { name: AGAIN });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.tab();
    expect(document.activeElement).toBe(button);
  });

  it("ENG-08@engine: a batch with nothing to read again shows no panel", async () => {
    const { client } = api({ again: false });
    open("accounts", client);
    expect(await screen.findByRole("table", { name: "Рахунки з файлів імпорту" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: HEADING })).toBeNull();
  });
});

function Listening({ asked, children }: { asked: () => void; children: React.ReactNode }) {
  useOnReadAgain(BATCH, asked);
  return children;
}

describe("ENG-08@engine FR 16: no dead end where the reading is gone", () => {
  const card = (element: React.ReactNode, client: ReturnType<typeof api>["client"]) =>
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={client}>{element}</AuthApiProvider>
      </I18nProvider>,
    );
  const reading = {
    over: { [`GET ${BASE}/files/${F1}/reading`]: () => ok({ reading: null }) },
  };
  const rows = (client: ReturnType<typeof api>["client"], onReadAgain: () => void) =>
    card(
      <Listening asked={onReadAgain}>
        <FileRows
          batchId={BATCH}
          fileId={F1}
          file="synthetic-first.csv"
          round={0}
          named={false}
          statusSaid={false}
          typed={0}
          answered={false}
          posting={false}
          failed={null}
          typable={new Set()}
          onType={() => {}}
          onReading={() => {}}
          onAnswer={() => Promise.resolve(false)}
        />
      </Listening>,
      client,
    );

  it("ENG-08@engine FR 16: the rows do not say «Тут немає рядків.»; the step is asked to load again", async () => {
    const { client } = api(reading);
    const asked = vi.fn();
    rows(client, asked);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(screen.queryByText("Тут немає рядків.")).toBeNull();
  });

  it("ENG-08@engine FR 16: with nothing to read again an empty reading says what it said", async () => {
    const { client } = api({ ...reading, again: false });
    const asked = vi.fn();
    rows(client, asked);
    expect(await screen.findByText("Тут немає рядків.")).toBeTruthy();
    expect(asked).not.toHaveBeenCalled();
  });

  it("ENG-08@engine FR 16: the card of a gone reading asks the step to load again", async () => {
    const { client } = api(reading);
    const asked = vi.fn();
    card(
      <Listening asked={asked}>
        <CheckCard
          id="card"
          batchId={BATCH}
          fileId={F1}
          file="synthetic-first.csv"
          named={false}
          round={0}
          checksum={null}
          looked={null}
          lookedCount={0}
          posting={false}
          failed={null}
          rulesHref="#/rules"
          filesHref="#/files"
          ownLook={false}
          onReading={() => {}}
          seen={undefined}
          onShown={() => {}}
          onBalance={() => {}}
          onLooked={() => {}}
          onAnswer={() => Promise.resolve(false)}
        />
      </Listening>,
      client,
    );
    await waitFor(() => expect(asked).toHaveBeenCalled());
  });
});
