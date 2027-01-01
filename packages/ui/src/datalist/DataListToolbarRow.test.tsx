import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { describe, expect, it } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { DataList } from "./DataList.tsx";
import { EMPTY_DATA_LIST_STATE } from "./dataListModel.ts";
import type { SavedViewsController } from "./SavedViews.tsx";

const done = () => Promise.resolve("ok" as const);
const controller: SavedViewsController = {
  views: [],
  active: null,
  onApply: () => undefined,
  onSave: done,
  onUpdate: done,
  onRename: done,
  onDefault: done,
  onDelete: done,
};

describe("DataList toolbar", () => {
  it("DAT-01@accounts FR 7: «Збережені вигляди» stand in the one toolbar row beside «Фільтри» (#2736)", () => {
    render(
      <I18nProvider>
        <HideAmountsProvider initialHidden={false}>
          <DataList
            label="Колекція"
            fields={[{ key: "kind", label: "Вид", filter: [{ value: "wine", label: "Вино" }] }]}
            records={[
              { id: "a", label: "a", values: {}, cells: { kind: "" }, card: { title: "a" }, actions: [] },
            ]}
            state={EMPTY_DATA_LIST_STATE}
            onState={() => undefined}
            empty={{ title: "Порожньо", text: "Додайте запис" }}
            savedViews={controller}
          />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    const row = screen.getByRole("toolbar").querySelector(".ws-toolbar-start")!;
    expect(row.contains(screen.getByRole("button", { name: "Фільтри" }))).toBe(true);
    expect(row.contains(screen.getByRole("button", { name: "Збережені вигляди" }))).toBe(true);
  });
});
