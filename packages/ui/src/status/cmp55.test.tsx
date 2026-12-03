import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { usageFill } from "./rules.ts";
import { UsageStatus } from "./UsageStatus.tsx";

afterEach(cleanup);
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ").trim();
const wrap = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);

describe("CMP-55@PoC the usage bar of a budget row", () => {
  it("CMP-55@PoC AC4: the bar is a 6 px pill on the track and under it come the marker and the word of the state", () => {
    const { container } = wrap(<UsageStatus spent="380" limit="500" />);
    const usage = container.querySelector(".ws-usage")!;
    const [track, status] = Array.from(usage.children);
    expect(track!.className).toBe("ws-usage-track");
    expect(status!.classList.contains("ws-status")).toBe(true);
    expect(norm(status!.textContent)).toContain("є залишок");
    expect(status!.querySelector(".ws-status-marker")!.textContent).not.toBe("");
  });

  it("CMP-55@PoC AC6: 86 % of the limit — the fill is the scale colour at 86 %, the marker and the word «! майже вичерпано · 86 %» stay `on-warning`", () => {
    const { container } = wrap(<UsageStatus spent="86" limit="100" />);
    const fill = container.querySelector<HTMLElement>(".ws-usage-fill")!;
    expect(fill.style.inlineSize).toBe("86%");
    expect(fill.style.backgroundColor).toBe(usageFill("86"));
    const status = container.querySelector(".ws-status")!;
    expect(status.getAttribute("data-ink")).toBe("on-warning");
    expect(norm(status.textContent)).toContain("майже вичерпано · 86 %");
  });
});
