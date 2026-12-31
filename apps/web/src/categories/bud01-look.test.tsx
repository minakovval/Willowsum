import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { CategoryChip, CategorySelect } from "@willowsum/ui";
import type { CategoryGroups } from "../transactions/list.ts";
import { categoriesOf } from "../transactions/review.ts";
import { choicesOf } from "../transactions/ReviewQueue.tsx";
import { categoryIndex } from "./look.ts";

/**
 * BUD-01@PoC FR 10: a category's colour and icon come from its card (`GET /v1/categories`) wherever it is drawn —
 * never from the place of its group in the list. Synthetic categories.
 */
const INCOME = {
  id: "9a000000-0000-4000-8000-000000000009",
  kind: "income",
  name: "Дохід від роботи",
  categories: [
    {
      id: "c0000000-0000-4000-8000-000000000001",
      kind: "income",
      name: "Зарплата",
      hidden: false,
      color: "#7A1760",
      icon: "wallet",
      iconTone: "white",
    },
    {
      id: "c0000000-0000-4000-8000-000000000002",
      kind: "income",
      name: "Підробіток",
      hidden: false,
      color: "#F2A0D0",
      icon: "laptop",
      iconTone: "ink",
    },
  ],
};
// Four groups before it: by its place the group would be painted `chart-cat-5`, the red of the defect.
const GROUPS = [
  ...[1, 2, 3, 4].map((n) => ({ id: `g${n}`, kind: "expense", name: `Група ${n}`, categories: [] })),
  INCOME,
] as unknown as CategoryGroups;

const SALARY = { color: "#7A1760", icon: "wallet", iconTone: "white" };

afterEach(cleanup);

describe("BUD-01@PoC FR 10: colour and icon of the category's card", () => {
  it("BUD-01@PoC FR 10: the list, the detail and the queue take the card, not a tone by the group's place", () => {
    const listed = categoryIndex(GROUPS).get("c0000000-0000-4000-8000-000000000001")!;
    expect(listed).toEqual({ name: "Зарплата", card: SALARY });
    const queued = categoriesOf(GROUPS).byId.get("c0000000-0000-4000-8000-000000000001")!;
    expect(queued.card).toEqual(SALARY);
    expect(queued.tone).toBeUndefined();
    const offered = choicesOf(categoriesOf(GROUPS), "income")[0]!.categories[0]!;
    expect(offered).toEqual({
      value: "c0000000-0000-4000-8000-000000000001",
      label: "Зарплата",
      card: SALARY,
    });
  });

  it("BUD-01@PoC FR 10: the chip draws the card's circle with the name beside it", () => {
    const { container } = render(
      <I18nProvider>
        <CategoryChip category={categoryIndex(GROUPS).get("c0000000-0000-4000-8000-000000000002")!} />
      </I18nProvider>,
    );
    const disc = container.querySelector<HTMLElement>(".ws-category-disc")!;
    expect(disc.style.backgroundColor).toBe("rgb(242, 160, 208)");
    expect(disc.dataset["icon"]).toBe("laptop");
    expect(disc.dataset["iconTone"]).toBe("ink");
    expect(container.textContent).toContain("Підробіток");
  });

  it("BUD-01@PoC FR 10: a category of a form's list is the same circle", () => {
    const { container } = render(
      <I18nProvider>
        <CategorySelect
          label="Категорія"
          value="c0000000-0000-4000-8000-000000000001"
          onChange={() => {}}
          onCreate={() => {}}
          top={[]}
          groups={choicesOf(categoriesOf(GROUPS), "income")}
        />
      </I18nProvider>,
    );
    const disc = container.querySelector<HTMLElement>(".ws-category-disc")!;
    expect(disc.style.backgroundColor).toBe("rgb(122, 23, 96)");
    expect(disc.dataset["icon"]).toBe("wallet");
  });
});
