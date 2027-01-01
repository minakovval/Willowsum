import { readFileSync } from "node:fs";
import { join } from "node:path";

/** One look for a checkbox on every screen. jsdom has no layout, so the rule is read and matched. */
const css = readFileSync(join(import.meta.dirname, "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(
  ([, selector, body]) =>
    selector?.includes('input[type="checkbox"]') && body?.includes("--ws-checkbox-size"),
);
const selector = rule?.[1]?.trim() ?? "never";

function box(attributes: Record<string, string>): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "checkbox";
  for (const [name, value] of Object.entries(attributes)) input.setAttribute(name, value);
  document.body.append(input);
  return input;
}

describe("the look of a native checkbox", () => {
  beforeAll(() => document.documentElement.setAttribute("data-design", "v2"));
  afterAll(() => document.documentElement.removeAttribute("data-design"));
  afterEach(() => document.body.replaceChildren());

  it("BUD-07@poc: takes the size and colour of the shared Checkbox on every screen", () => {
    expect(rule?.[2]).toMatch(/inline-size: var\(--ws-checkbox-size/);
    expect(rule?.[2]).toMatch(/block-size: var\(--ws-checkbox-size/);
    expect(rule?.[2]).toMatch(/accent-color: var\(--ws-brand\)/);
    const plain: Record<string, string>[] = [{}, { class: "sug-check" }, { class: "auth-captcha-box" }];
    for (const attributes of plain) {
      expect(box(attributes).matches(selector)).toBe(true);
    }
  });

  it("BUD-07@poc: leaves the switches, the shared Checkbox and the row checkbox as they are", () => {
    const own: Record<string, string>[] = [
      { role: "switch" },
      { class: "ws-checkbox-input" },
      { class: "ws-row-check" },
    ];
    for (const attributes of own) {
      expect(box(attributes).matches(selector)).toBe(false);
    }
    const inSwitch = document.createElement("label");
    inSwitch.className = "ws-switch";
    const input = box({});
    inSwitch.append(input);
    document.body.append(inSwitch);
    expect(input.matches(selector)).toBe(false);
  });
});
