import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { en } from "../../../../packages/i18n/src/messages/en.ts";
import { uk } from "../../../../packages/i18n/src/messages/uk.ts";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { armApply, takeApplyIntent } from "./applyIntent.ts";
import { APPLY_SLOW_MS, APPLY_SLOW_READS, APPLY_STALLED_READS } from "./useApplyProgress.ts";
import { BRAND_NAME } from "@willowsum/i18n";

/** IMP-08@main-flows FR 13: the bar and «N з M рядків» while the import is written. Invented batch and numbers only. */
const BATCH = "00000000-0000-4000-8000-0000000000d1";
const PATH = `/v1/import/batches/${BATCH}`;
const at = `#${importPath(BATCH, "result")}`;

const batch = (state: string, over: Record<string, unknown> = {}) => ({
  id: BATCH,
  name: null,
  state,
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 0, rejected: 0 },
  fileList: [],
  ...over,
});
const applied = {
  batch: batch("applied"),
  result: { counts: { import: 7 } },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp: null,
};

const stopping = (value: boolean): Reply => ({ status: 200, body: { stopping: value } });
/** The batch as the next read finds it; the apply answers when `answer` is called. */
function world(start: Record<string, unknown> = {}, state = "needs-review") {
  const at_ = {
    state,
    over: start,
    fail: false,
    held: null as null | ((r: Reply) => void),
    hold: false,
    stop: stopping(true),
  };
  let answer: (r: Reply) => void = () => undefined;
  const gate = new Promise<Reply>((r) => (answer = r));
  const api = fakeApi({
    [`GET ${PATH}`]: () => {
      if (at_.fail) return problem(500, "INTERNAL");
      const reply = { status: 200, body: batch(at_.state, at_.over) };
      if (!at_.hold) return reply;
      return new Promise<Reply>((r) => (at_.held = () => r(reply)));
    },
    [`POST ${PATH}/apply`]: () => gate,
    [`GET ${PATH}/result`]: () => ({ status: 200, body: applied }),
    [`POST ${PATH}/apply/stop`]: () => at_.stop,
    [`GET ${PATH}/readiness`]: () => ({ status: 200, body: { ready: true, readAgain: false, refusals: [] } }),
  });
  const reads = () => api.calls.filter((c) => c.method === "GET" && c.path === PATH).length;
  const applies = () => api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/apply")).length;
  const stops = () => api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/apply/stop")).length;
  open_.push(() => answer(ok));
  return { ...api, at: at_, answer: (r: Reply) => answer(r), reads, applies, stops };
}
/** The hook keeps one run per batch: every apply left unanswered by a test is answered after it. */
const open_: (() => void)[] = [];
const writing = (done: number, rows = 1200) => ({ applying: true, applyProgress: { done, rows } });
const ok: Reply = { status: 200, body: { ...applied, first: true } };

const tick = (ms = 1000) => act(() => vi.advanceTimersByTimeAsync(ms));
const bar = () => screen.getByRole("progressbar", { name: "Застосовуємо імпорт" });
const text = () => document.querySelector(".ws-progress-text")!.textContent!.replace(/\s/g, " ");
const shown = () => screen.queryByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });

