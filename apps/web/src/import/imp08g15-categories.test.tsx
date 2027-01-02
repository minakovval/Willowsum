import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { colors } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { CategoriesStep } from "./CategoriesStep.tsx";

/**
 * G15 part 2 (release main-flows): the step «Категорії» of the import wizard (IMP-08@main-flows FR 9–11, AC35, AC37–AC41;
 * boards «CategoriesScaleZh» and «CategoriesPicker» of Q-073) on the merged server of #1732: `GET …/files/{id}/categories`,
 * `POST …/decisions` (`file-category`: map, create, skip; `file-categories`: carry, none). The fake server below keeps the
 * decisions and answers lists the way the real one does. Synthetic data only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const G_FOOD = "00000000-0000-4000-8000-0000000000a1";
const G_MOVE = "00000000-0000-4000-8000-0000000000a2";
const C_FOOD = "00000000-0000-4000-8000-0000000000c1";
const C_CAFE = "00000000-0000-4000-8000-0000000000c2";
const C_TAXI = "00000000-0000-4000-8000-0000000000c3";
const C_TRANSFER = "00000000-0000-4000-8000-0000000000c4";

const batch = (files: { id: string; name: string }[]) => ({
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: files.length, rejected: 0 },
  fileList: files.map((f, i) => ({
    id: f.id,
    fileName: f.name,
    status: "accepted",
    format: "csv",
    position: i,
    rejectionCode: null,
    sizeBytes: 100,
    createdAt: "2026-11-02T10:00:00Z",
    rejectionDetail: null,
  })),
});

const cat = (id: string, name: string, kind = "expense", extra: Record<string, unknown> = {}) => ({
  id,
  name,
  kind,
  groupId: G_FOOD,
  color: colors["chart-cat-1"].light,
  icon: "tag",
  iconTone: "white",
  hidden: false,
  deletable: true,
  essential: null,
  renamed: false,
  systemKey: null,
  ...extra,
});
const tree = {
  groups: [
    {
      id: G_FOOD,
      name: "Їжа",
      kind: "expense",
      renamed: false,
      systemKey: null,
      tone: "blue",
      categories: [cat(C_FOOD, "Продукти"), cat(C_CAFE, "Кафе та ресторани")],
    },
    {
      id: G_MOVE,
      name: "Транспорт",
      kind: "expense",
      renamed: false,
      systemKey: null,
      tone: "blue",
      categories: [cat(C_TAXI, "Таксі")],
    },
    {
      id: "00000000-0000-4000-8000-0000000000a9",
      name: "Службові",
      kind: "service",
      renamed: false,
      systemKey: "service",
      tone: "grey",
      categories: [cat(C_TRANSFER, "Переказ між рахунками", "service", { systemKey: "transfer" })],
    },
  ],
};

interface Label {
  key: string;
  label: string;
  count: number;
  status: "same" | "similar" | "none";
  suggest: "cafe" | "transfer" | "create";
}
const LABELS: Label[] = [
  { key: "переказ", label: "Переказ", count: 214, status: "same", suggest: "transfer" },
  { key: "кафе і ресторани", label: "Кафе і ресторани", count: 420, status: "similar", suggest: "cafe" },
  { key: "подарунки", label: "Подарунки", count: 60, status: "none", suggest: "create" },
  { key: "кава", label: "Кава", count: 10, status: "none", suggest: "create" },
];
const target = (id: string) => {
  const names: Record<string, [string, string]> = {
    [C_FOOD]: ["Продукти", "Їжа"],
    [C_CAFE]: ["Кафе та ресторани", "Їжа"],
    [C_TAXI]: ["Таксі", "Транспорт"],
    [C_TRANSFER]: ["Переказ між рахунками", "Службові"],
  };
  const [name, groupName] = names[id]!;
  return { categoryId: id, name, groupName };
};

/** The review of a file as «Перевірка» reads it: `questions` rows wait for an answer (IMP-08@main-flows AC 6). */
const reviewOf = (questions: number) => ({
  counts: {
    rows: 100,
    states: { ok: 100 - questions, "needs-clarification": questions, "needs-review": 0, error: 0 },
    signUnconfirmed: 0,
  },
  // «Перевірка» asks about the rows to clarify only as a question the model lists; the sign group is one of them.
  signGroup: { rows: questions, action: null },
  analysis: {
    table: { headerRow: 1, dataRows: 100, evidence: [] },
    columns: [],
    dates: null,
    numbers: null,
    sign: null,
    currency: { mode: "file", code: "UAH", evidence: [] },
  },
  encoding: null,
  delimiter: null,
});

