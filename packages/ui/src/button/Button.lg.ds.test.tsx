// The stylesheet is read from disk; the component renders in jsdom.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { cssDeclarations, layout } from "../tokens/index.ts";
import { Button } from "./Button.tsx";

const sheet = cssDeclarations(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8"),
);
const value = (selector: string, property: string) =>
  sheet.find((d) => d.selector === selector && d.property === property)?.value;

const LG = '[data-design="v2"] .ws-button-lg, [data-design="v2"] .ws-dialog-actions > .ws-button';

describe("CMP-01@ds AC13: the `lg` size of dialogs and onboarding", () => {
  it("CMP-01@ds AC13: `lg` is as tall as the touch target; every button of a dialog action bar is `lg`", () => {
    expect(value(LG, "min-height")).toBe("var(--ws-touch-target)");
    expect(layout["touch-target"]).toBeGreaterThan(layout["control-md"]);
    expect(
      value(
        '[data-design="v2"] .ws-button-lg.ws-button-icon-only, [data-design="v2"] .ws-dialog-actions > .ws-button-icon-only',
        "min-width",
      ),
    ).toBe("var(--ws-touch-target)");
  });

  it("CMP-01@ds AC13: `size` «lg» adds its class; `md` and design v1 are left as they were", () => {
    render(
      <>
        <Button size="lg" label="Далі" />
        <Button label="Ні" />
      </>,
    );
    expect(screen.getByRole("button", { name: "Далі" }).classList).toContain("ws-button-lg");
    expect(screen.getByRole("button", { name: "Ні" }).className).toBe("ws-button");
    for (const d of sheet.filter((x) => /ws-button-lg/.test(x.selector)))
      for (const part of d.selector.split(", ")) expect(part).toContain('[data-design="v2"]');
  });
});
