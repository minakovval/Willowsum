import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { WizardDemo } from "./WizardDemo.tsx";

afterEach(cleanup);

/** CMP-14@main-flows, SCR-02@main-flows, DS-14@main-flows: the gallery entry shows the real components. Synthetic data. */
describe("G12б gallery: /gallery/tokens#g-wizard", () => {
  it.each(["uk", "en"] as const)(
    "CMP-14@main-flows gallery (%s): the step row, the markers, the bar and the decision list are all shown",
    (locale) => {
      const { container } = render(
        <I18nProvider initialLocale={locale}>
          <WizardDemo />
        </I18nProvider>,
      );
      expect(screen.getAllByRole("list").length).toBeGreaterThanOrEqual(4);
      expect(container.querySelectorAll(".ws-step-marker").length).toBeGreaterThanOrEqual(8);
      expect(screen.getAllByRole("group").length).toBe(4);
      expect(container.querySelectorAll(".ws-decision-row").length).toBe(5);
      expect(container.querySelector('.ws-stepper-step[data-state="error"]')).not.toBeNull();
    },
  );
});