type Dec = Record<string, unknown>;
/** The server of the part 1 in a few lines: decisions by slot, the list composed from them. */
function server(opts: { labels?: Label[]; applicable?: boolean; withTaken?: string[] } = {}) {
  const labels = [...(opts.labels ?? LABELS)].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
  const decided = new Map<string, Dec>();
  let mode: "carry" | "none" = "carry";
  const posted: Dec[][] = [];
  const list = (id: string) => {
    const made = [...decided.values()].filter((d) => d.action === "create");
    const items = labels.map((l) => {
      const d = decided.get(l.key);
      const s = l.suggest;
      const name = d && d.action === "create" ? String(d.name) : l.label;
      const taken = new Set((opts.withTaken ?? []).map((n) => n.toLowerCase()));
      const dup =
        d?.action === "create"
          ? taken.has(name.toLowerCase())
            ? "existing"
            : made.filter((m) => String(m.name).toLowerCase() === name.toLowerCase()).length > 1
              ? "file"
              : null
          : null;
      return {
        key: l.key,
        label: l.label,
        count: l.count,
        status: l.status,
        transfer: d ? d.action === "map" && d.categoryId === C_TRANSFER : s === "transfer",
        suggestion:
          s === "create"
            ? { action: "create", name: l.label }
            : { action: "map", category: target(s === "cafe" ? C_CAFE : C_TRANSFER) },
        decision: !d
          ? null
          : d.action === "skip"
            ? { action: "skip" }
            : d.action === "map"
              ? { action: "map", category: target(String(d.categoryId)) }
              : {
                  action: "create",
                  name,
                  groupId: (d.groupId as string | undefined) ?? null,
                  newGroup: (d.newGroup as { name: string; type: string } | undefined) ?? null,
                },
        duplicate: dup,
      };
    });
    const withCategory = labels.reduce((n, l) => n + l.count, 0) + 2727 - 704;
    return {
      applicable: opts.applicable ?? true,
      version: 4,
      mode,
      summary: {
        transactions: 2840,
        withCategory: 2727,
        carried: mode === "none" ? 0 : 2727,
        withoutCategory: mode === "none" ? 2840 : 113,
        fileCategories: 21,
        spaceCategories: 30,
        existing: 19,
        newCategories: mode === "none" ? 0 : made.length,
        newGroups: 1,
        transfers: 214,
      },
      unchanged: [
        { key: "інше", label: "Інше", count: 300, category: target(C_FOOD) },
        { key: "зарплата", label: "Зарплата", count: 289, category: target(C_FOOD) },
      ],
      items: items.filter((i) => withCategory > 0 && i.key !== "" && !!id),
    };
  };
  return { decided, posted, list, setMode: (m: "carry" | "none") => (mode = m) };
}

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(
  srv: ReturnType<typeof server>,
  over: Handlers = {},
  files = [{ id: F1, name: "Моно 2025.csv" }],
) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch(files) }),
    ...Object.fromEntries(
      files.map((f) => [
        `GET /v1/import/batches/${BATCH}/files/${f.id}/categories`,
        () => ({ status: 200, body: srv.list(f.id) }),
      ]),
    ),
    "GET /v1/categories": () => ({ status: 200, body: tree }),
    ...Object.fromEntries(
      files.map((f) => [
        `GET /v1/import/batches/${BATCH}/files/${f.id}/review`,
        () => ({ status: 200, body: reviewOf(2) }),
      ]),
    ),
    ...Object.fromEntries(
      files.flatMap((f) => [
        [
          `GET /v1/import/batches/${BATCH}/files/${f.id}/duplicates`,
          () => ({ status: 200, body: { items: [], nextCursor: null } }),
        ],
        [
          `GET /v1/import/batches/${BATCH}/files/${f.id}/review/rows`,
          () => ({ status: 200, body: { items: [], nextCursor: null } }),
        ],
        [
          `GET /v1/import/batches/${BATCH}/files/${f.id}/rows`,
          () => ({ status: 200, body: { items: [], nextCursor: null } }),
        ],
      ]),
    ),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: files.length, failed: 0 },
        files: files.map((f, i) => ({
          fileId: f.id,
          position: i + 1,
          state: "parsed",
          refusal: null,
          recipe: null,
          accountId: "acc-1",
          engineVersion: "1",
          rowCount: 10,
          checks: { currency: "UAH", flags: [] },
          history: null,
          previousFileId: null,
        })),
      },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
      status: 200,
      body: {
        ready: true,
        refusals: [],
        codes: [],
        files: files.map((f) => ({ fileId: f.id, balance: null, history: null, system: {}, openFlags: [] })),
      },
    }),
    [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
      status: 200,
      body: { decisions: [], nextCursor: null },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const ds = (c.body as { decisions: Dec[] }).decisions;
      srv.posted.push(ds);
      for (const d of ds) {
        if (d.kind === "file-categories") srv.setMode(d.mode as "carry" | "none");
        else srv.decided.set(String(d.value).toLowerCase(), d);
      }
      return { status: 200, body: { version: 5 } };
    },
    ...over,
  });
}

