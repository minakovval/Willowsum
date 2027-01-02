import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CATALOGUES, I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import type { Recognition } from "./api.ts";
import { ReadSection } from "./ReviewSections.tsx";
import { SourceQuestionsSection } from "./SourceQuestions.tsx";
import type { Answers } from "./model.ts";

/**
 * BUD-21@poc FR 4, FR 5, FR 27, FR 31 — S-299 «Перевірка розпізнавання», the block «Як прочитано файл» on a bank's
 * history file of many columns: every column card names its column, every role the server gives has a name, the date's
 * parts show «Дата», the evidence says something true, and the cards are wide enough for the longest role name. The
 * server's answer is built here; reading the file is the server's own tests. Synthetic headers and values only.
 */
const decision = (value: string, evidence: unknown[] = []) => ({
  chosen: { value, label: value, score: 0.9, examples: [] },
  alternatives: [],
  evidence,
  flags: [],
});

const COLUMNS: readonly [string | null, string, unknown[]][] = [
  ["Номер операції", "reference", [{ code: "content", count: 167, of: 167, word: "text" }]],
  ["День", "date", [{ code: "date-part", column: 2, word: "day", count: 1200, of: 1200 }]],
  ["Місяць", "date", [{ code: "date-part", column: 3, word: "month", count: 1200, of: 1200 }]],
  ["Рік", "date", [{ code: "date-part", column: 4, word: "year", count: 1200, of: 1200 }]],
  ["Дата і час операції", "ignore", [{ code: "content", count: 833, of: 967, word: "date" }]],
  ["Опис операції", "description", [{ code: "content", count: 999, of: 999, word: "text" }]],
  ["Тип", "transfer-flag", [{ code: "transfer-values", count: 6, of: 1000 }]],
  ["Категорія", "category", [{ code: "content", count: 1000, of: 1000, word: "text" }]],
  ["Сума", "amount", [{ code: "content", count: 1000, of: 1000, word: "number" }]],
  ["MCC", "mcc", [{ code: "content", count: 618, of: 618, word: "number" }]],
  ["Сума у валюті операції", "original-amount", []],
  ["Курс", "exchange-rate", []],
  ["Сума у валюті картки", "ignore", [{ code: "content", count: 985, of: 985, word: "number" }]],
  ["Комісія (грн)", "fee", []],
  ["Залишок після операції", "balance", []],
  ["Валюта операції", "original-currency", []],
  ["Дата валютування", "value-date", []],
  ["Списання", "debit", []],
  ["Зарахування", "credit", []],
  ["Валюта", "currency", []],
  ["Статус", "status", []],
  ["Категорія банку", "bank-category", []],
  [
    "Коментар",
    "ignore",
    [
      { code: "empty-column", column: 23, count: 0, of: 1200 },
      { code: "content", count: 0, of: 0, word: "empty" },
    ],
  ],
  [null, "ignore", [{ code: "content", count: 0, of: 0, word: "empty" }]],
];

const recognition = (over: Record<string, unknown> = {}) =>
  ({
    table: { headerRow: 1, dataRows: 1200, evidence: [] },
    encoding: { chosen: { value: "utf-8", score: 1 }, alternatives: [] },
    delimiter: { chosen: { value: ";", score: 1 }, alternatives: [] },
    columns: COLUMNS.map(([header, role, evidence], i) => ({
      column: i + 1,
      header,
      role: decision(role, evidence),
    })),
    dates: {
      ...decision("dmy"),
      chosen: { value: { order: "dmy", format: "DD.MM.YYYY" }, label: "", score: 1, examples: [] },
    },
    numbers: {
      ...decision(""),
      chosen: {
        value: { decimalSeparator: ",", thousandsSeparator: " " },
        label: "",
        score: 1,
        examples: [],
      },
    },
    sign: decision("as-printed"),
    examples: [],
    labels: { items: [], more: false },
    transfers: { values: [], more: false },
    accounts: { values: [], more: false },
    summary: { rows: 1200, read: 1200, transfers: 0, skipped: [], tagsSkipped: 0 },
    missing: [],
    mapping: null,
    dateSource: null,
    amountColumn: null,
    operationTypes: null,
    ...over,
  }) as unknown as Recognition;

function showRead(rec = recognition()) {
  render(
    <I18nProvider>
      <ReadSection rec={rec} locked={false} onReread={() => undefined} />
    </I18nProvider>,
  );
  return screen.getByRole("region", { name: "Як прочитано файл" });
}

