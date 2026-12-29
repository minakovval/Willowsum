import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { armApply } from "./applyIntent.ts";
import { useReading } from "./engine/ReadRows.tsx";
import { tellReadAgain } from "./readAgain.ts";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";
import { sendSheetDecisions } from "./reimport/sheetDecisions.ts";
import { useEngineAnswer } from "./engine/AccountQuestion.tsx";
import { useAccountsStep } from "./useAccountsStep.ts";
import { useQuestionsStep } from "./useQuestionsStep.ts";

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACC = "00000000-0000-4000-8000-000000000a01";
const TX = "00000000-0000-4000-8000-0000000000c1";
const BASE = `/v1/import/batches/${BATCH}`;
/** One function for every render: the hooks take their callbacks as stable. */
const nothing = () => {};
const ok = (body: unknown): Reply => ({ status: 200, body });
const refused = (status: number, code: string): Reply => {
  const r = problem(status, code) as Exclude<Reply, "network">;
  return {
    ...r,
    body: { ...(r.body as object), errors: [{ in: "path", path: "batchId", issue: "read-again" }] },
  };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function api(over: Record<string, (c: Call) => Reply | Promise<Reply>> = {}) {
  const state = { again: false };
  const fake = fakeApi({
    [`GET ${BASE}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          { id: F1, position: 1, fileName: "synthetic.csv", status: "accepted", format: "csv", sizeBytes: 9 },
        ],
      }),
    [`GET ${BASE}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            engineVersion: "1",
            accountId: ACC,
            rowCount: 1,
            checks: { currency: "EUR", flags: [] },
            ...(state.again && { readAgain: true }),
          },
        ],
      }),
    [`GET ${BASE}/readiness`]: () =>
      ok({
        ready: !state.again,
        refusals: [],
        codes: [],
        files: [],
        ...(state.again && {
          readAgain: { code: "read-again", message: { uk: "x", en: "x" }, files: [{ fileId: F1 }] },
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
            rowCount: 1,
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
    [`GET ${BASE}/files/${F1}/categories`]: () => ok({ applicable: false, items: [] }),
    [`GET ${BASE}/files/${F1}/review`]: () =>
      ok({
        counts: { states: {} },
        checks: { flags: [] },
        analysis: { dates: null },
        signGroup: { rows: 0 },
      }),
    [`GET ${BASE}/files/${F1}/duplicates`]: () => ok({ items: [] }),
    [`GET ${BASE}/files/${F1}/review/rows`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${BASE}/files/${F1}/reading`]: () => ok({ reading: null }),
    ...over,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={fake.client}>{children}</AuthApiProvider>
    </I18nProvider>
  );
  return {
    ...fake,
    state,
    wrapper,
    n: (m: string, p: string) => fake.calls.filter((c) => c.method === m && c.path === p),
  };
}
beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => cleanup());

it("ENG-08@engine FR 16: apply click after the switch writes nothing to the books", async () => {
  const f = api({
    [`GET ${BASE}/files/${F1}/comparison`]: () =>
      ok({
        reimport: true,
        missing: [],
        counts: { all: 1, changed: 1, new: 0, missing: 0, unchanged: 0 },
        rows: [
          {
            row: 2,
            accountId: ACC,
            kind: "changed",
            of: TX,
            field: "amount",
            take: "sheet",
            yourChange: false,
            fingerprint: "synthetic-print-1",
            sheet: {
              date: "2026-05-03",
              amount: { amount: "-12.50", currency: "EUR" },
              description: "x",
              category: null,
            },
          },
        ],
      }),
    "POST /v1/import/sheet-decisions": () => ok({ applied: 1 }),
    [`POST ${BASE}/apply`]: () => refused(409, "IMPORT_NOT_READY"),
  });
  f.state.again = true;
  armApply(BATCH);
  renderAt(`#${importPath(BATCH, "result")}`, f.client);
  await waitFor(() => expect(document.body.textContent).toContain("Прочитайте файл ще раз"));
  expect(f.n("POST", "/v1/import/sheet-decisions")).toEqual([]);
});

function Child({ round }: { round: number }) {
  useReading(BATCH, F1, round);
  return null;
}
function Step() {
  const s = useQuestionsStep(BATCH);
  return (
    <>
      <button onClick={s.refresh}>{s.view.kind}</button>
      {s.view.kind === "ready" && <Child round={s.round} />}
    </>
  );
}
for (const slow of [5, 40])
  it(`ENG-08@engine FR 16: a gone reading leads to the panel, batch ${slow} ms, other requests 5 ms`, async () => {
    const later = (path: string, ms: number, body: () => unknown) => ({
      [`GET ${path}`]: async () => {
        await wait(ms);
        return ok(body());
      },
    });
    let lag = 5;
    let again = false;
    const g = api({
      [`GET ${BASE}`]: async () => {
        await wait(lag);
        return ok({
          id: BATCH,
          state: "needs-review",
          version: 1,
          files: { accepted: 1, rejected: 0 },
          fileList: [
            {
              id: F1,
              position: 1,
              fileName: "synthetic.csv",
              status: "accepted",
              format: "csv",
              sizeBytes: 9,
            },
          ],
        });
      },
      ...later(`${BASE}/files/${F1}/reading`, 5, () => ({ reading: null })),
      ...later(`${BASE}/parse`, 5, () => ({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            engineVersion: "1",
            accountId: ACC,
            rowCount: 1,
            checks: { currency: "EUR", flags: [] },
            ...(again && { readAgain: true }),
          },
        ],
      })),
    });
    render(<Step />, { wrapper: g.wrapper });
    await waitFor(() => expect(screen.getByRole("button").textContent).toBe("ready"));
    await act(() => wait(60));
    lag = slow;
    again = true;
    g.calls.length = 0;
    fireEvent.click(screen.getByRole("button"));
    await wait(1500);
    expect(screen.getByRole("button").textContent).toBe("readAgain");
  });

it("ENG-08@engine FR 16: an unsaved choice of the old reading is not sent after the re-reading", async () => {
  let fail = false;
  const f = api({ [`POST ${BASE}/decisions`]: () => (fail ? problem(500, "INTERNAL") : ok({ version: 2 })) });
  const { result } = renderHook(() => useAccountsStep(BATCH, nothing, nothing), { wrapper: f.wrapper });
  await waitFor(() => expect(result.current.view.kind).toBe("ready"));
  await act(() => wait(50));
  fail = true;
  await act(async () => {
    result.current.choose(`${F1}|own`, { action: "skip" });
    await wait(50);
  });
  f.state.again = true;
  fail = false;
  await act(async () => {
    result.current.refresh();
    await wait(50);
  });
  expect(result.current.view.kind).toBe("readAgain");
  f.state.again = false;
  f.calls.length = 0;
  await act(async () => {
    result.current.reload();
    await wait(100);
  });
  expect(JSON.stringify(f.n("POST", `${BASE}/decisions`).map((c) => c.body))).not.toContain("skip");
});

it("ENG-08@engine FR 16: card answer 409 read-again leads to the panel, on both hooks", async () => {
  const f = api({
    [`POST ${BASE}/files/${F1}/reading/answers`]: () => {
      f.state.again = true;
      return refused(409, "BATCH_STATE_CONFLICT");
    },
  });
  const { result } = renderHook(
    () => {
      const s = useQuestionsStep(BATCH);
      return { s, a: useEngineAnswer(BATCH, nothing, nothing) };
    },
    { wrapper: f.wrapper },
  );
  await waitFor(() => expect(result.current.s.view.kind).toBe("ready"));
  await act(async () => {
    await result.current.s.answerCard(F1, "p", {});
    await wait(50);
  });
  expect(result.current.s.view.kind).toBe("readAgain");
  expect(result.current.s.cardFailures.size).toBe(0);
  expect(result.current.s.posting.size).toBe(0);
  await act(async () => {
    await result.current.a.send({ key: "k", fileId: F1, parseId: "p" } as never, {});
    await wait(20);
  });
  expect(result.current.a.failed).toBeNull();
  expect(result.current.a.posting).toBeNull();
  expect(f.n("POST", `${BASE}/files/${F1}/reading/answers`)).toHaveLength(2);
});

const comparison = () =>
  ok({
    reimport: true,
    missing: [],
    counts: { all: 1, changed: 1, new: 0, missing: 0, unchanged: 0 },
    rows: [
      {
        row: 2,
        accountId: ACC,
        kind: "changed",
        of: TX,
        field: "amount",
        take: "sheet",
        yourChange: false,
        fingerprint: "synthetic-print-1",
        sheet: {
          date: "2026-05-03",
          amount: { amount: "-12.50", currency: "EUR" },
          description: "x",
          category: null,
        },
      },
    ],
  });

it("ENG-08@engine FR 16: readiness that fails before the sheet decisions stops with nothing written", async () => {
  const f = api({
    [`GET ${BASE}/files/${F1}/comparison`]: comparison,
    [`GET ${BASE}/readiness`]: () => problem(500, "INTERNAL"),
    "POST /v1/import/sheet-decisions": () => ok({ applied: 1 }),
    [`POST ${BASE}/apply`]: () => ok({ first: true }),
  });
  armApply(BATCH);
  renderAt(`#${importPath(BATCH, "result")}`, f.client);
  expect(await screen.findByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  expect(f.n("POST", "/v1/import/sheet-decisions")).toEqual([]);
  expect(f.n("POST", `${BASE}/apply`)).toEqual([]);
});

it("ENG-08@engine FR 16: with no sheet decision to send nothing is asked before the apply", async () => {
  const f = api({
    [`GET ${BASE}/files/${F1}/comparison`]: () => ok({ reimport: false, rows: [], missing: [], counts: {} }),
  });
  let asked = 0;
  const out = await sendSheetDecisions(f.client, BATCH, [F1], () => Promise.resolve(++asked > 0));
  expect(out).toEqual({ ok: true, data: { applied: 0 } });
  expect(asked).toBe(0);
});

for (const step of ["accounts", "categories"] as const)
  it(`ENG-08@engine FR 16: «${step}» — read-again refusals the parse does not confirm end in the panel, not a cycle`, async () => {
    const f = api({
      [`POST ${BASE}/decisions`]: () => refused(422, "IMPORT_DECISION_INVALID"),
      [`GET ${BASE}/files/${F1}/categories`]: () =>
        ok({
          applicable: true,
          version: 1,
          mode: "carry",
          summary: {
            transactions: 1,
            withCategory: 1,
            carried: 1,
            withoutCategory: 0,
            fileCategories: 1,
            spaceCategories: 0,
            existing: 0,
            newCategories: 0,
            newGroups: 0,
            transfers: 0,
          },
          unchanged: [],
          items: [
            {
              key: "synthetic",
              label: "Synthetic",
              count: 1,
              status: "new",
              transfer: false,
              suggestion: { action: "create", name: "Synthetic" },
              decision: null,
              duplicate: null,
            },
          ],
        }),
      "GET /v1/categories": () => ok({ groups: [] }),
    });
    renderAt(`#${importPath(BATCH, step)}`, f.client);
    expect(await screen.findByRole("heading", { name: "Прочитайте файл ще раз" })).toBeTruthy();
    await act(() => wait(300));
    expect(screen.getByRole("heading", { name: "Прочитайте файл ще раз" })).toBeTruthy();
    expect(f.n("POST", `${BASE}/decisions`)).toHaveLength(2);
  });

it("ENG-08@engine FR 16: a pending «Далі» does not leave when the save is refused with read-again", async () => {
  let refuse = false;
  const f = api({
    [`POST ${BASE}/decisions`]: async () => {
      await wait(20);
      return refuse ? refused(422, "IMPORT_DECISION_INVALID") : ok({ version: 2 });
    },
  });
  const { result } = renderHook(() => useAccountsStep(BATCH, nothing, nothing), { wrapper: f.wrapper });
  await waitFor(() => expect(result.current.view.kind).toBe("ready"));
  await act(() => wait(50));
  let left = 0;
  await act(async () => {
    refuse = true;
    f.state.again = true;
    result.current.choose(`${F1}|own`, { action: "skip" });
    await result.current.leave(() => left++);
    await wait(50);
  });
  expect(left).toBe(0);
  expect(result.current.view.kind).toBe("readAgain");
});

it("ENG-08@engine FR 16: cancelling names every file of the batch, and is offered once the names are known", async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const file = (id: string, position: number, fileName: string) => ({
    id,
    position,
    fileName,
    status: "accepted",
    format: "csv",
    sizeBytes: 9,
  });
  const f = api({
    [`GET ${BASE}`]: async () => {
      await held;
      return ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: 2, rejected: 0 },
        fileList: [file(F1, 1, "synthetic-stale.csv"), file(F2, 2, "synthetic-plain.csv")],
      });
    },
  });
  f.state.again = true;
  render(<ReadAgainPanel batchId={BATCH} onRead={() => {}} />, { wrapper: f.wrapper });
  expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
  release();
  fireEvent.click(await screen.findByRole("button", { name: "Скасувати імпорт" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("synthetic-stale.csv");
  expect(dialog.textContent).toContain("synthetic-plain.csv");
  // The list above names only what has to be read again.
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
});

it("ENG-08@engine FR 16: the panel does not stay «reading» when the step keeps it after the re-reading", async () => {
  const f = api({
    [`POST ${BASE}/parse`]: () => {
      f.state.again = false;
      return ok({ id: BATCH, state: "processing" });
    },
  });
  f.state.again = true;
  const read = vi.fn();
  render(<ReadAgainPanel batchId={BATCH} onRead={read} />, { wrapper: f.wrapper });
  const button = await screen.findByRole("button", { name: "Прочитати ще раз" });
  await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(button);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  expect(button.getAttribute("aria-disabled")).not.toBe("true");
});

it("ENG-08@engine FR 16: the title takes the focus and carries the reason; no second announcement", async () => {
  const f = api();
  f.state.again = true;
  render(<ReadAgainPanel batchId={BATCH} onRead={() => {}} />, { wrapper: f.wrapper });
  const title = screen.getByRole("heading", { name: "Прочитайте файл ще раз" });
  expect(document.activeElement).toBe(title);
  const said = document.getElementById(title.getAttribute("aria-describedby") ?? "");
  expect(said?.textContent).toContain("Спосіб читання файлів змінився");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ENG-08@engine FR 16: a reload with nothing to save does not let an unconfirmed refusal start over", async () => {
  const f = api({
    [`GET ${BASE}/accounts`]: () =>
      ok({
        accounts: [
          {
            parts: [{ fileId: F1, key: null }],
            name: "…4417",
            source: "statement",
            currency: "EUR",
            period: null,
            rowCount: 1,
            decision: "existing",
            accountId: ACC,
            into: null,
            awaitsConfirmation: false,
          },
        ],
      }),
  });
  const { result } = renderHook(() => useAccountsStep(BATCH, nothing, nothing), { wrapper: f.wrapper });
  await waitFor(() => expect(result.current.view.kind).toBe("ready"));
  await act(async () => {
    tellReadAgain(BATCH);
    await wait(100);
  });
  expect(result.current.view.kind).toBe("ready");
  expect(f.n("POST", `${BASE}/decisions`)).toEqual([]);
  await act(async () => {
    tellReadAgain(BATCH);
    await wait(100);
  });
  expect(result.current.view.kind).toBe("readAgain");
});

it("ENG-08@engine FR 16: a load under way draws nothing over the panel", async () => {
  let held: Promise<void> | null = null;
  let release = () => {};
  const f = api({
    [`GET ${BASE}/accounts`]: async () => {
      await held;
      return ok({ accounts: [] });
    },
  });
  const { result } = renderHook(() => useAccountsStep(BATCH, nothing, nothing), { wrapper: f.wrapper });
  await waitFor(() => expect(result.current.view.kind).toBe("ready"));
  held = new Promise<void>((r) => (release = r));
  await act(async () => {
    tellReadAgain(BATCH);
    await wait(20);
    tellReadAgain(BATCH);
  });
  expect(result.current.view.kind).toBe("readAgain");
  await act(async () => {
    release();
    await wait(100);
  });
  expect(result.current.view.kind).toBe("readAgain");
});

it("ENG-08@engine FR 16: two presses before the button is drawn busy send one request", async () => {
  const f = api({ [`POST ${BASE}/parse`]: () => ok({ id: BATCH, state: "processing" }) });
  f.state.again = true;
  render(<ReadAgainPanel batchId={BATCH} onRead={() => {}} />, { wrapper: f.wrapper });
  const button = await screen.findByRole("button", { name: "Прочитати ще раз" });
  await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
  await act(async () => {
    button.click();
    button.click();
    await wait(50);
  });
  expect(f.n("POST", `${BASE}/parse`)).toHaveLength(1);
});
