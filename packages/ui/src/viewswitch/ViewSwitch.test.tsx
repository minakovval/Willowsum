import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { vi } from "vitest";
import { useState } from "react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, contrastRatio, layout, space } from "../tokens/index.ts";
import { ErrorState } from "../states/ErrorState.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { ViewSwitch, useStoredView, type ViewOption } from "./ViewSwitch.tsx";

/**
 * CMP-58@accounts «Перемикач вигляду»: AC3–AC9 and EC1–EC3 of docs/requirements/cmp/CMP-58.poc-v2.md, named by number.
 * AC1–AC2 (the «Кільце» view of «Куди пішов дохід») wait for the requirements PR B0; AC10 (no «Таблиця» item, the table
 * of the same numbers under the chart in every view) is a property of the chart card and is tested when the charts move
 * to ViewSwitch (the same follow-up). Not covered here.
 */
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";

const CHART_VIEWS: ViewOption[] = [
  { id: "band", label: "Смуга", icon: "chart-stacked" },
  { id: "donut", label: "Кільце", icon: "pie" },
  { id: "waterfall", label: "Водоспад", icon: "chart-waterfall" },
];
const LIST_VIEWS: ViewOption[] = [
  { id: "cards", label: "Картки", icon: "card" },
  { id: "table", label: "Таблиця", icon: "table" },
];

function Card({
  id,
  views = CHART_VIEWS,
  fallback = "band",
}: {
  id: string;
  views?: ViewOption[];
  fallback?: string;
}) {
  const [view, setView] = useStoredView(id, views, fallback);
  return (
    <section aria-label={id}>
      <ViewSwitch variant="menu" views={views} value={view} onChange={setView} />
      <p data-testid={`${id}-content`}>{view}</p>
    </section>
  );
}

const renderUk = (ui: React.ReactNode) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);
const tipOf = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)!;

beforeEach(() => window.localStorage.clear());

