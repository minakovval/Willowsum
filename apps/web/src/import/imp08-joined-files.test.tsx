import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { CATALOGUES } from "@willowsum/i18n";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { tellReadAgain } from "./readAgain.ts";
import { POLLING } from "./useImportStep.ts";
import { REQUEST_LIMIT } from "./useReviewStep.ts";

/**
 * IMP-08@main-flows FR 21: the step «Рахунки» shows files of one account as one row, says why and
 * lets the person split or join. Synthetic bank, names and figures only; the fake server groups files as the real one
 * does: a file with its own decision is in no group, «into another file» makes one row.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const at = `#${importPath(BATCH, "accounts")}`;
const fid = (i: number) => `00000000-0000-4000-8000-0000000000${(0x10 + i).toString(16)}`;
const ACC = "00000000-0000-4000-8000-000000000a01";

interface Spec {
  readonly from: string;
  readonly to: string;
  readonly closing?: string;
}
const FILES: readonly Spec[] = [
  { from: "2017-01-02", to: "2019-12-30", closing: "100.00" },
  { from: "2020-01-02", to: "2022-12-30", closing: "200.00" },
  { from: "2023-01-02", to: "2026-03-30", closing: "300.00" },
];
type Status = "proven" | "offered";
interface Setup {
  readonly files?: readonly Spec[];
  /** «proven» — one row without asking; «offered» — separate rows with an offer. */
  readonly group?: Status;
  readonly reasons?: readonly string[];
  readonly gaps?: readonly { from: string; to: string }[];
  readonly currency?: string | null;
  readonly name?: string | null;
  readonly suggestedName?: string | null;
  readonly may?: boolean;
  readonly accounts?: readonly unknown[];
  readonly bank?: string | null;
  /** The uploaded files' names; `synthetic-export-N.csv` unless given. */
  readonly fileNames?: readonly string[];
}

type Decision = {
  kind: string;
  fileId: string;
  action?: string;
  intoFile?: string;
  name?: string;
  accountId?: string;
  balances?: { currency: string; amount: string }[];
  currency?: string;
  byDefault?: boolean;
};

function server(setup: Setup = {}) {
  const files = setup.files ?? FILES;
  const currency = setup.currency === undefined ? "UAH" : setup.currency;
  const bank = setup.bank === undefined ? "Мостобанк" : setup.bank;
  const own = new Map<string, Decision>();
  const ids = files.map((_, i) => fid(i));

  const base = (i: number) => {
    const f = files[i]!;
    const d = own.get(ids[i]!);
    return {
      parts: [{ fileId: ids[i]!, key: null }],
      name: d?.action === "create" ? (d.name ?? null) : (setup.name ?? null),
      source: "statement",
      currency,
      currencies: currency ? [currency] : [],
      period: { from: f.from, to: f.to },
      rowCount: null,
      decision: d?.action ?? null,
      accountId: d?.action === "existing" ? (d.accountId ?? null) : null,
      into: null,
      awaitsConfirmation: false,
      balances: d?.balances ?? [],
      suggestedBalance:
        f.closing && currency ? { amount: f.closing, currency, source: "statement", date: f.to } : null,
      mergedRows: 0,
      mergedFrom: [],
      reissuedOf: [],
      addCurrencies: [],
      balanceMissing: false,
      previousAccountId: null,
      joined: null as unknown,
      offer: null as unknown,
      suggestedName: setup.suggestedName === undefined ? null : setup.suggestedName,
    };
  };
  const combine = (list: number[], status: Status) => {
    const head = base(list[0]!);
    const all = list.map(base);
    const latest = all.reduce((a, b) => (b.period.to > a.period.to ? b : a));
    return {
      ...head,
      parts: all.flatMap((r) => r.parts),
      period: {
        from: all.reduce((a, b) => (b.period.from < a ? b.period.from : a), head.period.from),
        to: latest.period.to,
      },
      suggestedBalance: latest.suggestedBalance,
      joined: { status, reasons: setup.reasons ?? [], gaps: setup.gaps ?? [] },
    };
  };
  const rows = () => {
    const out: unknown[] = [];
    const into = new Map<string, number[]>();
    ids.forEach((id, i) => {
      const target = own.get(id)?.intoFile;
      if (target) into.set(target, [...(into.get(target) ?? [ids.indexOf(target)]), i]);
    });
    // As the real server: a default the screen saved (`byDefault`) is no decision on the file.
    const free = ids.map((_, i) => i).filter((i) => !own.has(ids[i]!) || own.get(ids[i]!)!.byDefault);
    const group = setup.group && free.length > 1 ? free : [];
    const byAccount = new Map<string, number[]>();
    ids.forEach((id, i) => {
      const d = own.get(id);
      if (d?.action === "existing") byAccount.set(d.accountId!, [...(byAccount.get(d.accountId!) ?? []), i]);
    });
    ids.forEach((id, i) => {
      const d = own.get(id);
      if (d?.intoFile) return;
      const together = into.get(id);
      if (together) return out.push(combine(together, setup.group === "offered" ? "offered" : "proven"));
      if (d?.action === "existing") {
        const list = byAccount.get(d.accountId!)!;
        if (list[0] !== i) return;
        return out.push({ ...combine(list, "proven"), joined: null });
      }
      if (group.includes(i) && setup.group === "proven") {
        if (group[0] !== i) return;
        return out.push(combine(group, "proven"));
      }
      out.push({
        ...base(i),
        offer: group.includes(i)
          ? { fileIds: group.map((g) => ids[g]!), reasons: setup.reasons ?? [] }
          : null,
      });
    });
    return out;
  };

  const routes: Record<string, (c: Call) => Reply | Promise<Reply>> = {
    [`GET /v1/import/batches/${BATCH}`]: () => ({
      status: 200,
      body: {
        id: BATCH,
        name: null,
        state: "needs-review",
        version: 3,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        rollbackUntil: null,
        files: { accepted: files.length, rejected: 0 },
        fileList: ids.map((id, i) => ({
          id,
          fileName: setup.fileNames?.[i] ?? `synthetic-export-${i + 1}.csv`,
        })),
      },
    }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows() } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        progress: { pending: 0 },
        files: ids.map((id, i) => ({
          fileId: id,
          detected: bank ? { bank, currency: currency ?? undefined } : {},
          checks: { currency, bounds: { start: files[i]!.from, end: files[i]!.to } },
        })),
      },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      for (const d of (c.body as { decisions: Decision[] }).decisions)
        if (d.kind === "file-account") own.set(d.fileId, d);
      return { status: 200, body: { version: 4 } };
    },
    "GET /v1/accounts": (): Reply => ({
      status: 200,
      body: { items: setup.accounts ?? [], nextCursor: null },
    }),
    "GET /v1/me/permissions": () => ({
      status: 200,
      body: { permissions: setup.may === false ? [] : ["accounts.create"] },
    }),
  };
  return { ...fakeApi(routes), routes, ids, own };
}

