import { act, render, screen } from "@testing-library/react";
import { CATALOGUES, I18nProvider, LANGUAGES, placeholdersOf, translate, useI18n } from "./index.ts";
import type { MessageKey } from "./types.ts";
import { BRAND_NAME } from "./brand.generated.ts";

describe("catalogues", () => {
  const ukKeys = Object.keys(CATALOGUES.uk).sort();

  it.each(LANGUAGES.map((l) => l.code))("%s has exactly the Ukrainian keys, all non-empty", (code) => {
    const catalogue = CATALOGUES[code];
    expect(Object.keys(catalogue).sort()).toEqual(ukKeys);
    for (const key of ukKeys) expect(catalogue[key as MessageKey].trim()).not.toBe("");
  });

  it.each(LANGUAGES.map((l) => l.code))("%s uses the same placeholders as English", (code) => {
    for (const key of ukKeys as MessageKey[]) {
      expect(placeholdersOf(CATALOGUES[code][key]), key).toEqual(placeholdersOf(CATALOGUES.en[key]));
    }
  });

  it("keeps the product name untranslated in every language (DS-02) (DS-02@poc FR 1)", () => {
    for (const { code } of LANGUAGES) expect(CATALOGUES[code]["brand.name"]).toBe(BRAND_NAME);
  });
});

describe("translate", () => {
  it("substitutes placeholders (DS-02@poc FR 12)", () => {
    expect(translate("uk", "document.title", { page: "Net worth" })).toBe(`${BRAND_NAME} · Net worth`);
  });

  it("leaves an unknown placeholder visible rather than failing", () => {
    expect(translate("en", "document.title", {})).toBe(`${BRAND_NAME} · {page}`);
  });
});

describe("I18nProvider", () => {
  function Probe() {
    const { t, setLocale } = useI18n();
    return (
      <button type="button" onClick={() => setLocale("en")}>
        {t("shell.nav.money")}
      </button>
    );
  }

  it("defaults to Ukrainian, switches language and sets lang on the root element", () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByRole("button").textContent).toBe("Гроші");
    expect(document.documentElement.lang).toBe("uk");
    act(() => screen.getByRole("button").click());
    expect(screen.getByRole("button").textContent).toBe("Money");
    expect(document.documentElement.lang).toBe("en");
  });
});