async function open(w: ReturnType<typeof world>) {
  const view = renderAt(at, w.client);
  await tick(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(async () => {
  cleanup();
  takeApplyIntent(BATCH);
  open_.splice(0).forEach((end) => end());
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

describe("IMP-08@main-flows FR 13: this page's apply", () => {
  beforeEach(() => armApply(BATCH));

  it("IMP-08@main-flows FR 13: the bar and «Опрацьовано N з M рядків», read about every second", async () => {
    const w = world();
    await open(w);
    expect(bar().getAttribute("aria-valuenow")).toBeNull();
    w.at.state = "applied";
    w.at.over = writing(300);
    await tick();
    expect(text()).toBe("Опрацьовано 300 з 1 200 рядків");
    expect([bar().getAttribute("aria-valuenow"), bar().getAttribute("aria-valuemax")]).toEqual([
      "300",
      "1200",
    ]);
    expect(bar().getAttribute("aria-valuetext")).toBeTruthy();
    w.at.over = writing(900);
    await tick();
    expect(text()).toBe("Опрацьовано 900 з 1 200 рядків");
    // The changing number is in no live region.
    for (const status of screen.getAllByRole("status")) expect(status.textContent).not.toMatch(/900|1.200/);
    await tick();
    expect(text()).toBe("Опрацьовано 900 з 1 200 рядків");
  });

  it("IMP-08@main-flows FR 13: a lower number after an interrupted write is taken", async () => {
    const w = world(writing(800), "needs-review");
    await open(w);
    await tick();
    expect(text()).toContain("800 з");
    w.at.over = writing(0);
    await tick();
    expect(text()).toBe("Опрацьовано 0 з 1 200 рядків");
    expect(bar().getAttribute("aria-valuenow")).toBe("0");
  });

  it("IMP-08@main-flows FR 13: no number, a field absent or no rows — the empty track with no share", async () => {
    const w = world();
    await open(w);
    for (const over of [
      { applying: true, applyProgress: null },
      { applying: true },
      { applying: true, applyProgress: { done: 0, rows: 0 } },
    ]) {
      w.at.over = over;
      await tick();
      expect(bar().getAttribute("aria-valuenow")).toBeNull();
      expect(text()).toBe("Застосовуємо імпорт");
      expect(document.querySelector(".ws-progress-fill")).toBeNull();
    }
  });

  it("IMP-08@main-flows FR 13: all rows handled before the answer — a full bar and «завершуємо»", async () => {
    const w = world(writing(1200));
    await open(w);
    await tick();
    expect(bar().getAttribute("aria-valuenow")).toBe("1200");
    expect(screen.getByText(/Усі рядки опрацьовано, завершуємо імпорт\./)).toBeTruthy();
    expect(screen.queryByText(/Готово ·/)).toBeNull();
    // The write ended, the answer not yet here: the full bar stays.
    w.at.state = "applied";
    w.at.over = {};
    await tick();
    expect(bar().getAttribute("aria-valuenow")).toBe("1200");
  });

  it("IMP-08@main-flows FR 13: a failed read keeps the number, shows no error, and the next one reads again", async () => {
    const w = world(writing(400));
    await open(w);
    await tick();
    w.at.fail = true;
    await tick();
    expect(text()).toContain("400 з");
    expect(screen.queryByRole("alert")).toBeNull();
    w.at.fail = false;
    w.at.over = writing(500);
    await tick();
    expect(text()).toContain("500 з");
    expect(w.applies()).toBe(1);
  });

  it("IMP-08@main-flows FR 13: one read at a time, none after the answer, and a late read changes nothing", async () => {
    const w = world(writing(100));
    await open(w);
    await tick();
    w.at.hold = true;
    await tick();
    const before = w.reads();
    await tick(5000);
    expect(w.reads()).toBe(before);
    w.answer(ok);
    await tick(0);
    expect(shown()).toBeTruthy();
    // The step's own header reads the batch once it shows the outcome; the progress reads are over.
    const after = w.reads();
    w.at.held!({ status: 200, body: {} });
    await tick(5000);
    expect(shown()).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Застосовуємо імпорт" })).toBeNull();
    expect(w.reads()).toBe(after);
  });

  it("IMP-08@main-flows FR 13: leaving the step stops the reads", async () => {
    const w = world(writing(100));
    const view = await open(w);
    await tick();
    view.unmount();
    const before = w.reads();
    await tick(10_000);
    expect(w.reads()).toBe(before);
    w.answer(ok);
  });

  it("IMP-08@main-flows FR 13: the step opened again while this page's apply runs shows the progress, with one apply", async () => {
    const w = world(writing(100));
    (await open(w)).unmount();
    await open(w);
    await tick();
    expect(text()).toContain("100 з");
    expect(w.applies()).toBe(1);
    w.answer(ok);
    await tick(0);
    expect(shown()).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 13: opened while the batch is already being written", () => {
  it("IMP-08@main-flows FR 13: the same progress, no apply, then the result without «вже застосовано»", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    expect(text()).toBe("Опрацьовано 600 з 1 200 рядків");
    w.at.over = writing(700);
    await tick();
    expect(text()).toContain("700 з");
    w.at.over = {};
    await tick();
    expect(shown()).toBeTruthy();
    expect(screen.queryByText(/Імпорт уже застосовано/)).toBeNull();
    expect(w.applies()).toBe(0);
  });

  it("IMP-08@main-flows FR 13: the write given up — the step as for any batch not applied, and no apply", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    w.at.state = "needs-review";
    w.at.over = {};
    await tick();
    await tick(0);
    expect(screen.getByRole("heading", { name: "Застосувати імпорт?" })).toBeTruthy();
    expect(w.applies()).toBe(0);
  });

  it("IMP-08@main-flows FR 13: a standing number — «Оновити» and «Продовжити застосування», the reads slow and end", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    for (let i = 0; i < APPLY_STALLED_READS; i++) await tick();
    expect(screen.getByText(/Застосування давно не просувається/)).toBeTruthy();
    expect(text()).toContain("600 з");
    const before = w.reads();
    await tick(APPLY_SLOW_MS - 1);
    expect(w.reads()).toBe(before);
    for (let i = 0; i < APPLY_SLOW_READS + 5; i++) await tick(APPLY_SLOW_MS);
    const ended = w.reads();
    expect(ended).toBe(before + APPLY_SLOW_READS);
    fireEvent.click(screen.getByRole("button", { name: "Оновити" }));
    await tick(0);
    expect(w.reads()).toBe(ended + 1);
    expect(screen.getByRole("button", { name: "Продовжити застосування" })).toBeTruthy();
    w.at.over = writing(650);
    await tick();
    expect(screen.queryByRole("button", { name: "Оновити" })).toBeNull();
    expect(w.applies()).toBe(0);
  });

  it("IMP-08@main-flows FR 13, IMP-04@main-flows FR 7: «Продовжити застосування» sends one apply and shows its outcome", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    for (let i = 0; i < APPLY_STALLED_READS; i++) await tick();
    fireEvent.click(screen.getByRole("button", { name: "Продовжити застосування" }));
    await tick(0);
    expect(w.applies()).toBe(1);
    w.answer(ok);
    await tick(0);
    expect(shown()).toBeTruthy();
  });

  it("IMP-08@main-flows FR 13: reads that only fail also end", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    w.at.fail = true;
    for (let i = 0; i < APPLY_STALLED_READS + APPLY_SLOW_READS + 10; i++) await tick(APPLY_SLOW_MS);
    const ended = w.reads();
    await tick(APPLY_SLOW_MS * 3);
    expect(w.reads()).toBe(ended);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(text()).toContain("600 з");
  });

  it.each([
    [1, "з 1 рядка", "of 1 row"],
    [3, "з 3 рядків", "of 3 rows"],
    [5, "з 5 рядків", "of 5 rows"],
    [21, "з 21 рядка", "of 21 rows"],
  ])("IMP-08@main-flows FR 13: the plural form for %i rows", async (rows, ukText, enText) => {
    const w = world(writing(1, rows), "applied");
    await open(w);
    expect(text()).toContain(ukText);
    const form = new Intl.PluralRules("en-GB").select(rows) === "one" ? "one" : "other";
    expect(en[`importResult.applying.rows.${form}`].replace("{count}", String(rows))).toContain(enText);
    expect(uk["importResult.applying.finishing"]).not.toContain("—");
  });
});

describe("IMP-08@main-flows FR 13: «Зупинити»", () => {
  const button = () => screen.getByRole("button", { name: "Зупинити" });
  const stopped = () => screen.queryByRole("heading", { name: "Імпорт зупинено" });
  const refused: Reply = problem(409, "IMPORT_APPLY_STOPPED");
  const press = async (w: ReturnType<typeof world>) => {
    button().focus();
    fireEvent.click(button());
    await tick(0);
    return w;
  };

  it("IMP-08@main-flows FR 13, AC75: stopped — «Застосувати» again, says the transactions were not added, focus on the heading", async () => {
    armApply(BATCH);
    const w = world(writing(300));
    await open(w);
    await press(w);
    expect(w.stops()).toBe(1);
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button());
    expect(screen.getByRole("heading", { name: "Зупиняємо імпорт…" })).toBeTruthy();
    expect(screen.getByText("Не закривайте цю сторінку, доки імпорт не зупиниться.")).toBeTruthy();
    fireEvent.click(button());
    await tick(0);
    expect(w.stops()).toBe(1);
    await act(async () => w.answer(refused));
    await tick(0);
    expect(stopped()).toBeTruthy();
    expect(document.activeElement).toBe(stopped());
    expect(screen.getByText(/Транзакції цього імпорту не додано/)).toBeTruthy();
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Перевірка");
    expect(screen.getByRole("button", { name: "Застосувати" })).toBeTruthy();
    expect(w.applies()).toBe(1);
  });

  it("IMP-08@main-flows FR 13: a failed stop says so and can be pressed again", async () => {
    armApply(BATCH);
    const w = world(writing(300));
    w.at.stop = problem(500, "INTERNAL");
    await open(w);
    await press(w);
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося зупинити");
    expect(button().getAttribute("aria-disabled")).toBeNull();
    w.at.stop = stopping(true);
    await press(w);
    expect(w.stops()).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-08@main-flows FR 13: nothing written yet — asked again until the write takes the stop", async () => {
    armApply(BATCH);
    const w = world();
    w.at.stop = stopping(false);
    await open(w);
    await press(w);
    await tick();
    expect(w.stops()).toBe(2);
    w.at.stop = stopping(true);
    await tick();
    await tick();
    await tick();
    expect(w.stops()).toBe(3);
  });

  it("IMP-08@main-flows FR 13: a stop after the write committed shows the result with «Відкотити»", async () => {
    armApply(BATCH);
    const w = world(writing(1200));
    await open(w);
    await press(w);
    await act(async () => w.answer(ok));
    await tick(0);
    expect(shown()).toBeTruthy();
    expect(stopped()).toBeNull();
    expect(document.activeElement).toBe(shown());
  });

  it("IMP-08@main-flows FR 13: another member's import, which the person may not cancel, has no «Зупинити»", async () => {
    const w = world({ ...writing(600), cancelAllowed: false }, "applied");
    await open(w);
    expect(screen.getByText(/Опрацьовано/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Зупинити" })).toBeNull();
  });

  it("IMP-08@main-flows FR 13: a watched write that is stopped ends on the same view", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    await press(w);
    w.at.state = "needs-review";
    w.at.over = {};
    await tick();
    await tick(0);
    expect(stopped()).toBeTruthy();
    expect(w.applies()).toBe(0);
  });
});

describe("IMP-08@main-flows FR 13: «Продовжити застосування» after a stop", () => {
  it("IMP-08@main-flows FR 13: the resumed write can be stopped again", async () => {
    const w = world(writing(600), "applied");
    await open(w);
    fireEvent.click(screen.getByRole("button", { name: "Зупинити" }));
    await tick(0);
    for (let i = 0; i < 70; i++) await tick();
    fireEvent.click(screen.getByRole("button", { name: "Продовжити застосування" }));
    await tick(0);
    await tick();
    expect(w.applies()).toBe(1);
    expect(screen.queryByText("Зупиняємо імпорт…")).toBeNull();
    expect(screen.getByRole("button", { name: "Зупинити" }).getAttribute("aria-disabled")).toBeNull();
  });
});