const posted = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .map((c) => (c.body as { decisions: Decision[] }).decisions);
const table = () => within(screen.getByRole("table"));
const rowCount = () => table().getAllByRole("row").length - 1;
const open = async (s: ReturnType<typeof server>) => {
  const view = renderAt(at, s.client);
  await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
  return view;
};
const nextButton = () => screen.getByRole("button", { name: "Далі: перевірка" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(() => {
  cleanup();
  POLLING.ms = 1000;
});

/** ENG-08@engine: the server reads a file again for two reads of the parse; until then the listed routes are 409. */
function rereading(s: ReturnType<typeof server>) {
  const state = { left: 0 };
  const parseAt = `GET /v1/import/batches/${BATCH}/parse`;
  const parse = s.routes[parseAt]!;
  s.routes[parseAt] = async (c) => {
    const reply = (await parse(c)) as Exclude<Reply, "network">;
    if (state.left === 0) return reply;
    state.left -= 1;
    return { ...reply, body: { ...(reply.body as object), progress: { pending: 1 } } };
  };
  const refusing = (at: string) => {
    const route = s.routes[at]!;
    s.routes[at] = (c) => (state.left > 0 ? problem(409, "BATCH_STATE_CONFLICT") : route(c));
  };
  return { state, refusing };
}

describe("IMP-08@main-flows FR 21: files of one account on «Рахунки»", () => {
  it("IMP-08@main-flows AC51: a proven group is one row with its files, years and reason, never a file name, and one account", async () => {
    const s = server({ group: "proven" });
    await open(s);
    expect(rowCount()).toBe(1);
    expect(table().getByText(/Один рахунок · 3 файли · 2017–2026/)).toBeTruthy();
    expect(
      table().getByText(
        "Залишок наприкінці кожного файлу дорівнює залишку на початку наступного, тож це один рахунок за різні періоди.",
      ),
    ).toBeTruthy();
    expect(table().getByText("Рахунок з 3 файлів")).toBeTruthy();
    // The bank under the name; where the balance comes from, under its field.
    expect(table().getByText("Мостобанк")).toBeTruthy();
    expect(table().getByText(/^Залишок із виписки, на/).className).toBe("ws-field-hint");
    expect(screen.queryByText(/synthetic-export/)).toBeNull();
    expect(screen.getByText(/Рахунків у файлах: 1\./)).toBeTruthy();
    expect(screen.getByText("Буде створено рахунків: 1")).toBeTruthy();
    await waitFor(() =>
      expect(posted(s.calls)[0]).toEqual([
        {
          kind: "file-account",
          fileId: s.ids[0],
          account: "own",
          action: "create",
          name: "Рахунок з 3 файлів",
          currency: "UAH",
          balances: [{ currency: "UAH", amount: "300.00" }],
        },
        ...[s.ids[1], s.ids[2]].map((fileId) => ({
          kind: "file-account",
          fileId,
          account: "own",
          action: "merge",
          intoFile: s.ids[0],
        })),
      ]),
    );
  });

  it("IMP-08@main-flows FR 21: the row takes the file's name, then the suggested one, and lists its files with periods", async () => {
    const named = server({ group: "proven", suggestedName: "Мостобанк ··0000 UAH" });
    await open(named);
    expect(table().getByText("Мостобанк ··0000 UAH")).toBeTruthy();
    // The bank is in the name already, so no line repeats it.
    expect(table().queryByText("Мостобанк")).toBeNull();
    expect(table().getByText(/^Залишок із виписки, на/).className).toBe("ws-field-hint");
    fireEvent.click(table().getByRole("button", { name: "Показати файли" }));
    expect(
      table().getByText(/synthetic-export-1\.csv · 2\sсіч\.\s2017\sр\. – 30\sгруд\.\s2019\sр\./),
    ).toBeTruthy();
    expect(table().getAllByRole("listitem")).toHaveLength(3);
  });

  it("IMP-08@main-flows AC56: days no file covers are named; more than two keep the rest behind «ще N»", async () => {
    const gaps = [1, 2, 3, 4].map((m) => ({ from: `2021-0${m}-01`, to: `2021-0${m}-05` }));
    await open(server({ group: "proven", gaps }));
    const MONTH = ["січ.", "лют.", "бер.", "квіт."];
    const line = (m: number) =>
      `Немає операцій за 1 ${MONTH[m - 1]} 2021 р. – 5 ${MONTH[m - 1]} 2021 р.: жоден файл не покриває ці дні.`;
    expect(table().getByText(line(1))).toBeTruthy();
    expect(table().getByText(line(2))).toBeTruthy();
    expect(table().queryByText(line(3))).toBeNull();
    fireEvent.click(table().getByRole("button", { name: "ще 2" }));
    expect(table().getByText(line(4))).toBeTruthy();
  });

  it("IMP-08@main-flows AC56: a gap of one day is one date, not «X – X»", async () => {
    await open(server({ group: "proven", gaps: [{ from: "2021-03-05", to: "2021-03-05" }] }));
    const line = (await screen.findByText(/жоден файл не покриває ці дні/)).textContent ?? "";
    expect(line).toMatch(/2021/);
    expect(line).not.toContain("–");
  });

  it("IMP-08@main-flows AC55: «Розділити» gives every file its own «Створити рахунок», «Об’єднати назад» joins them again", async () => {
    const s = server({ group: "proven" });
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    fireEvent.click(table().getByRole("button", { name: /^Розділити Рахунок з\s3/ }));
    await waitFor(() => expect(rowCount()).toBe(3));
    expect(screen.getByText("Буде створено рахунків: 3")).toBeTruthy();
    const own = s.ids.map((id) => s.own.get(id)!);
    expect(own.map((d) => d.action)).toEqual(["create", "create", "create"]);
    expect(own.map((d) => d.intoFile)).toEqual([undefined, undefined, undefined]);
    // Each file's own closing balance is offered for its account.
    await waitFor(() =>
      expect(s.ids.map((id) => s.own.get(id)!.balances?.[0]?.amount)).toEqual(["100.00", "200.00", "300.00"]),
    );
    expect(screen.getByText("Розділено на окремі рядки: 3 файли.")).toBeTruthy();
    const back = screen.getByRole("button", { name: "Об’єднати назад" });
    await waitFor(() => expect(document.activeElement).toBe(back));
    fireEvent.click(back);
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(s.own.get(s.ids[0]!)!.balances).toEqual([{ currency: "UAH", amount: "300.00" }]);
    expect(s.own.get(s.ids[2]!)!.intoFile).toBe(s.ids[0]);
    await waitFor(() =>
      expect(document.activeElement).toBe(table().getByRole("button", { name: /^Розділити/ })),
    );
  });

  it("ENG-05@engine AC15: «Розділити» names no account with a full number from its file's name", async () => {
    const number = ["2600", "1234", "5678", "90"].join("");
    const fileNames = ["a", "b", "c"].map((i) => `vypyska-${i} ${number}.csv`);
    const s = server({ group: "proven", bank: null, fileNames });
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    fireEvent.click(table().getByRole("button", { name: /^Розділити/ }));
    await waitFor(() => expect(rowCount()).toBe(3));
    expect(s.ids.map((id) => s.own.get(id)!.name)).toEqual(["a", "b", "c"].map((i) => `vypyska-${i} …7890`));
    expect(screen.queryByText(new RegExp(number))).toBeNull();
  });

  it("IMP-08@main-flows FR 21: a refused «Розділити» keeps the one row and says the save failed", async () => {
    const s = server({ group: "proven" });
    let refuse = false;
    const post = s.routes[`POST /v1/import/batches/${BATCH}/decisions`]!;
    s.routes[`POST /v1/import/batches/${BATCH}/decisions`] = (c) =>
      refuse ? { status: 500, body: {} } : post(c);
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    refuse = true;
    fireEvent.click(table().getByRole("button", { name: /^Розділити/ }));
    expect(await screen.findByText(/не вдалося зберегти рішення/)).toBeTruthy();
    expect(rowCount()).toBe(1);
  });

  for (const [name, group, press, after] of [
    ["«Розділити»", "proven", /^Розділити/, 3],
    ["«Об’єднати»", "offered", /^Об’єднати$/, 1],
  ] as const) {
    it(`ENG-08@engine FR 16: ${name} pressed while a file is read again is sent once the server has read it`, async () => {
      POLLING.ms = 5;
      const s = server({ group });
      const busy = rereading(s);
      busy.refusing(`POST /v1/import/batches/${BATCH}/decisions`);
      await open(s);
      const button = await screen.findByRole("button", { name: press });
      await waitFor(() => expect(posted(s.calls).length).toBe(group === "proven" ? 1 : 0));
      busy.state.left = 2;
      fireEvent.click(button);
      await waitFor(() => expect(rowCount()).toBe(after));
      expect(screen.queryByText(/зайнят|не вдалося зберегти/i)).toBeNull();
    });

    it(`ENG-08@engine FR 16: ${name} whose save starts a re-reading lists the rows when the server has read`, async () => {
      POLLING.ms = 5;
      const s = server({ group });
      const busy = rereading(s);
      busy.refusing(`GET /v1/import/batches/${BATCH}/accounts`);
      const at = `POST /v1/import/batches/${BATCH}/decisions`;
      const post = s.routes[at]!;
      let starts = false;
      s.routes[at] = (c) => {
        if (starts) busy.state.left = 2;
        starts = false;
        return post(c);
      };
      await open(s);
      const button = await screen.findByRole("button", { name: press });
      await waitFor(() => expect(posted(s.calls).length).toBe(group === "proven" ? 1 : 0));
      starts = true;
      fireEvent.click(button);
      await waitFor(() => expect(rowCount()).toBe(after));
    });
  }

  /** Files with no closing balance, joined by the person; then «Розділити» is pressed while the server reads again. */
  async function splitWhileRead() {
    POLLING.ms = 40;
    const s = server({ group: "offered", files: FILES.map(({ from, to }) => ({ from, to })) });
    const busy = rereading(s);
    busy.refusing(`POST /v1/import/batches/${BATCH}/decisions`);
    await open(s);
    fireEvent.click(await screen.findByRole("button", { name: /^Об’єднати$/ }));
    const split = await screen.findByRole("button", { name: /^Розділити/ });
    await waitFor(() => expect(split.getAttribute("aria-disabled")).not.toBe("true"));
    const sent = posted(s.calls).length;
    busy.state.left = 3;
    fireEvent.click(split);
    await waitFor(() => expect(posted(s.calls).length).toBe(sent + 1));
    return s;
  }
  const merged = (s: ReturnType<typeof server>) => s.ids.filter((id) => s.own.get(id)?.intoFile).length;

  it("ENG-08@engine FR 16: «Далі» pressed while «Розділити» waits for the server does not leave without it", async () => {
    const s = await splitWhileRead();
    const here = window.location.hash;
    fireEvent.click(nextButton());
    expect(window.location.hash).toBe(here);
    await waitFor(() => expect(rowCount()).toBe(3));
    expect(merged(s)).toBe(0);
  });

  it("ENG-08@engine FR 16: the row cannot be changed while its «Розділити» waits, so the server ends with what is shown", async () => {
    const s = await splitWhileRead();
    const pick = table().getAllByRole("combobox", { name: /^Що зробити з рахунком/ })[0]!;
    if (!pick.closest("[inert]")) fireEvent.change(pick, { target: { value: "skip" } });
    await waitFor(() => expect(rowCount()).toBe(3));
    await new Promise((r) => setTimeout(r, 300));
    expect(merged(s)).toBe(0);
  });

  it.each([
    ["«Розділити»", "proven", /^Розділити/],
    ["«Об’єднати»", "offered", /^Об’єднати$/],
  ] as const)(
    "ENG-08@engine FR 16: a failed %s gives the focus back to the pressed button",
    async (_name, group, press) => {
      POLLING.ms = 5;
      const s = server({ group });
      const at = `POST /v1/import/batches/${BATCH}/decisions`;
      const post = s.routes[at]!;
      let refuse = false;
      s.routes[at] = (c) => (refuse ? { status: 500, body: {} } : post(c));
      await open(s);
      const button = await screen.findByRole("button", { name: press });
      await waitFor(() => expect(posted(s.calls).length).toBe(group === "proven" ? 1 : 0));
      refuse = true;
      button.focus();
      fireEvent.click(button);
      // What `inert` does to the focus in a browser; jsdom leaves it on the button.
      button.blur();
      await screen.findByText(/не вдалося зберегти рішення/);
      await waitFor(() => expect(document.activeElement).toBe(button));
    },
  );

  it.each([
    ["the default", "proven"],
    ["the person", "offered"],
  ] as const)(
    "ENG-08@engine FR 16: «Розділити» of a row joined by %s, pressed while the step reads itself again, is kept",
    async (_by, group) => {
      POLLING.ms = 30;
      const s = server({ group });
      const busy = rereading(s);
      busy.refusing(`POST /v1/import/batches/${BATCH}/decisions`);
      busy.refusing(`GET /v1/import/batches/${BATCH}/accounts`);
      await open(s);
      if (group === "offered") fireEvent.click(await screen.findByRole("button", { name: /^Об’єднати$/ }));
      const split = await screen.findByRole("button", { name: /^Розділити/ });
      await waitFor(() => expect(posted(s.calls).length).toBeGreaterThan(0));
      await waitFor(() => expect(split.getAttribute("aria-busy")).not.toBe("true"));
      // The parse asked with the rows, after the wait, answers late: the split is saved between the two.
      const parseAt = `GET /v1/import/batches/${BATCH}/parse`;
      const parse = s.routes[parseAt]!;
      let done = 0;
      s.routes[parseAt] = async (c) => {
        const reply = await parse(c);
        if (busy.state.left === 0 && ++done > 1) await new Promise((r) => setTimeout(r, 150));
        return reply;
      };
      busy.state.left = 6;
      // As an answer to a question of the new engine does: the step is read again in place.
      tellReadAgain(BATCH);
      await waitFor(() => expect(busy.state.left).toBeLessThan(6));
      fireEvent.click(split);
      await new Promise((r) => setTimeout(r, 1000));
      expect({ shown: rowCount(), saved: s.ids.map((id) => s.own.get(id)?.action) }).toEqual({
        shown: 3,
        saved: ["create", "create", "create"],
      });
    },
  );

  it("IMP-08@main-flows FR 8: «Розділити» pressed while «Далі» waits for a save is not left behind", async () => {
    POLLING.ms = 30;
    const s = server({ group: "proven" });
    const at_ = `POST /v1/import/batches/${BATCH}/decisions`;
    const post = s.routes[at_]!;
    const busy = rereading(s);
    let first = true;
    s.routes[at_] = async (c) => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 150));
        busy.state.left = 3; // the saved default starts a reading
        return post(c);
      }
      return busy.state.left > 0 ? problem(409, "BATCH_STATE_CONFLICT") : post(c);
    };
    await open(s);
    const split = await screen.findByRole("button", { name: /^Розділити/ });
    fireEvent.click(nextButton());
    fireEvent.click(split);
    await waitFor(() => expect(s.own.get(s.ids[1]!)?.action).toBe("create"));
    expect(window.location.hash).toBe(at);
  });

  it.each([
    ["AC53", "balance-mismatch", /залишок наприкінці одного файлу не дорівнює залишку на початку наступного/],
    ["AC54", "overlap", /періоди файлів перекриваються/],
  ])(
    "IMP-08@main-flows %s: rows stay separate and one line offers to join them, naming the reason (%s)",
    async (_ac, reason, text) => {
      const s = server({ group: "offered", reasons: [reason] });
      await open(s);
      expect(rowCount()).toBe(3);
      expect(table().getAllByText(/Схоже, це один рахунок: ще 2 файли, як цей/)).toHaveLength(1);
      expect(table().getByText(text)).toBeTruthy();
      expect(table().getAllByRole("button", { name: "Об’єднати" })).toHaveLength(1);
      // Never joined silently, and the offer is not spent by a default saved behind the person's back.
      expect(posted(s.calls)).toHaveLength(0);
    },
  );

  it("IMP-08@main-flows FR 21: «Об’єднати» makes one row the person joined, not claiming the balances agree", async () => {
    const s = server({ group: "offered", reasons: ["balance-mismatch"] });
    await open(s);
    fireEvent.click(table().getByRole("button", { name: "Об’єднати" }));
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(table().getByText(/Об’єднано вами\. Без підтвердження/)).toBeTruthy();
    expect(table().queryByText(/тож це один рахунок/)).toBeNull();
    expect(screen.getByText("Буде створено рахунків: 1")).toBeTruthy();
    expect(s.own.get(s.ids[0]!)!.action).toBe("create");
    expect(s.own.get(s.ids[0]!)!.name).toBe("Рахунок з 3 файлів");
    expect(s.own.get(s.ids[1]!)!.intoFile).toBe(s.ids[0]);
    // The latest file's closing balance is offered for the account.
    await waitFor(() =>
      expect(s.own.get(s.ids[0]!)!.balances).toEqual([{ currency: "UAH", amount: "300.00" }]),
    );
  });

  it("IMP-08@main-flows FR 21: an offer left alone saves every file's own decision on «Далі»", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    await open(s);
    expect(posted(s.calls)).toHaveLength(0);
    fireEvent.click(nextButton());
    await waitFor(() => expect(s.own.size).toBe(3));
    expect([...s.own.values()].every((d) => d.action === "create" && !d.intoFile)).toBe(true);
    expect([...s.own.values()].map((d) => d.byDefault)).toEqual([true, true, true]);
    await waitFor(() => expect(window.location.hash).not.toBe(at));
  });

  it("IMP-08@main-flows FR 21: an unanswered offer comes back with the saved choice, and «Далі» again changes nothing", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    const view = await open(s);
    fireEvent.click(nextButton());
    await waitFor(() => expect(window.location.hash).not.toBe(at));
    view.unmount();
    await open(s);
    expect(rowCount()).toBe(3);
    expect(screen.getByRole("button", { name: "Об’єднати" })).toBeTruthy();
    for (const choice of table().getAllByRole("combobox", { name: /^Що зробити з рахунком/ }))
      expect((choice as HTMLSelectElement).value).toBe("create");
    const sent = posted(s.calls).length;
    fireEvent.click(nextButton());
    await waitFor(() => expect(window.location.hash).not.toBe(at));
    expect(posted(s.calls)).toHaveLength(sent);
    expect([...s.own.values()].map((d) => d.byDefault)).toEqual([true, true, true]);
  });

  it("IMP-08@main-flows FR 21: a balance typed on a row is the person's answer — only the untouched rows are saved as defaults", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    await open(s);
    const field = table().getAllByRole("textbox", { name: "Залишок на сьогодні" })[0]!;
    fireEvent.change(field, { target: { value: "5,00" } });
    fireEvent.blur(field);
    await waitFor(() => expect(s.own.size).toBe(1));
    fireEvent.click(nextButton());
    await waitFor(() => expect(s.own.size).toBe(3));
    expect(s.ids.map((id) => s.own.get(id)!.byDefault)).toEqual([undefined, true, true]);
  });

  it("IMP-08@main-flows FR 21: a save of the defaults that failed is sent again still as defaults", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    const path = `POST /v1/import/batches/${BATCH}/decisions`;
    const accept = s.routes[path]!;
    let failures = 1;
    s.routes[path] = (c) => (failures-- > 0 ? { status: 500, body: {} } : accept(c));
    await open(s);
    fireEvent.click(nextButton());
    await screen.findByRole("alert");
    expect(s.own.size).toBe(0);
    fireEvent.click(nextButton());
    await waitFor(() => expect(s.own.size).toBe(3));
    expect([...s.own.values()].map((d) => d.byDefault)).toEqual([true, true, true]);
  });

  it("IMP-08@main-flows FR 21: passing through a balance field without a change is no answer", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    await open(s);
    const field = table().getAllByRole("textbox", { name: "Залишок на сьогодні" })[0]!;
    fireEvent.focus(field);
    fireEvent.blur(field);
    fireEvent.click(nextButton());
    await waitFor(() => expect(s.own.size).toBe(3));
    expect([...s.own.values()].map((d) => d.byDefault)).toEqual([true, true, true]);
  });

  it("IMP-08@main-flows FR 21: a typed balance whose save failed is sent again when the field is left again", async () => {
    const s = server({ group: "offered", reasons: ["zero-balance"] });
    const path = `POST /v1/import/batches/${BATCH}/decisions`;
    const accept = s.routes[path]!;
    let failures = 1;
    s.routes[path] = (c) => (failures-- > 0 ? { status: 500, body: {} } : accept(c));
    await open(s);
    const field = table().getAllByRole("textbox", { name: "Залишок на сьогодні" })[0]!;
    fireEvent.change(field, { target: { value: "5,00" } });
    fireEvent.blur(field);
    await screen.findByRole("alert");
    fireEvent.focus(field);
    fireEvent.blur(field);
    await waitFor(() => expect(s.own.size).toBe(1));
    expect(s.own.get(s.ids[0]!)!.balances).toEqual([{ currency: "UAH", amount: "5.00" }]);
  });

  it("IMP-08@main-flows FR 21: «Розділити» sends no currency for files whose currency nobody knows", async () => {
    const s = server({ group: "proven", currency: null });
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    fireEvent.click(table().getByRole("button", { name: /^Розділити/ }));
    await waitFor(() => expect(rowCount()).toBe(3));
    const split = posted(s.calls)[1]!;
    expect(split.map((d) => d.action)).toEqual(["create", "create", "create"]);
    for (const d of split) {
      expect(d).not.toHaveProperty("currency");
      expect(d).not.toHaveProperty("byDefault");
    }
  });

  it("IMP-08@main-flows FR 21: after a reload «Це мій наявний» → «Створити рахунок» still makes one account", async () => {
    const account = {
      id: ACC,
      kind: "current",
      group: "cash",
      name: "Наявний",
      number: null,
      status: "active",
      currencies: [{ currency: "UAH" }],
    };
    const s = server({ group: "proven", accounts: [account] });
    for (const id of s.ids)
      s.own.set(id, { kind: "file-account", fileId: id, action: "existing", accountId: ACC });
    await open(s);
    expect(rowCount()).toBe(1);
    fireEvent.change(table().getByRole("combobox", { name: /^Що зробити з рахунком/ }), {
      target: { value: "create" },
    });
    await waitFor(() => expect(s.own.get(s.ids[0]!)!.action).toBe("create"));
    expect(s.ids.slice(1).map((id) => s.own.get(id)!.intoFile)).toEqual([s.ids[0], s.ids[0]]);
    expect(screen.queryByText(/synthetic-export/)).toBeNull();
  });

  it("IMP-08@main-flows FR 7, FR 21: the currency chosen for a joined row is saved for every file of it", async () => {
    const s = server({ group: "proven", currency: null });
    const seen: unknown[] = [];
    s.routes[`POST /v1/import/batches/${BATCH}/decisions`] = (c) => {
      seen.push(...(c.body as { decisions: unknown[] }).decisions);
      return { status: 200, body: { version: 4 } };
    };
    s.routes[`POST /v1/import/batches/${BATCH}/account-currency/preview`] = () => ({
      status: 200,
      body: {
        previous: { currency: null, multiCurrency: false, currencyBasis: "unknown" },
        next: { currency: "UAH", multiCurrency: false, currencyBasis: "chosen" },
        rowsChanged: 1,
        rowsToAsk: 0,
        examples: [],
        balanceCheck: "unknown",
      },
    });
    const rowsOf = s.routes[`GET /v1/import/batches/${BATCH}/accounts`]!;
    s.routes[`GET /v1/import/batches/${BATCH}/accounts`] = async (c) => {
      const reply = (await rowsOf(c)) as { status: number; body: unknown };
      const body = reply.body as { accounts: Record<string, unknown>[] };
      return {
        ...reply,
        body: {
          accounts: body.accounts.map((r) => ({ ...r, currencyBasis: "unknown", multiCurrency: false })),
        },
      };
    };
    await open(s);
    fireEvent.click(table().getByRole("button", { name: /^Вказати валюту рахунку/ }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("radio", { name: /В одній валюті/ }));
    fireEvent.click(dialog.getByRole("button", { name: /^Валюта рахунку/ }));
    fireEvent.change(document.querySelector('dialog input[role="combobox"]')!, { target: { value: "UAH" } });
    fireEvent.click(screen.getByRole("option", { name: /\bUAH\b/ }));
    await dialog.findByText(/Зміниться транзакцій/);
    fireEvent.click(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }));
    await waitFor(() =>
      expect(seen.filter((d) => (d as Decision).kind === "account-currency")).toEqual(
        s.ids.map((fileId) => expect.objectContaining({ fileId, currency: "UAH" })),
      ),
    );
  });

  it("IMP-08@main-flows FR 8, FR 21: a member who cannot create accounts gets no «Розділити» and no «Об’єднати»", async () => {
    await open(server({ group: "offered", reasons: ["overlap"], may: false }));
    expect(table().queryByRole("button", { name: "Об’єднати" })).toBeNull();
    cleanup();
    resetAuthState();
    resetNavigationSession();
    await open(server({ group: "proven", may: false }));
    expect(table().queryByRole("button", { name: /^Розділити/ })).toBeNull();
  });

  it("IMP-08@main-flows FR 21: every reason code has its uk and en words", () => {
    const codes = [
      "bank-unknown",
      "bank-mismatch",
      "currency-unknown",
      "currency-mismatch",
      "number-mismatch",
      "period-unknown",
      "overlap",
      "balance-unknown",
      "balance-mismatch",
      "zero-balance",
    ];
    for (const locale of ["uk", "en"] as const)
      for (const code of codes)
        expect(
          CATALOGUES[locale][`importAccounts.reason.${code}` as never],
          `${locale} ${code}`,
        ).toBeTruthy();
  });
});

