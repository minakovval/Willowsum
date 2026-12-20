import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { IconSetV2Demo } from "./IconSetV2Demo.tsx";

/** Release ds, row C2a: the «Іконки» section of /gallery/tokens in design v2. Synthetic data only. */
describe("CMP-33@ds, DS-12@ds: gallery icon section in design v2", () => {
  const renderDemo = () =>
    render(
      <I18nProvider initialLocale="uk">
        <IconSetV2Demo />
      </I18nProvider>,
    ).container;
  const codesIn = (el: Element) => [...el.querySelectorAll("code")].map((c) => c.textContent);

  it("DS-12@ds AC 9, FR 4: the five board groups with 22, 12, 9, 47 and 6 glyphs, then «інше» outside them", () => {
    const root = renderDemo();
    const groups = [...root.querySelectorAll(".gallery-icon-group")];
    expect(groups.map((g) => g.querySelector("h3")!.textContent)).toEqual([
      "Розділи",
      "Типи активів",
      "Гроші і покриття",
      "Дії й вигляди",
      "Навігація",
      "Стан",
      "Запасна іконка поза групами",
      "Страхування: п'ять видів і загальне",
    ]);
    const counts = groups.slice(0, 6).map((g) => g.querySelectorAll("li").length);
    expect(counts).toEqual([22, 12, 9, 47, 4, 2]);
    expect(codesIn(groups[6]!)).toEqual(["other"]);
    for (const icon of root.querySelectorAll(".ws-icon"))
      expect(icon.getAttribute("aria-hidden")).toBe("true");
  });

  it("CMP-33@ds AC5, DS-12@ds AC 4: the insurance family at 32 px — five kinds with the shield badge and plain insurance — and every composed pair", () => {
    const root = renderDemo();
    const family = root.querySelector("#g-icons-insurance")!;
    expect(codesIn(family)).toEqual([
      "insurance-health",
      "insurance-life",
      "insurance-home",
      "insurance-vehicle",
      "insurance-travel",
      "insurance",
    ]);
    const icons = [...family.querySelectorAll(".ws-icon")];
    expect(icons.map((i) => i.getAttribute("data-size"))).toEqual(Array(6).fill("32"));
    // The kinds are composed (object cut back around the badge), plain insurance is not.
    expect(icons.map((i) => i.querySelector("mask") !== null)).toEqual([true, true, true, true, true, false]);
    expect(screen.getByText("Батьківська і дочірня іконки")).toBeTruthy();
    expect(codesIn(root.querySelector(".gallery-icons--pairs")!)).toEqual([
      "debts → mortgage",
      "investments → investment-public",
      "investments → investment-private",
      "home → insurance-home",
      "vehicle → insurance-vehicle",
    ]);
  });
});
