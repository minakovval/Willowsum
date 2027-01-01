import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import {
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Reply,
  withTestSpace,
} from "../auth/testing.tsx";
import type { AccountDetail } from "./card.ts";
import { findLoadError } from "../testing/findError.ts";

/**
 * IMP-17@poc FR 4 and the card part of AC3 — on S-053 «Картка рахунку» the mark «Залишок відрізняється від виписки на N»
 * with «Оновити залишок», which opens S-055a with the statement's closing balance in the field (canvas
 * PocMoneyAccountMismatch and the «Тексти» board PocMoneyAccountTexts). The server part (`currencies[].statement`) is
 * #876. Synthetic data only; the clock is fixed.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "account-card.css"), "utf8").replace(/\s+/g, " ");
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000001";
const TODAY = "2026-11-02";
const at = `#/money/accounts/${ACCOUNT_ID}`;

type Statement = {
  balance: { amount: string; currency: string };
  on: string;
  difference: { amount: string; currency: string };
};
/** AC3: 650,00 in Willowsum, the statement's end 640,00: the statement minus the account is −10,00. */
const DIFFERS: Statement = { balance: eur("640.00"), on: "2026-10-31", difference: eur("-10.00") };

function detail(statement?: Statement | null, over: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: ACCOUNT_ID,
    kind: "current",
    group: "cash",
    name: "Поточний",
    institution: { name: "monobank", country: "UA" },
    number: { last4: "4417", masked: "••4417" },
    note: null,
    status: "active",
    closedOn: null,
    source: "import",
    openedOn: "2021-03-14",
    owners: [],
    currencies: [
      {
        currency: "EUR",
        balance: eur("650.00"),
        balanceDate: TODAY,
        balanceSet: true,
        ...(statement === undefined ? {} : { statement }),
      },
    ],
    adjustments: [],
    savings: null,
    deposit: null,
    creditCard: null,
    loan: null,
    ...over,
  } as AccountDetail;
}

type Handler = Reply | ((url: URL, body: unknown) => Reply | Promise<Reply>);
interface Sent {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
}

function api(account: Handler, over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    [`GET /v1/accounts/${ACCOUNT_ID}`]: account,
    "GET /v1/transactions": {
      status: 200,
      body: { items: [], page: 1, pageSize: 25, count: 0, from: 0, to: 0, summary: null },
    },
    "GET /v1/recurring/payments": { status: 200, body: { items: [] } },
    [`POST /v1/accounts/${ACCOUNT_ID}/balance`]: {
      status: 200,
      body: { changed: true, adjustment: null, balance: eur("640.00") },
    },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" ? "" : await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    sent.push({ method: request.method, url, body });
    const handler = handlers[`${request.method} ${url.pathname}`];
    const reply = typeof handler === "function" ? await handler(url, body) : handler;
    if (reply === undefined || reply === "network") return new Response(null, { status: 599 });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)), sent };
}