describe("CMP-58@accounts ViewSwitch", () => {
  it("CMP-58@accounts AC3: two cards show the same view button — one icon, 16 px in a 28 × 28 px field, no border, ink-muted 566174", () => {
    renderUk(
      <>
        <Card id="a" />
        <Card id="b" views={CHART_VIEWS.slice(1)} fallback="donut" />
      </>,
    );
    const buttons = screen.getAllByRole("button", { name: /^Вигляд:/ });
    expect(buttons).toHaveLength(2);
    const icons = buttons.map((b) => b.querySelector("svg")!);
    expect(icons[0]!.innerHTML).toBe(icons[1]!.innerHTML);
    expect(icons[0]!.getAttribute("width")).toBe("16");
    const button = rule(".ws-view-button");
    expect(button).toMatch(/inline-size:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/); // 24 + 4 = 28
    expect(button).toMatch(/border:\s*0/);
    expect(button).toMatch(/background:\s*transparent/);
    expect(button).toMatch(/color:\s*var\(--ws-ink-muted\)/);
  });

  it("CMP-58@accounts AC4: Enter opens the menu on the current item, ↓ and Enter choose the next view, the menu closes, focus returns, «Показано: Кільце» is announced; Esc closes without a change", () => {
    renderUk(<Card id="a" />);
    const button = screen.getByRole("button", { name: "Вигляд: Смуга" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    act(() => button.focus());
    fireEvent.click(button); // Enter on a native button is a click
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["Смуга", "Кільце", "Водоспад"]);
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.click(items[1]!); // Enter on a native button is a click
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(screen.getByTestId("a-content").textContent).toBe("donut");
    expect(screen.getByRole("status").textContent).toBe("Показано: Кільце");
    expect(screen.getByRole("button", { name: "Вигляд: Кільце" })).toBe(button);

    fireEvent.click(button);
    fireEvent.keyDown(screen.getAllByRole("menuitemradio")[1]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(screen.getByTestId("a-content").textContent).toBe("donut");
  });

  it("CMP-58@accounts AC4: ↓ on the closed button opens the menu", () => {
    renderUk(<Card id="a" />);
    const button = screen.getByRole("button", { name: "Вигляд: Смуга" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("CMP-58@accounts AC5: in the list group → chooses the next view, wraps round, Home and End jump, and «Показано: Таблиця» is announced", () => {
    function List() {
      const [view, setView] = useStoredView("tx", LIST_VIEWS, "cards");
      return <ViewSwitch variant="group" views={LIST_VIEWS} value={view} onChange={setView} />;
    }
    renderUk(<List />);
    const group = screen.getByRole("radiogroup", { name: "Показати як" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1]);
    act(() => radios[0]!.focus());
    fireEvent.keyDown(radios[0]!, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Таблиця" }).getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Таблиця" }));
    expect(screen.getByRole("status").textContent).toBe("Показано: Таблиця");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Картки" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("radio", { name: "Таблиця" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("radio", { name: "Картки" }).getAttribute("aria-checked")).toBe("true");
  });

  it("CMP-58@accounts AC6: the choice «Картки» is kept after a reload for that list only", () => {
    function List({ id }: { id: string }) {
      const [view, setView] = useStoredView(id, LIST_VIEWS, "table");
      return (
        <section aria-label={id}>
          <ViewSwitch variant="group" views={LIST_VIEWS} value={view} onChange={setView} />
        </section>
      );
    }
    const first = renderUk(
      <>
        <List id="transactions" />
        <List id="debts" />
      </>,
    );
    fireEvent.click(within(screen.getByLabelText("transactions")).getByRole("radio", { name: "Картки" }));
    first.unmount(); // the page is reloaded
    renderUk(
      <>
        <List id="transactions" />
        <List id="debts" />
      </>,
    );
    const checked = (id: string) =>
      within(screen.getByLabelText(id)).getByRole("radio", { checked: true }).getAttribute("aria-label");
    expect(checked("transactions")).toBe("Картки");
    expect(checked("debts")).toBe("Таблиця");
  });

  it("CMP-58@accounts AC7: with fewer than two views there is no switch, in either variant", () => {
    const one = CHART_VIEWS.slice(0, 1);
    const { container } = renderUk(
      <>
        <ViewSwitch variant="menu" views={one} value="band" onChange={() => undefined} />
        <ViewSwitch variant="group" views={[]} value="" onChange={() => undefined} />
      </>,
    );
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("CMP-58@accounts AC8: the 28 × 28 px button has an invisible extension to a 44 × 44 px hit area", () => {
    const button = rule(".ws-view-button");
    expect(button).toMatch(/block-size:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/);
    const after = rule(".ws-view-button::after");
    expect(after).toMatch(/position:\s*absolute/);
    expect(after).toMatch(
      /inset:\s*calc\(\(var\(--ws-space-5\) \+ var\(--ws-space-1\) - var\(--ws-touch-target\)\) \/ 2\)/,
    );
    // inset = (28 − 44) / 2 = −8 px on every side: the box is 28 + 2 · 8 = 44 px.
    expect(layout["touch-target"]).toBe(44);
    expect(space["space-5"] + space["space-1"]).toBe(28);
  });

  it("CMP-58@accounts AC9: hover and keyboard focus show a tooltip with «Вигляд: <поточний вигляд>»; in the group each button's tooltip is its name", () => {
    renderUk(
      <>
        <Card id="a" />
        <ViewSwitch variant="group" views={LIST_VIEWS} value="cards" onChange={() => undefined} />
      </>,
    );
    const button = screen.getByRole("button", { name: "Вигляд: Смуга" });
    act(() => button.focus());
    expect(tipOf(button).textContent).toBe("Вигляд: Смуга");
    expect(tipOf(button).hidden).toBe(false);
    act(() => button.blur());
    const radio = screen.getByRole("radio", { name: "Таблиця" });
    fireEvent.mouseEnter(radio);
    expect(tipOf(radio).textContent).toBe("Таблиця");
    expect(tipOf(radio).hidden).toBe(false);
  });

  it("CMP-58@accounts menu: lists exactly the views it is given, with no extra «Таблиця» item", () => {
    renderUk(
      <>
        <Card id="a" />
        <figure>
          <figcaption>Таблиця тих самих чисел</figcaption>
          <table aria-label="Таблиця тих самих чисел" />
        </figure>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Смуга" }));
    expect(within(screen.getByRole("menu")).queryByRole("menuitemradio", { name: "Таблиця" })).toBeNull();
    expect(screen.getByRole("table", { name: "Таблиця тих самих чисел" })).toBeTruthy();
  });

  it("CMP-58@accounts EC1: a remembered view that is no longer available gives way to the card's default", () => {
    window.localStorage.setItem("ws.view.a", "waterfall");
    renderUk(<Card id="a" views={CHART_VIEWS.slice(0, 2)} fallback="band" />);
    expect(screen.getByTestId("a-content").textContent).toBe("band");
    expect(screen.getByRole("button", { name: "Вигляд: Смуга" })).toBeTruthy();
  });

  it("CMP-58@accounts EC2: while the data loads the switch is available; after a choice the data area shows a skeleton", () => {
    function Loading() {
      const [view, setView] = useStoredView("a", CHART_VIEWS, "band");
      const [ready, setReady] = useState(false);
      return (
        <>
          <ViewSwitch
            variant="menu"
            views={CHART_VIEWS}
            value={view}
            onChange={(id) => {
              setView(id);
              setReady(false);
            }}
          />
          <button onClick={() => setReady(true)}>готово</button>
          {ready ? <p>дані: {view}</p> : <Skeleton variant="block" height={120} />}
        </>
      );
    }
    const { container } = renderUk(<Loading />);
    expect(container.querySelector(".ws-skeleton")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Смуга" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Кільце" }));
    expect(container.querySelector(".ws-skeleton")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Вигляд: Кільце" })).toBeTruthy();
    fireEvent.click(screen.getByText("готово"));
    expect(container.querySelector(".ws-skeleton")).toBeNull();
    expect(screen.getByText("дані: donut")).toBeTruthy();
  });

  it("CMP-58@accounts EC3: after a load error the switch stays and the data area shows the error with «Спробувати ще раз» in every view", () => {
    function Failed() {
      const [view, setView] = useStoredView("a", CHART_VIEWS, "band");
      return (
        <>
          <ViewSwitch variant="menu" views={CHART_VIEWS} value={view} onChange={setView} />
          <ErrorState text="Не вдалося завантажити дані." code="CF-500" onRetry={() => undefined} />
        </>
      );
    }
    renderUk(<Failed />);
    for (const next of ["Кільце", "Водоспад"]) {
      fireEvent.click(screen.getByRole("button", { name: /^Вигляд:/ }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: next }));
      expect(screen.getByRole("button", { name: `Вигляд: ${next}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    }
  });
});

describe("CMP-58@accounts ViewSwitch: states and accessibility", () => {
  it("CMP-58@accounts states: disabled is inactive, keeps its tooltip with the reason and opens no menu", () => {
    renderUk(
      <ViewSwitch
        variant="menu"
        views={CHART_VIEWS}
        value="band"
        onChange={() => undefined}
        disabled
        disabledReason="дані ще не готові"
      />,
    );
    const button = screen.getByRole("button", { name: "Вигляд: Смуга" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.focus());
    expect(tipOf(button).textContent).toBe("Вигляд: Смуга · дані ще не готові");
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(rule('.ws-view-button[aria-disabled="true"]') + css).toMatch(/color:\s*var\(--ws-disabled-ink\)/);
  });

  it("CMP-58@accounts states, DS-01@poc FR27: a disabled view is reached by the arrows but is not picked by click, Enter or Space; the note says why", () => {
    const onChange = vi.fn();
    renderUk(
      <ViewSwitch
        variant="menu"
        views={[CHART_VIEWS[0]!, { ...CHART_VIEWS[1]!, disabled: true }]}
        value="band"
        onChange={onChange}
        note="Сірі вигляди з'являться пізніше"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Смуга" }));
    const [built, planned] = screen.getAllByRole("menuitemradio");
    fireEvent.keyDown(built!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(planned);
    expect(planned!.getAttribute("aria-disabled")).toBe("true");
    expect(tipOf(planned!).textContent).toBe("Сірі вигляди з'являться пізніше");
    fireEvent.click(planned!); // Enter and Space on a native button are a click
    fireEvent.keyDown(planned!, { key: "Enter" });
    fireEvent.keyDown(planned!, { key: " " });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("CMP-58@accounts states: focus has the 3 px focus ring at a 2 px offset; the current item is not marked by colour alone (check mark, underline)", () => {
    expect(rule(".ws-view-button:focus-visible")).toMatch(
      /outline:\s*var\(--ws-focus-ring-width\) solid var\(--ws-focus-ring-color\)/,
    );
    expect(rule(".ws-view-button:focus-visible")).toMatch(/outline-offset:\s*var\(--ws-focus-ring-offset\)/);
    expect(css).toMatch(
      /\.ws-view-button\[aria-checked="true"\] \{\s*border-block-end:[^;]*solid var\(--ws-brand\)/,
    );
    renderUk(<Card id="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Смуга" }));
    expect(screen.getByRole("menuitemradio", { name: "Смуга" }).querySelectorAll("svg")).toHaveLength(2); // icon + check
    expect(screen.getByRole("menuitemradio", { name: "Кільце" }).querySelectorAll("svg")).toHaveLength(1);
  });

  it("CMP-58@accounts states: hover and the open menu use ink on surface-300; contrast of the rest, hover and inactive icons is at least 3 : 1", () => {
    expect(css).toMatch(
      /\.ws-view-button:hover,\s*\.ws-view-button\[aria-expanded="true"\],\s*\.ws-view-button\[aria-checked="true"\] \{\s*background:\s*var\(--ws-surface-300\);\s*color:\s*var\(--ws-ink\)/,
    );
    const surface = colors["surface-100"].light;
    expect(contrastRatio(colors["ink-muted"].light, surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colors.ink.light, colors["surface-300"].light)).toBeGreaterThanOrEqual(4.5);
  });

  it("CMP-58@accounts reduced motion: the colour transition is switched off", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.ws-view-button \{\s*transition:\s*none/,
    );
  });

  it("CMP-58@accounts accessibility: axe finds no violation in the closed menu, the open menu and the group", async () => {
    const { container } = renderUk(
      <main>
        <h1>Картки</h1>
        <Card id="a" />
        <ViewSwitch variant="group" views={LIST_VIEWS} value="cards" onChange={() => undefined} />
      </main>,
    );
    const run = async () =>
      (await axe.run(container, { rules: { region: { enabled: false } } })).violations.map(
        (v) => `${v.id}: ${v.nodes[0]?.html}`,
      );
    expect(await run()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Смуга" }));
    expect(await run()).toEqual([]);
  });
});