describe("ENG-08@engine FR 16: «Розділити» and the reading of the step in place", () => {
  const POST = `POST /v1/import/batches/${BATCH}/decisions`;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const actions = (s: ReturnType<typeof server>) => s.ids.map((id) => s.own.get(id)?.action);
  /** The step with one joined row whose default is saved and nothing on its way. */
  const settledStep = async () => {
    const s = server({ group: "proven" });
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    await pause(50);
    return s;
  };
  const slow = (s: ReturnType<typeof server>, route: string, ms: number) => {
    const reply = s.routes[route]!;
    s.routes[route] = async (c) => {
      await pause(ms);
      return reply(c);
    };
  };
  const press = () => fireEvent.click(screen.getByRole("button", { name: /^Розділити/ }));

  it("ENG-08@engine FR 16: a reading started while the split is saved draws and saves nothing over it", async () => {
    const s = await settledStep();
    slow(s, POST, 200);
    press();
    tellReadAgain(BATCH);
    await pause(1200);
    expect({ shown: rowCount(), saved: actions(s) }).toEqual({
      shown: 3,
      saved: ["create", "create", "create"],
    });
  });

  it("ENG-08@engine FR 16: the panel «Прочитайте файл ще раз» shown while the split waits: it is not sent", async () => {
    const s = await settledStep();
    slow(s, `GET /v1/import/batches/${BATCH}`, 200);
    tellReadAgain(BATCH);
    await pause(20);
    press();
    tellReadAgain(BATCH);
    await pause(800);
    expect(posted(s.calls)).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 8: «Далі» pressed while the split is saved does not leave the step", async () => {
    const s = await settledStep();
    slow(s, POST, 200);
    press();
    fireEvent.click(nextButton());
    await pause(50);
    expect(window.location.hash).toBe(at);
    await waitFor(() => expect(rowCount()).toBe(3));
  });

  it("ENG-08@engine FR 16: a reading of the step that never answers does not hold «Розділити» for ever", async () => {
    const limit = REQUEST_LIMIT.ms;
    try {
      const s = await settledStep();
      REQUEST_LIMIT.ms = 200;
      s.routes[`GET /v1/import/batches/${BATCH}`] = () => new Promise<Reply>(() => {});
      tellReadAgain(BATCH);
      await pause(20);
      press();
      await waitFor(() => expect(actions(s)).toEqual(["create", "create", "create"]), { timeout: 2000 });
    } finally {
      REQUEST_LIMIT.ms = limit;
    }
  });
});