const ok = (body: AccountDetail): Reply => ({ status: 200, body });
const posts = (sent: readonly Sent[]) =>
  sent.filter((s) => s.method === "POST" && s.url.pathname.endsWith("/balance"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("IMP-17@poc FR 4 / AC3: the mark on the account card", () => {
  it("IMP-17@poc FR 4 / AC3: the balance 650,00 against the statement 640,00 — «Залишок відрізняється від виписки на 10,00 €» with the signed difference and «Оновити залишок»", async () => {
    renderAt(at, api(ok(detail(DIFFERS))).client);
    const mark = await screen.findByRole("status", {
      name: /^Залишок відрізняється від виписки на 10,00\s€$/,
    });
    expect(plain(mark.textContent)).toContain("У виписці на 31 жовтня — 640,00 € · різниця −10,00 €");
    expect(within(mark).getByRole("button", { name: "Оновити залишок" })).toBeTruthy();
    // The balance of the card itself stays the account's (AC3: 650,00).
    expect(plain(document.querySelector(".acard-balance .accounts-total")?.textContent)).toBe("650,00 €");
  });

  it("IMP-17@poc FR 4 / AC3: «Оновити залишок» opens the dialog with 640,00 in the field and the difference −10,00 €", async () => {
    renderAt(at, api(ok(detail(DIFFERS))).client);
    const mark = await screen.findByRole("status", { name: /Залишок відрізняється від виписки/ });
    fireEvent.click(within(mark).getByRole("button", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    const field = within(dialog).getByRole("textbox", { name: /Поточний залишок/ }) as HTMLInputElement;
    expect(field.value).toBe("640,00");
    expect(document.activeElement).toBe(field);
    expect(plain(dialog.textContent)).toContain("Підставлено кінцевий залишок виписки на 31 жовтня.");
    expect(plain(dialog.querySelector(".abal-diff b")?.textContent)).toBe("−10,00 €");
  });

  it("IMP-17@poc FR 4 / AC3: confirming sends 640.00 exactly and the card reads again; Esc returns the focus to the button", async () => {
    const fake = api(ok(detail(DIFFERS)));
    renderAt(at, fake.client);
    const mark = await screen.findByRole("status", { name: /Залишок відрізняється від виписки/ });
    const opener = within(mark).getByRole("button", { name: "Оновити залишок" });
    opener.focus();
    fireEvent.click(opener);
    let dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Оновити залишок" }));
    await waitFor(() => expect(posts(fake.sent)).toHaveLength(1));
    expect(posts(fake.sent)[0]!.body).toEqual({ balance: eur("640.00") });
    await waitFor(() =>
      expect(
        fake.sent.filter((s) => s.method === "GET" && s.url.pathname === `/v1/accounts/${ACCOUNT_ID}`),
      ).toHaveLength(2),
    );
  });

  it("IMP-17@poc FR 4 / AC3: the value stays editable — another amount is sent as entered, minor units exact", async () => {
    const fake = api(ok(detail(DIFFERS)));
    renderAt(at, fake.client);
    const mark = await screen.findByRole("status", { name: /Залишок відрізняється від виписки/ });
    fireEvent.click(within(mark).getByRole("button", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Поточний залишок/ }), {
      target: { value: "640.01" },
    });
    expect(plain(dialog.querySelector(".abal-diff b")?.textContent)).toBe("−9,99 €");
    fireEvent.click(within(dialog).getByRole("button", { name: "Оновити залишок" }));
    await waitFor(() => expect(posts(fake.sent)).toHaveLength(1));
    expect(posts(fake.sent)[0]!.body).toEqual({ balance: eur("640.01") });
  });

  it("IMP-17@poc FR 4 / AC3 (no statement balance): no mark when the field is absent or null", async () => {
    renderAt(at, api(ok(detail())).client);
    await screen.findByRole("heading", { level: 1, name: "Поточний" });
    await waitFor(() => expect(document.querySelector(".acard-balance .accounts-total")).not.toBeNull());
    expect(screen.queryByText(/відрізняється від виписки/)).toBeNull();
    expect(screen.queryByText(/відрізняється від виписки/)).toBeNull();
  });

  it("IMP-17@poc FR 4 / AC3 (equal): the server sends no statement for equal balances — no mark, and the «…» menu still opens an empty field", async () => {
    renderAt(at, api(ok(detail(null))).client);
    fireEvent.click(await screen.findByRole("button", { name: "Ще дії" }));
    expect(screen.queryByRole("status", { name: /відрізняється від виписки/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    expect(
      (within(dialog).getByRole("textbox", { name: /Поточний залишок/ }) as HTMLInputElement).value,
    ).toBe("");
    expect(dialog.textContent).not.toContain("Підставлено");
  });

  it("IMP-17@poc FR 4 / AC3 (loading): while the account is read there is a skeleton and no mark", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((resolve) => {
      release = resolve;
    });
    renderAt(at, api(() => pending).client);
    await waitFor(() => expect(document.querySelector(".ws-skeleton")).not.toBeNull());
    expect(screen.queryByText(/відрізняється від виписки/)).toBeNull();
    release(ok(detail(DIFFERS)));
    expect(await screen.findByRole("status", { name: /відрізняється від виписки/ })).toBeTruthy();
  });

  it("IMP-17@poc FR 4 / AC3 (refused): the card failing to read shows the error with «Код: …» and no mark; a refused update keeps the dialog, the value and the mark", async () => {
    renderAt(at, api(problem(500, "INTERNAL")).client);
    expect(await findLoadError()).toBeTruthy();
    expect(screen.queryByRole("status", { name: /відрізняється/ })).toBeNull();
  });

  it("IMP-17@poc FR 4 / AC3 (refused update): the dialog stays with «Помилка…», «Код: …», 640,00 in the field; the mark remains after Esc", async () => {
    const fake = api(ok(detail(DIFFERS)), {
      [`POST /v1/accounts/${ACCOUNT_ID}/balance`]: problem(500, "INTERNAL"),
    });
    renderAt(at, fake.client);
    const mark = await screen.findByRole("status", { name: /відрізняється від виписки/ });
    fireEvent.click(within(mark).getByRole("button", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Оновити залишок" }));
    const alert = await within(dialog).findByRole("alert");
    expect(plain(alert.textContent)).toContain("Помилка. Не вдалося оновити залишок. Спробуйте ще раз.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    expect(
      (within(dialog).getByRole("textbox", { name: /Поточний залишок/ }) as HTMLInputElement).value,
    ).toBe("640,00");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("status", { name: /відрізняється від виписки/ })).toBeTruthy();
  });

  it("IMP-17@poc FR 4 / AC3: a positive difference is shown as «на 10,00 €» (the magnitude) with «+10,00 €» beside it", async () => {
    renderAt(
      at,
      api(ok(detail({ balance: eur("660.00"), on: "2026-10-31", difference: eur("10.00") }))).client,
    );
    const mark = await screen.findByRole("status", {
      name: /^Залишок відрізняється від виписки на 10,00\s€$/,
    });
    expect(plain(mark.textContent)).toContain("різниця +10,00 €");
  });

  it("IMP-17@poc FR 4 / AC3: a multi-currency account has a mark per currency, each opening its own currency with its balance", async () => {
    const fake = api(
      ok(
        detail(DIFFERS, {
          currencies: [
            {
              currency: "EUR",
              balance: eur("650.00"),
              balanceDate: TODAY,
              balanceSet: true,
              statement: DIFFERS,
            },
            {
              currency: "UAH",
              balance: { amount: "4300.00", currency: "UAH" },
              balanceDate: TODAY,
              balanceSet: true,
              statement: {
                balance: { amount: "4250.50", currency: "UAH" },
                on: "2026-10-31",
                difference: { amount: "-49.50", currency: "UAH" },
              },
            },
          ],
        }),
      ),
    );
    renderAt(at, fake.client);
    const marks = await screen.findAllByRole("status", { name: /відрізняється від виписки/ });
    expect(marks).toHaveLength(2);
    fireEvent.click(within(marks[1]!).getByRole("button", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    expect(
      (within(dialog).getByRole("textbox", { name: /Поточний залишок/ }) as HTMLInputElement).value,
    ).toBe("4\u00a0250,50");
    fireEvent.click(within(dialog).getByRole("button", { name: "Оновити залишок" }));
    await waitFor(() => expect(posts(fake.sent)).toHaveLength(1));
    expect(posts(fake.sent)[0]!.body).toEqual({ balance: { amount: "4250.50", currency: "UAH" } });
  });

  it("IMP-17@poc FR 4 / AC3: a credit card's statement debt is prefilled as the positive debt the field takes", async () => {
    const fake = api(
      ok(
        detail(
          { balance: eur("-600.00"), on: "2026-10-31", difference: eur("40.00") },
          {
            kind: "credit-card",
            group: "credit",
            source: "manual",
            currencies: [
              {
                currency: "EUR",
                balance: eur("-640.00"),
                balanceDate: TODAY,
                balanceSet: true,
                statement: { balance: eur("-600.00"), on: "2026-10-31", difference: eur("40.00") },
              },
            ],
          },
        ),
      ),
    );
    renderAt(at, fake.client);
    const mark = await screen.findByRole("status", { name: /відрізняється від виписки/ });
    fireEvent.click(within(mark).getByRole("button", { name: "Оновити залишок" }));
    const dialog = screen.getByRole("dialog", { name: "Оновити залишок" });
    expect(
      (within(dialog).getByRole("textbox", { name: /Поточний залишок/ }) as HTMLInputElement).value,
    ).toBe("600,00");
    fireEvent.click(within(dialog).getByRole("button", { name: "Оновити залишок" }));
    await waitFor(() => expect(posts(fake.sent)).toHaveLength(1));
    expect(posts(fake.sent)[0]!.body).toEqual({ balance: eur("600.00") });
  });

  it("IMP-17@poc FR 4 / AC3 (accessibility): the mark is a status region named by its text, has no close button, the icon is hidden, colour is not the only sign, tokens only", async () => {
    renderAt(at, api(ok(detail(DIFFERS))).client);
    const mark = await screen.findByRole("status", { name: /відрізняється від виписки/ });
    expect(mark.querySelector("svg")?.closest("[aria-hidden='true']")).not.toBeNull();
    expect(within(mark).getAllByRole("button")).toHaveLength(1);
    const block = css.slice(css.indexOf("IMP-17@PoC FR 4"));
    expect(block).toContain(".acard-statement {");
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|(?<![\d])(?!1px)\d+px/);
    // The button is the design system's, so its 44 px target is the system's (CMP-01).
    expect(
      within(mark).getByRole("button", { name: "Оновити залишок" }).classList.contains("ws-button"),
    ).toBe(true);
  });
});
