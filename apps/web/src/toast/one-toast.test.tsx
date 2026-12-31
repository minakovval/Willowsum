import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { announceAccepted } from "../rules/suggestions/acceptedNotice.ts";
import { AcceptedToast } from "../rules/suggestions/AcceptedToast.tsx";
import { announceDeleted, clearDeleted } from "../transactions/deleted.ts";
import { DeletedToast } from "../transactions/DeletedToast.tsx";
import { AppToast } from "./AppToast.tsx";

/**
 * CMP-20@ds FR 4, AC4, AC11 (guide 12.7): whatever raises a message, at most one success or information message and
 * one unclosed error are on the screen. Synthetic data only.
 */
const accepted = {
  acceptanceId: "00000000-0000-4000-8000-000000000001",
  summary: { rules: 2, categorized: 5 },
  undoUntil: "2099-01-01T00:00:00Z",
  run: null,
  transfers: 0,
};

const shown = () => [...document.querySelectorAll<HTMLElement>(".ws-toast")];
const texts = () => shown().map((t) => t.querySelector(".ws-toast-text")!.textContent);

/** A source of messages as a page has it: a button raises a new one, closing or replacing drops it. */
function Source({ name, tone, onUndo }: { name: string; tone?: "error"; onUndo?: () => void }) {
  const [n, setN] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setN((v) => v + 1)}>
        {name}
      </button>
      {n > 0 ? (
        <AppToast
          key={n}
          tone={tone}
          text={`${name} ${n}`}
          closeLabel="Закрити"
          onDismiss={() => setN(0)}
          action={onUndo ? { label: "Відмінити", onAction: onUndo } : undefined}
        />
      ) : null}
    </>
  );
}
const raise = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
  cleanup();
  act(() => {
    clearDeleted();
    announceAccepted(null);
  });
});

describe("CMP-20@ds FR 4: one place for every message", () => {
  it("CMP-20@ds AC4: two real sources at once («Транзакцію видалено», then the accepted rules) show one message", () => {
    render(
      <>
        <DeletedToast />
        <AcceptedToast />
      </>,
    );
    act(() => announceDeleted("tx-1", { restorableUntil: "2099-01-01T00:00:00Z" }));
    expect(shown()).toHaveLength(1);
    act(() => announceAccepted(accepted));
    expect(shown()).toHaveLength(1);
    expect(texts()[0]).not.toContain("видалено");
    // The replaced one is gone for good: closing the new one does not bring it back.
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    expect(shown()).toHaveLength(0);
  });

  it("CMP-20@ds AC4: the new message replaces the old one, whose «Відмінити» goes without being run", () => {
    const undo = vi.fn();
    render(
      <>
        <Source name="перше" onUndo={undo} />
        <Source name="друге" />
      </>,
    );
    raise("перше");
    raise("друге");
    expect(texts()).toEqual(["друге 1"]);
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
    expect(undo).not.toHaveBeenCalled();
    // And back: the first source starts afresh and replaces the second.
    raise("перше");
    expect(texts()).toEqual(["перше 1"]);
  });

  it("CMP-20@ds AC11: a success stands with an open error, both in one stack; a new error replaces the error", () => {
    render(
      <>
        <Source name="помилка" tone="error" />
        <Source name="інша помилка" tone="error" />
        <Source name="успіх" />
      </>,
    );
    raise("помилка");
    raise("успіх");
    expect(texts().sort()).toEqual(["помилка 1", "успіх 1"]);
    expect(new Set(shown().map((t) => t.parentElement)).size).toBe(1);
    expect(shown()[0]!.parentElement!.className).toBe("ws-toast-stack");
    raise("інша помилка");
    expect(texts().sort()).toEqual(["успіх 1", "інша помилка 1"]);
  });

  it("CMP-20@ds AC9: replacing a message does not move the focus when it is not on the message", () => {
    render(
      <>
        <h1>Сторінка</h1>
        <DeletedToast />
        <Source name="друге" />
      </>,
    );
    act(() => announceDeleted("tx-1", { restorableUntil: "2099-01-01T00:00:00Z" }));
    (document.activeElement as HTMLElement | null)?.blur();
    // `fireEvent.click` leaves the focus on the page's body.
    raise("друге");
    expect(document.activeElement).toBe(document.body);
  });
});

/** The guard: a `Toast` drawn anywhere else is not counted by the rule above and lies over the other messages. */
describe("CMP-20@ds FR 4: nothing else in the app draws a toast", () => {
  const src = join(__dirname, "..");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(src, f));
  const allowed = ["toast/AppToast.tsx", "pages/ToastDemo.tsx"];

  it("CMP-20@ds FR 4: only `AppToast` (and the gallery demo) imports `Toast` or `ToastStack`", () => {
    expect(files.length).toBeGreaterThan(100);
    const offenders = files
      .filter((f) =>
        [
          ...readFileSync(f, "utf8").matchAll(/import\s+(?!type\b)([^;]*?)from\s+"@willowsum\/ui[^"]*"/g),
        ].some((m) => /\*\s*as\b|(?<![\w$])(?<!type\s)Toast(Stack)?(?![\w$])/.test(m[1]!)),
      )
      .map((f) => relative(src, f).split(sep).join("/"))
      .filter((f) => !allowed.includes(f));
    expect(offenders).toEqual([]);
  });
});