describe("ENG-08@engine FR 16: every read behind «Розділити» has a limit", () => {
  const BASE = `/v1/import/batches/${BATCH}`;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const actions = (s: ReturnType<typeof server>) => s.ids.map((id) => s.own.get(id)?.action);
  const APART = ["create", "create", "create"];
  const limit = REQUEST_LIMIT.ms;
  afterEach(() => {
    REQUEST_LIMIT.ms = limit;
  });
  const settledStep = async () => {
    const s = server({ group: "proven" });
    await open(s);
    await waitFor(() => expect(posted(s.calls)).toHaveLength(1));
    await pause(50);
    REQUEST_LIMIT.ms = 200;
    return s;
  };
  const press = () => fireEvent.click(screen.getByRole("button", { name: /^Розділити/ }));

  it.each([
    [`GET ${BASE}/accounts`],
    [`GET ${BASE}/parse`],
    ["GET /v1/accounts"],
    ["GET /v1/me/permissions"],
    ["GET /v1/space"],
  ])(
    "ENG-08@engine FR 16: %s never answers while the step is read again: the split is still saved",
    async (route) => {
      const s = await settledStep();
      POLLING.ms = 20;
      s.routes[route] = () => new Promise<Reply>(() => {});
      tellReadAgain(BATCH);
      await pause(20);
      press();
      await waitFor(() => expect(actions(s)).toEqual(APART), { timeout: 3000 });
    },
  );

  it("ENG-08@engine FR 16: the rows never come after the split is saved: the step says so", async () => {
    const s = await settledStep();
    s.routes[`GET ${BASE}/accounts`] = () => new Promise<Reply>(() => {});
    press();
    expect(
      await screen.findByText("Не вдалося завантажити рахунки з файлів.", {}, { timeout: 3000 }),
    ).toBeTruthy();
    expect(actions(s)).toEqual(APART);
    expect(screen.queryByRole("table")).toBeNull();
  });
});