const accountsStep: Handlers = {
  [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [] } }),
  "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
  [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
};

const show = (client: ReturnType<typeof fakeApi>["client"], locale: "uk" | "en" = "uk") => {
  window.location.hash = `#${importPath(BATCH, "categories")}`;
  return render(
    <I18nProvider initialLocale={locale}>
      <AuthApiProvider value={client}>
        <main>
          <CategoriesStep batchId={BATCH} />
        </main>
      </AuthApiProvider>
    </I18nProvider>,
  );
};
const rowOf = (name: string) =>
  within(screen.getByRole("table"))
    .getAllByRole("row")
    .find((r) => within(r).queryByText(name, { selector: "strong" })) as HTMLElement;
const choose = async (row: HTMLElement, optionName: RegExp | string) => {
  fireEvent.click(within(row).getByRole("button", { name: new RegExp(`Категорія ${BRAND_NAME} для`) }));
  fireEvent.click(await screen.findByRole("option", { name: optionName }));
};
const saved = (srv: ReturnType<typeof server>) => srv.posted.flat();

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows G15 part 2: the step «Категорії»", () => {
  it("IMP-08@main-flows FR 9: the heading takes the focus, the summary stands over the table and the rows go by the number of transactions", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    const heading = await screen.findByRole("heading", { name: "Ваші категорії" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByText(/Транзакції у файлі, що вже мають категорію: 2\s727 з 2\s840/)).toBeTruthy();
    expect(
      screen.getByText(
        new RegExp(`Категорій у файлі: 21 · у ${BRAND_NAME}: 30 · наявних: 19 · нових: 2 · нових груп: 1`),
      ),
    ).toBeTruthy();
    const names = within(screen.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]!.querySelector("strong")!.textContent);
    expect(names).toEqual(["Кафе і ресторани", "Переказ", "Подарунки", "Кава"]);
  });

  it("IMP-08@main-flows AC39: the names that equal a category of Willowsum are one line «без змін» and are not in the table", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(
      screen.getByText(
        new RegExp(`Без змін · 2 — така сама назва у ${BRAND_NAME}, рішення не потрібне: Інше, Зарплата`),
      ),
    ).toBeTruthy();
    expect(within(screen.getByRole("table")).queryByText("Інше")).toBeNull();
    expect(screen.getByText(/Транзакцій без категорії: 113/)).toBeTruthy();
  });

  it("IMP-08@main-flows AC37: the summary says how many transactions are carried and that those without a category stay out of «До розбору»", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(screen.getByText(/2\s727 з 2\s840/)).toBeTruthy();
    expect(
      screen.getByText(/Транзакцій без категорії: 113\. У чергу «До розбору» вони не потраплять\./),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/Перенесемо транзакцій: 2\s727/);
  });

  it("IMP-08@main-flows AC35: the fields show a badge of a sure match, a match to check (with the reason under the name) and a new category", async () => {
    const { client } = api(
      server({
        labels: [
          { key: "продукти", label: "Продукти їжа", count: 5, status: "same", suggest: "transfer" },
          ...LABELS.slice(1, 3),
        ],
      }),
    );
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const cafe = rowOf("Кафе і ресторани");
    expect(within(cafe).getByText("Перевірте")).toBeTruthy();
    expect(within(cafe).getByText(/Схоже на «Кафе та ресторани» \(Їжа\)\. Перевірте збіг\./)).toBeTruthy();
    expect(within(rowOf("Подарунки")).getByText("Нова")).toBeTruthy();
    expect(within(rowOf("Продукти їжа")).getByText("Переказ")).toBeTruthy();
  });

  it("IMP-08@main-flows AC40: a category that means a transfer shows «!», the transfers category and the note, and the status line counts 214 transfers", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const row = rowOf("Переказ");
    expect(within(row).getByTestId("imp-cat-transfer-mark").textContent).toMatch(
      /Перекази між рахунками не рахуються у витратах\./,
    );
    expect(within(row).getByTestId("imp-cat-transfer-mark").querySelector("svg")).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: new RegExp(`Категорія ${BRAND_NAME} для «Переказ»`) })
        .textContent,
    ).toContain("Переказ між рахунками");
    expect(screen.getByRole("status").textContent).toMatch(/переказів: 214/);
  });

  it("IMP-08@main-flows FR 10: a row without a decision gets what the system suggests, saved at once; nothing is made by a request other than decisions", async () => {
    const srv = server();
    const { client, calls } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const ds = saved(srv);
    expect(ds).toEqual(
      expect.arrayContaining([
        { kind: "file-category", fileId: F1, value: "Кафе і ресторани", action: "map", categoryId: C_CAFE },
        { kind: "file-category", fileId: F1, value: "Переказ", action: "map", categoryId: C_TRANSFER },
        {
          kind: "file-category",
          fileId: F1,
          value: "Подарунки",
          action: "create",
          name: "Подарунки",
          newGroup: { name: "З файлу", type: "expense" },
        },
      ]),
    );
    expect(calls.filter((c) => c.method !== "GET").every((c) => c.path.endsWith("/decisions"))).toBe(true);
  });

  it("IMP-08@main-flows FR 10: the picker offers the alike categories first, all by groups, then the transfer, «Без категорії» and the new category", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    fireEvent.click(
      within(rowOf("Кафе і ресторани")).getByRole("button", {
        name: new RegExp(`Категорія ${BRAND_NAME} для`),
      }),
    );
    const list = await screen.findByRole("listbox");
    const groups = within(list)
      .getAllByRole("group")
      .map((g) =>
        within(g)
          .getAllByRole("option")
          .map((o) => o.textContent),
      );
    expect(groups[0]).toEqual([expect.stringContaining("Кафе та ресторани")]);
    expect(groups.slice(1).flat().join("|")).toMatch(
      /Продукти.*Таксі.*Переказ між рахунками.*Без категорії.*Нова категорія «Кафе і ресторани»/,
    );
    expect(screen.getByRole("combobox", { name: "Знайти категорію" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 10: mapping to an existing category by the keyboard (search, arrows, Enter) is one «map» decision", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    fireEvent.click(
      within(rowOf("Подарунки")).getByRole("button", { name: new RegExp(`Категорія ${BRAND_NAME} для`) }),
    );
    const search = await screen.findByRole("combobox", { name: "Знайти категорію" });
    fireEvent.change(search, { target: { value: "таксі" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(saved(srv)).toContainEqual({
        kind: "file-category",
        fileId: F1,
        value: "Подарунки",
        action: "map",
        categoryId: C_TAXI,
      }),
    );
    expect((await screen.findAllByText("Таксі")).length).toBeGreaterThan(0);
  });

  it("IMP-08@main-flows FR 9: renaming a new category sends «create» with the new name and keeps its group", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const name = await within(rowOf("Подарунки")).findByRole("textbox", {
      name: /Назва нової категорії для «Подарунки»/,
    });
    fireEvent.change(name, { target: { value: "Дарунки" } });
    fireEvent.blur(name);
    await waitFor(() =>
      expect(saved(srv).at(-1)).toEqual({
        kind: "file-category",
        fileId: F1,
        value: "Подарунки",
        action: "create",
        name: "Дарунки",
        newGroup: { name: "З файлу", type: "expense" },
      }),
    );
  });

  it("CMP-02@ds FR 15: a new category's name over 60 characters is not sent", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const name = await within(rowOf("Подарунки")).findByRole("textbox", { name: /Назва нової категорії/ });
    fireEvent.change(name, { target: { value: "x".repeat(61) } });
    fireEvent.blur(name);
    fireEvent.change(name, { target: { value: "Дарунки" } });
    fireEvent.blur(name);
    await waitFor(() => expect(saved(srv).at(-1)).toMatchObject({ name: "Дарунки" }));
    expect(JSON.stringify(saved(srv))).not.toContain("x".repeat(61));
  });

  it("IMP-08@main-flows FR 9: a group of the space can be chosen for a new category, and a new group named and typed", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const row = rowOf("Кава");
    const group = await within(row).findByRole("combobox", { name: /Група нової категорії для «Кава»/ });
    fireEvent.change(group, { target: { value: G_FOOD } });
    await waitFor(() =>
      expect(saved(srv).at(-1)).toMatchObject({ value: "Кава", action: "create", groupId: G_FOOD }),
    );
    fireEvent.change(within(rowOf("Кава")).getByRole("combobox", { name: /Група нової категорії/ }), {
      target: { value: "__new" },
    });
    await waitFor(() =>
      expect(saved(srv).at(-1)).toMatchObject({ value: "Кава", newGroup: { name: "З файлу" } }),
    );
    const gname = await within(rowOf("Кава")).findByRole("textbox", { name: /Назва нової групи для «Кава»/ });
    fireEvent.change(gname, { target: { value: "Напої" } });
    fireEvent.blur(gname);
    await waitFor(() =>
      expect(saved(srv).at(-1)).toMatchObject({
        value: "Кава",
        newGroup: { name: "Напої", type: "expense" },
      }),
    );
  }, 20000);

  it("IMP-08@main-flows FR 9: a name that the space has, or another label of the file makes, is shown as an error and «Далі» is closed", async () => {
    const srv = server({ withTaken: ["Таксі"] });
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const name = await within(rowOf("Кава")).findByRole("textbox", {
      name: /Назва нової категорії для «Кава»/,
    });
    fireEvent.change(name, { target: { value: "Таксі" } });
    fireEvent.blur(name);
    expect(await screen.findByText(new RegExp(`Така категорія вже є у ${BRAND_NAME}`))).toBeTruthy();
    const next = screen.getByRole("button", { name: "Далі: перевірка" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Виправте назви, що повторюються, або оберіть категорію.")).toBeTruthy();
    fireEvent.change(await within(rowOf("Кава")).findByRole("textbox", { name: /Назва нової категорії/ }), {
      target: { value: "Подарунки" },
    });
    fireEvent.blur(within(rowOf("Кава")).getByRole("textbox", { name: /Назва нової категорії/ }));
    expect((await screen.findAllByText(/Інша категорія з цього файлу має таку саму назву/)).length).toBe(2);
  }, 20000);

  it("IMP-08@main-flows AC38: «Імпортувати без категорій» sends one `none` decision and shows the consequences instead of the table, with the way back", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    fireEvent.click(screen.getByRole("button", { name: "Імпортувати без категорій" }));
    expect(
      await screen.findByText(
        "Усі транзакції файлу (2 840) будуть без категорії. Нових категорій і груп не буде.",
      ),
    ).toBeTruthy();
    expect(saved(srv)).toContainEqual({ kind: "file-categories", fileId: F1, mode: "none" });
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Повернути перенесення" }));
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(saved(srv)).toContainEqual({ kind: "file-categories", fileId: F1, mode: "carry" });
  });

  it("IMP-08@main-flows FR 10: «Пропустити» (без категорії) is a `skip` decision", async () => {
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    await choose(rowOf("Кава"), "Без категорії");
    await waitFor(() =>
      expect(saved(srv)).toContainEqual({ kind: "file-category", fileId: F1, value: "Кава", action: "skip" }),
    );
  });

  it("IMP-08@main-flows FR 9: the pill of the categories set to «без категорії» does not read as the number of transactions without one", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(screen.getByRole("tab", { name: "Не переносимо, 0" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Без категорії/ })).toBeNull();
    expect(screen.getByText(/Транзакцій без категорії: 113/)).toBeTruthy();
  });

  it("IMP-08@main-flows FR 9: the pills over the table filter the rows by state and count them", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(screen.getByRole("tab", { name: "Усі, 4" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Нові, 2" }));
    const names = within(screen.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]!.querySelector("strong")!.textContent);
    expect(names).toEqual(["Подарунки", "Кава"]);
    expect(screen.getByRole("tab", { name: "Перевірити, 1" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 5: the row of steps has «Категорії» between «Рахунки» and «Перевірка», and «Далі» goes to the review", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const steps = within(screen.getByRole("list", { name: /Кроки/ }))
      .getAllByRole("listitem")
      .map((i) => i.textContent);
    expect(steps.join("|")).toMatch(/Файли.*Рахунки.*Категорії.*Перевірка.*Готово/);
    fireEvent.click(screen.getByRole("button", { name: "Далі: перевірка" }));
    expect(window.location.hash).toBe(`#${importPath(BATCH, "review")}`);
    window.location.hash = `#${importPath(BATCH, "categories")}`;
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(window.location.hash).toBe(`#${importPath(BATCH, "accounts")}`);
  });

  it("IMP-08@main-flows: a file that has no category column has nothing to choose — «Категорії» stays in the row as not needed and «Рахунки» goes to «Перевірка»", async () => {
    const { client, calls } = api(server({ applicable: false }), accountsStep);
    renderAt(`#${importPath(BATCH, "accounts")}`, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    await waitFor(() => expect(calls.some((c) => c.path.endsWith(`/files/${F1}/categories`))).toBe(true));
    expect(screen.getByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    // CMP-14@main-flows «Крок, якого може не бути»: the step stays in the row and says it is not needed.
    const steps = within(screen.getByRole("list", { name: /Кроки/ }));
    expect(await steps.findByText(/Категорії — не потрібен/)).toBeTruthy();
    expect(steps.getAllByRole("listitem")).toHaveLength(5);
  });

  it("IMP-08@main-flows AC41: for a file with a category column the row of the steps of «Рахунки» has «Категорії» and «Далі» goes there", async () => {
    const srv = server();
    const { client } = api(srv, accountsStep);
    renderAt(`#${importPath(BATCH, "accounts")}`, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const next = await screen.findByRole("button", { name: "Далі: категорії" });
    fireEvent.click(next);
    expect(window.location.hash).toBe(`#${importPath(BATCH, "categories")}`);
  });

  it("IMP-08@main-flows: two files with categories are two sections, each with its own name", async () => {
    const srv = server();
    const { client } = api(srv, {}, [
      { id: F1, name: "Моно 2025.csv" },
      { id: F2, name: "Приват 2024.csv" },
    ]);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("heading", { name: "Приват 2024.csv" })).toBeTruthy();
    expect(screen.getAllByRole("table")).toHaveLength(2);
  });

  it("IMP-08@main-flows: while the lists load the step shows a skeleton and is busy", async () => {
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const srv = server();
    const { client } = api(srv, { "GET /v1/categories": () => gate });
    const { container } = show(client);
    expect(container.querySelector("[aria-busy='true']")).toBeTruthy();
    release({ status: 200, body: tree });
    expect(await screen.findByRole("heading", { name: "Ваші категорії" })).toBeTruthy();
  });

  it("IMP-08@main-flows: a list that cannot be read is an error with «Спробувати ще раз» and the step loads on retry", async () => {
    let fail = true;
    const srv = server();
    const { client } = api(srv, {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/categories`]: () =>
        fail ? { status: 500, body: { code: "INTERNAL" } } : { status: 200, body: srv.list(F1) },
    });
    show(client);
    expect(await screen.findByText("Не вдалося завантажити категорії файлів.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /Спробувати ще раз|Повторити/ }));
    expect(await screen.findByRole("heading", { name: "Ваші категорії" })).toBeTruthy();
  });

  it("IMP-08@main-flows: a refused answer shows «Не вдалося зберегти відповідь» and the list stays as the server has it", async () => {
    const srv = server();
    let refuse = false;
    const { client } = api(srv, {
      [`POST /v1/import/batches/${BATCH}/decisions`]: () =>
        refuse ? { status: 422, body: { code: "CATEGORY_INVALID" } } : { status: 200, body: { version: 5 } },
    });
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    refuse = true;
    await choose(rowOf("Кава"), "Без категорії");
    expect(await screen.findByText("Не вдалося зберегти відповідь. Спробуйте ще раз.")).toBeTruthy();
  });

  it("IMP-08@main-flows: a batch with no file that has categories shows «Цей крок не потрібен» and goes on", async () => {
    const { client } = api(server({ applicable: false }));
    show(client);
    expect(await screen.findByText("У файлах немає ваших категорій")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
  });

  it("IMP-08@main-flows: a batch that is not there shows «Імпорт не знайдено»", async () => {
    const srv = server();
    const { client } = api(srv, {
      [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 404, body: { code: "NOT_FOUND" } }),
    });
    show(client);
    expect(await screen.findByText("Імпорт не знайдено")).toBeTruthy();
  });

  it("IMP-08@main-flows FR 19: the step reads in English", async () => {
    const { client } = api(server());
    show(client, "en");
    expect(await screen.findByRole("heading", { name: "Your categories" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import without categories" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "To check, 1" })).toBeTruthy();
    expect(screen.getByText(/Unchanged · 2/)).toBeTruthy();
  });
});

describe("IMP-08@main-flows AC 17 — the step «Категорії» from the keyboard", () => {
  it("IMP-08@main-flows AC 17: Tab goes from a row's field to the next row's field, Enter opens the picker, the search and the arrow keys choose, the focus is on a control all the way and nothing is out of the Tab order", async () => {
    const user = userEvent.setup();
    const srv = server();
    const { client } = api(srv);
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    const fields = within(screen.getByRole("table")).getAllByRole("button", {
      name: new RegExp(`Категорія ${BRAND_NAME} для`),
    });
    expect(fields.length).toBeGreaterThan(1);
    for (const el of document.querySelectorAll<HTMLElement>("main button, main a[href], main input")) {
      expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
    }
    // Tab moves on from the first field to the second one (other controls of the row may lie between them).
    fields[0]!.focus();
    for (let i = 0; i < 12 && document.activeElement !== fields[1]; i += 1) await user.tab();
    expect(document.activeElement).toBe(fields[1]);
    // The row of «Подарунки»: Enter opens the picker, the search takes the focus, ArrowDown + Enter map the row.
    const field = within(rowOf("Подарунки")).getByRole("button", {
      name: new RegExp(`Категорія ${BRAND_NAME} для`),
    });
    field.focus();
    await user.keyboard("{Enter}");
    const search = await screen.findByRole("combobox", { name: "Знайти категорію" });
    expect(document.activeElement).toBe(search);
    await user.keyboard("таксі{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(saved(srv)).toContainEqual({
        kind: "file-category",
        fileId: F1,
        value: "Подарунки",
        action: "map",
        categoryId: C_TAXI,
      }),
    );
  });
});

describe("IMP-08@main-flows AC6: the step «Категорії» without questioned rows ends in «Застосувати»", () => {
  it("IMP-08@main-flows AC6: every file has no row with a question — the primary button is «Застосувати», not «Далі: перевірка»", async () => {
    const { client } = api(server(), {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({ status: 200, body: reviewOf(0) }),
    });
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("button", { name: "Застосувати" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Далі: перевірка" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Застосувати" }));
    expect(window.location.hash).toBe(`#${importPath(BATCH, "result")}`);
  });

  it("IMP-08@main-flows FR 6, FR 13: with «Рахунки» not needed the new account is seen on «Перевірка» first — no «Застосувати» here", async () => {
    const account = {
      parts: [{ fileId: F1, key: null }],
      name: "synthetic",
      source: "statement",
      currency: "UAH",
      currencyBasis: "column",
      currencyBasisColumn: "Валюта",
      multiCurrency: false,
      period: null,
      rowCount: 100,
      decision: "create",
      accountId: null,
      into: null,
      awaitsConfirmation: false,
      proposed: null,
      suggestedBalance: null,
    };
    const { client } = api(server(), {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({ status: 200, body: reviewOf(0) }),
      [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [account] } }),
      "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    });
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    await waitFor(() => expect(document.body.textContent).toContain("не потрібен"));
    // The reading of «Перевірка» ends after the row is drawn: «Застосувати» must not come up then either.
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
  });

  it("IMP-08@main-flows AC6: a sign group to confirm is a question — «Далі: перевірка» stays", async () => {
    const { client } = api(server(), {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({
        status: 200,
        body: { ...reviewOf(0), signGroup: { rows: 12, action: null } },
      }),
    });
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
  });

  it("IMP-08@main-flows AC6: a possible duplicate with all rows ok is a question — «Далі: перевірка» stays", async () => {
    const { client } = api(server(), {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({ status: 200, body: reviewOf(0) }),
      [`GET /v1/import/batches/${BATCH}/files/${F1}/duplicates`]: () => ({
        status: 200,
        body: {
          items: [
            {
              row: 3,
              occurrence: 1,
              kind: "possible-duplicate",
              transactionIds: ["tx-1"],
              batchId: null,
              merge: false,
            },
          ],
          nextCursor: null,
        },
      }),
    });
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
  });

  it("IMP-08@main-flows AC6: a file with a question keeps «Далі: перевірка»; a review that cannot be read keeps it too", async () => {
    const { client } = api(server());
    show(client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
    cleanup();
    const failing = api(server(), {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({ status: 500, body: {} }),
    });
    show(failing.client);
    await screen.findByRole("heading", { name: "Ваші категорії" });
    expect(await screen.findByRole("button", { name: "Далі: перевірка" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
  });
});
