import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { describe, expect, it } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { TransactionRow } from "./TransactionRow.tsx";

const row = (fromGoal: boolean) => (
  <I18nProvider>
    <HideAmountsProvider initialHidden={false}>
      <TransactionRow
        merchant="Готель «Синтетичний»"
        date="2026-10-10"
        category={{ name: "Подорожі", icon: "budget", tone: 2 }}
        amount={{ value: "-1800.00", currency: "EUR" }}
        fromGoal={fromGoal}
        onOpen={() => undefined}
      />
    </HideAmountsProvider>
  </I18nProvider>
);

describe("BUD-06@PoC FR 9: «з цілі» on a row", () => {
  it("BUD-06@PoC FR 9: an expense paid from a savings goal carries the mark «з цілі» beside the merchant, in the row's name too", () => {
    render(row(true));
    expect(screen.getByText("з цілі")).toBeTruthy();
    expect(document.querySelector('[aria-label*="з цілі"]')).not.toBeNull();
  });

  it("BUD-06@PoC FR 9: an expense not paid from a goal has no such mark", () => {
    render(row(false));
    expect(screen.queryByText("з цілі")).toBeNull();
  });
});