/** The stylesheet of the step, comments dropped (jsdom does not apply it). */
const stylesheet = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "history.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The card of a column, found by the label above its role select. */
const card = (region: HTMLElement, name: string) =>
  within(region).getByText(name, { selector: ".ws-select-label" }).closest(".hist-column") as HTMLElement;
/** The text of an element, its spaces plain (numbers are kept together with no-break spaces). */
const text = (e: Element | null) => (e?.textContent ?? "").replace(/\s/gu, " ");
/** The role the card shows as chosen. */
const roleOf = (region: HTMLElement, name: string) =>
  card(region, name).querySelector(".ws-select-value")!.textContent;

beforeAll(() => installMatchMedia());

describe("BUD-21@poc FR 5: every column card names its column", () => {
  it("BUD-21@poc FR 5: each card shows its column's header above the role select, and it is the select's name; a column without a header is «Колонка N»", () => {
    const region = showRead();
    expect(region.querySelectorAll(".hist-column")).toHaveLength(COLUMNS.length);
    for (const [header, role] of [
      ["Номер операції", "Номер транзакції"],
      ["Категорія", "Категорія"],
      ["Сума у валюті картки", "Не використовувати"],
      ["Колонка 24", "Не використовувати"],
    ] as const) {
      const label = card(region, header).querySelector(".ws-select-label")!;
      expect(label.textContent).toBe(header);
      expect(within(region).getByRole("button", { name: `${header} ${role}` })).toBeTruthy();
    }
  });
});

describe("BUD-21@poc FR 5: the column's name is shown and the role is never cut at 1280 px", () => {
  it("BUD-21@poc FR 5: no rule of the stylesheet hides the label of a column card", () => {
    const region = showRead();
    const select = card(region, "Номер операції").querySelector(".ws-select-label")!.parentElement!;
    const classes = [...select.classList].filter((c) => c.startsWith("hist-"));
    expect(classes).not.toHaveLength(0);
    for (const cls of classes)
      expect(stylesheet).not.toMatch(new RegExp(`\\.${cls}\\s+\\.ws-select-label\\s*\\{[^}]*clip-path`));
  });

  it("BUD-21@poc FR 5: a column card is at least 256 px wide, so «Не використовувати» and «Сума у валюті транзакції» fit", () => {
    const columns = /\.hist-columns\s*\{([^}]*)\}/.exec(stylesheet)?.[1] ?? "";
    expect(columns).toContain(
      "grid-template-columns: repeat(auto-fill, minmax(calc(var(--ws-space-8) * 4), 1fr));",
    );
    const one = /\.hist-column\s*\{([^}]*)\}/.exec(stylesheet)?.[1] ?? "";
    expect(one).not.toContain("inline-size: calc(");
  });
});

describe("BUD-21@poc FR 4: every role the server gives has a name", () => {
  it("BUD-21@poc FR 4: the roles the engine finds besides the ten of the file — operation number, MCC, rate, fee, balance, the operation's currency and others — are named, never «Інша роль: …» with a code", () => {
    const region = showRead();
    const shown: Record<string, string> = {
      "Номер операції": "Номер транзакції",
      MCC: "MCC",
      Курс: "Курс",
      "Комісія (грн)": "Комісія",
      "Залишок після операції": "Залишок",
      "Валюта операції": "Валюта транзакції",
      "Сума у валюті операції": "Сума у валюті транзакції",
      "Дата валютування": "Дата валютування",
      Списання: "Списання",
      Зарахування: "Зарахування",
      Валюта: "Валюта",
      Статус: "Статус",
      "Категорія банку": "Категорія банку",
    };
    for (const [header, role] of Object.entries(shown)) expect(roleOf(region, header)).toBe(role);
    expect(region.textContent).not.toMatch(/Інша роль|reference|exchange-rate|original-currency/);
  });

  it("BUD-21@poc FR 4: the names of the roles are in Ukrainian and English alike", () => {
    const keys = (m: Record<string, string>) => Object.keys(m).filter((k) => k.startsWith("history.role."));
    const { uk, en } = CATALOGUES;
    expect(keys(en).sort()).toEqual(keys(uk).sort());
    for (const role of [
      "reference",
      "mcc",
      "exchange-rate",
      "fee",
      "balance",
      "original-currency",
      "original-amount",
      "value-date",
      "debit",
      "credit",
      "currency",
      "status",
      "bank-category",
    ]) {
      expect(uk[`history.role.${role}` as keyof typeof uk]).toBeTruthy();
      expect(en[`history.role.${role}` as keyof typeof en]).toBeTruthy();
    }
  });
});

