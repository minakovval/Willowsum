// CMP-02@ds FR 17, AC 32, AC 33. Published test numbers only.
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { forgetOrigins } from "../routing/origin.ts";

const FORM = "#/money/accounts/new";

interface Sent {
  method: string;
  path: string;
  /** The query string as sent, without the leading «?». */
  query: string;
  body: unknown;
  key: string | null;
}

type Handler = Reply | ((call: Sent) => Reply | Promise<Reply>);

function api(over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/accounts/banks": {
      status: 200,
      body: {
        items: [],
        nextCursor: null,
        source: {
          attribution: "Джерело: Національний банк України (bank.gov.ua)",
          url: "https://bank.gov.ua",
          asOf: "2026-11-16",
        },
      },
    },
    "POST /v1/accounts/duplicate-check": { status: 200, body: { duplicate: null } },
    "POST /v1/accounts": { status: 201, body: { id: "00000000-0000-4000-8000-000000000101" } },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = await request.text();
    const call: Sent = {
      method: request.method,
      path: url.pathname,
      query: url.search.slice(1),
      body: text ? (JSON.parse(text) as unknown) : undefined,
      key: request.headers.get("Idempotency-Key"),
    };
    sent.push(call);
    const handler = handlers[`${call.method} ${call.path}`];
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return {
    client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)),
    sent,
  };
}

/** «Назва*», not «Назва установи*». */
const NAME = /^Назва(?! установи)/;
const dialog = () => screen.getByRole("dialog", { name: "Новий рахунок" });
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
/** The step shown now: the others are inert. */
const shown = () => dialog().querySelector<HTMLElement>(".ws-form-step:not([inert])")!;
const field = (name: RegExp) => within(shown()).getByRole("textbox", { name });

async function open(client: ReturnType<typeof api>["client"], hash = FORM) {
  renderAt(hash, client);
  await screen.findByRole("dialog", { name: "Новий рахунок" });
}

/** «Валюта*» is the list «з пошуком» (more than 8 currencies, CMP-03): open, search the code, choose it. */
function chooseCurrency(code: string, at: HTMLElement = shown()) {
  fireEvent.click(within(at).getAllByRole("button", { name: /^Валюта/ })[0]!);
  fireEvent.change(within(at).getByRole("combobox", { name: "Пошук" }), { target: { value: code } });
  fireEvent.click(within(within(at).getByRole("listbox")).getByRole("option", { name: code }));
}

/** Steps 1 and 2 of «Поточний»: the name, the balance and the currency («На дату» is today by default). */
async function fillBasics(name = "Поточний monobank", amount = "1200", currency = "EUR") {
  fireEvent.change(field(NAME), { target: { value: name } });
  fireEvent.click(button("Далі"));
  await waitFor(() => expect(shown().dataset["step"]).toBe("1"));
  fireEvent.change(field(/^Залишок/), { target: { value: amount } });
  chooseCurrency(currency);
}

beforeEach(() => {
  resetAuthState();
  // The tests share one browser history: the screen an earlier test ended on is not where this form was opened from.
  forgetOrigins();
  installMatchMedia();
});

describe("CMP-02@ds FR 17: a full card number stays nowhere", () => {
  const PAN = "4111 1111 1111 1111";
  const toNumber = async () => {
    const fake = api();
    await open(fake.client);
    await fillBasics("Картковий", "100", "UAH");
    fireEvent.click(button("Далі"));
    await waitFor(() => expect(shown().dataset["step"]).toBe("2"));
    return { fake, input: field(/^Номер/) as HTMLInputElement };
  };
  const leaked = (text: string) => text.replace(/[^0-9]/g, "").includes("4111111111111111");
  const settled = () => new Promise((done) => setTimeout(done, 1500));

  it.each([
    `Card No${PAN}`,
    "Card No4111111111111111",
    "CREDIT4111111111111111 IVAN PETRENKO",
    `IBAN UA21 3223 1300 0002 6007 2335 6600 ${PAN}`,
  ])("after a paste of «%s»: not in the field and not in a request", async (text) => {
    const { fake, input } = await toNumber();
    fireEvent.paste(input, { clipboardData: { getData: () => text } });
    await settled();
    expect({ field: leaked(input.value), sent: leaked(JSON.stringify(fake.sent)) }).toEqual({
      field: false,
      sent: false,
    });
  });

  it("two typed card numbers do not stay after leaving the field", async () => {
    const { fake, input } = await toNumber();
    const text = `${PAN} 5555 5555 5555 4444`;
    for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } });
    fireEvent.blur(input);
    await settled();
    expect({ field: leaked(input.value), sent: leaked(JSON.stringify(fake.sent)) }).toEqual({
      field: false,
      sent: false,
    });
  });

  it("a card typed digit by digit is cut to its tail on leaving the field", async () => {
    const { input } = await toNumber();
    for (let i = 1; i <= PAN.length; i++) fireEvent.change(input, { target: { value: PAN.slice(0, i) } });
    expect(input.value).toBe(PAN);
    fireEvent.blur(input);
    expect(input.value).toBe("1111");
  });

  it("a dropped or filled-in card is cut at once, before leaving the field", async () => {
    const { input } = await toNumber();
    fireEvent.change(input, { target: { value: PAN } });
    expect(input.value).toBe("1111");
  });

  it("a card with its expiry, typed and confirmed with Enter without leaving the field, is not sent", async () => {
    const { fake, input } = await toNumber();
    const text = "4111111111111111 1227";
    for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } });
    input.focus();
    fireEvent.keyDown(input, { key: "Enter" });
    await settled();
    expect(fake.sent.filter((s) => s.method === "POST" && leaked(JSON.stringify(s.body)))).toEqual([]);
  });
});
