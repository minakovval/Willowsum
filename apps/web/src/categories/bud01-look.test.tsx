import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { CategoryChip, CategorySelect, colors } from "@willowsum/ui";
import type { CategoryGroups } from "../import/doneApi.ts";
import { categoriesOf } from "../transactions/review.ts";
import { choicesOf } from "../transactions/ReviewQueue.tsx";
import { categoryIndex } from "./look.ts";

/** Two card colours: any two that differ will do. */
const PLUM = colors["chart-cat-1"].light;
const PINK = colors["chart-cat-2"].light;
/** The same colour as the browser writes it back from an inline style. */
const written = (color: string) => {
  const el = document.createElement("i");
  el.style.backgroundColor = color;
  return el.style.backgroundColor;
};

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
      color: PLUM,
      icon: "wallet",
      iconTone: "white",
    },
    {
      id: "c0000000-0000-4000-8000-000000000002",
      kind: "income",
      name: "Підробіток",
      hidden: false,
      color: PINK,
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

const SALARY = { color: PLUM, icon: "wallet", iconTone: "white" };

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
    expect(disc.style.backgroundColor).toBe(written(PINK));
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
    expect(disc.style.backgroundColor).toBe(written(PLUM));
    expect(disc.dataset["icon"]).toBe("wallet");
  });
});