describe("BUD-21@poc FR 27: the columns of the date's parts show «Дата»", () => {
  it("BUD-21@poc FR 27: «День», «Місяць», «Рік» of the chosen source show the role «Дата» and the part each gives", () => {
    const region = showRead();
    for (const [header, part] of [
      ["День", "день"],
      ["Місяць", "місяць"],
      ["Рік", "рік"],
    ] as const) {
      expect(roleOf(region, header)).toBe("Дата");
      expect(card(region, header).textContent).toContain(`Частина дати: ${part}`);
    }
  });
});

describe("BUD-21@poc FR 4: «Формат дат» of a date assembled from parts", () => {
  it("BUD-21@poc FR 4: a date from the day, month and year columns has no empty «Формат дат» select; a date column keeps it", () => {
    const parts = recognition({
      dates: null,
      dateSource: { variants: [], system: [2, 3, 4], chosen: [2, 3, 4], user: false, question: false },
    });
    const region = showRead(parts);
    expect(region.textContent).not.toContain("Формат дат");
    expect(region.querySelectorAll(".hist-format").length).toBe(2);
  });

  it("BUD-21@poc FR 4: a date from one column keeps «Формат дат» with the format read", () => {
    expect(showRead(recognition()).textContent).toContain("Формат дат");
  });
});

describe("BUD-21@poc FR 4: the evidence under a role says something true", () => {
  it("BUD-21@poc FR 4: a column «Не використовувати» has no «N з N значень схожі на Не використовувати»", () => {
    const region = showRead();
    expect(region.textContent).not.toContain("схожі на Не використовувати");
    expect(region.textContent).not.toContain("схожі на «Не використовувати»");
    expect(card(region, "Сума у валюті картки").querySelector(".hist-evidence")).toBeNull();
  });

  it("BUD-21@poc FR 4: a column empty in every row says «Порожня колонка», never «0 з 0 …»", () => {
    const region = showRead();
    expect(text(card(region, "Коментар").querySelector(".hist-evidence"))).toBe("Порожня колонка");
    expect(text(region)).not.toMatch(/(^|\D)0 з 0(\D|$)/);
    expect(card(region, "Колонка 24").querySelector(".hist-evidence")).toBeNull();
  });

  it("BUD-21@poc FR 4: a column in a role of the file keeps its evidence", () => {
    const region = showRead();
    expect(text(card(region, "Категорія").querySelector(".hist-evidence"))).toBe(
      "1000 з 1000 значень схожі на «Категорія»",
    );
  });
});

describe("BUD-21@poc FR 31: a value of the operation-type column the system placed by the sign", () => {
  const answers = {
    operationKinds: new Map(),
  } as unknown as Answers;

  it("BUD-21@poc FR 31: the kind chosen by the sign of the amounts is preselected and says it is the system's choice by the sign; the user may change it", () => {
    render(
      <I18nProvider>
        <SourceQuestionsSection
          rec={recognition({
            operationTypes: {
              column: 7,
              signed: true,
              values: [
                { value: "Списання коштів", count: 40, suggested: "expense", kind: "expense", bySign: true },
                { value: "Витрата", count: 300, suggested: "expense", kind: "expense", bySign: false },
              ],
              more: false,
            },
          })}
          answers={answers}
          change={() => undefined}
          locked={false}
          onReread={async () => true}
        />
      </I18nProvider>,
    );
    const bySign = screen.getByRole("combobox", { name: /Списання коштів/ }) as HTMLSelectElement;
    expect(bySign.value).toBe("expense");
    expect(bySign.hasAttribute("disabled")).toBe(false);
    const item = bySign.closest(".hist-kind") as HTMLElement;
    expect(item.textContent).toContain("Вибір системи: за знаком суми");
    const byWord = screen.getByRole("combobox", { name: /Витрата/ }).closest(".hist-kind") as HTMLElement;
    expect(byWord.textContent).not.toContain("за знаком суми");
  });
});

describe("BUD-21@poc FR 4: the technical details of the file", () => {
  it("BUD-21@poc FR 4: «Кодування», «Роздільник» and the header row are behind «Технічні подробиці файлу», closed at first", () => {
    const region = showRead();
    expect(within(region).queryByText(/Кодування: UTF-8/)).toBeNull();
    fireEvent.click(within(region).getByRole("button", { name: "Технічні подробиці файлу" }));
    expect(within(region).getByText(/Кодування: UTF-8/)).toBeTruthy();
  });

  it("BUD-21@poc FR 5: a word of the examples table is never broken to fit a column", () => {
    expect(stylesheet).toMatch(/\.hist-table \.hist-wrap \{[^}]*overflow-wrap: normal;/);
  });
});
