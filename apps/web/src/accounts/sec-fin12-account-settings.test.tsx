import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";

/** FIN-12@poc FR 4: what the form of a loan's terms must never send or lose. Synthetic data only. */
const ID = "00000000-0000-4000-8000-000000000001";
const PAGE = `#/money/accounts/${ID}/settings`;
const CARD = `#/money/accounts/${ID}`;
const GET = `GET /v1/accounts/${ID}`;
const PATCH = `PATCH /v1/accounts/${ID}/details`;

const loan = (currency = "EUR", payment: string | null = "310.00", annualRate = "9.9") => ({
  id: ID,
  kind: "loan",
  group: "credit",
  name: "Автокредит",
  institution: null,
  number: null,
  note: null,
  status: "active",
  closedOn: null,
  source: "manual",
  openedOn: "2024-03-14",
  owners: [],
  currencies: [
    { currency, balance: { amount: "-4100", currency }, balanceDate: "2027-01-01", balanceSet: true },
  ],
  adjustments: [],
  savings: null,
  deposit: null,
  creditCard: null,
  loan: {
    annualRate,
    monthlyPayment: payment === null ? null : { amount: payment, currency },
    rateVariable: false,
    debt: { amount: "4100", currency },
    termsMissing: payment === null,
  },
});
const rate = () => screen.findByRole("textbox", { name: /^Ставка, % річних/ }) as Promise<HTMLInputElement>;
const payment = () => screen.getByRole("textbox", { name: /^Щомісячний платіж/ }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: /Зберегти/ });
const type = (field: HTMLInputElement, value: string) => {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const sent = (fake: { calls: { method: string; body: unknown }[] }) =>
  fake.calls.filter((c) => c.method === "PATCH").map((c) => c.body);
const api = (body: unknown, patch: Reply | (() => Reply | Promise<Reply>)) =>
  fakeApi({ [GET]: { status: 200, body }, [PATCH]: patch } as Parameters<typeof fakeApi>[0]);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-12@poc FR 4: safety of the terms form", () => {
  it("FIN-12@poc FR 4: a payment that cannot be read is never sent, not even as an empty one", async () => {
    const fake = api(loan(), { status: 200, body: loan() });
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    type(payment(), "32o");
    fireEvent.click(save());
    await act(async () => {});
    expect(sent(fake)).toEqual([]);
    expect(payment().value).toBe("32o");
    expect(document.activeElement).toBe(payment());
  });

  it("FIN-12@poc FR 4: the payment is read in the currency of the account (JPY has no decimals)", async () => {
    const fake = api(loan("JPY", null), { status: 200, body: loan("JPY", "1200") });
    renderAt(PAGE, fake.client);
    await rate();
    type(payment(), "1200,5");
    fireEvent.click(save());
    await act(async () => {});
    expect(sent(fake)).toEqual([]);
    type(payment(), "1200");
    fireEvent.click(save());
    await waitFor(() => expect(sent(fake)).toEqual([{ monthlyPayment: "1200" }]));
  });

  it("FIN-12@poc FR 4: a second submit while the first one is on its way sends nothing", async () => {
    let answer: (r: Reply) => void = () => {};
    const fake = api(loan(), () => new Promise<Reply>((resolve) => (answer = resolve)));
    renderAt(PAGE, fake.client);
    const field = await rate();
    type(field, "8,5");
    fireEvent.submit(field.form!);
    await waitFor(() => expect(sent(fake)).toHaveLength(1));
    fireEvent.submit(field.form!);
    await act(async () => {});
    expect(sent(fake)).toHaveLength(1);
    await act(async () => answer({ status: 200, body: loan("EUR", "310.00", "8.5") }));
  });

  it("FIN-12@poc FR 4: «Зберегти» of the question that fails stays on the page with what was typed", async () => {
    const fake = api(loan(), problem(500, "INTERNAL"));
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    window.location.hash = CARD;
    const dialog = await screen.findByRole("alertdialog", { name: "Зберегти зміни?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(sent(fake)).toHaveLength(1));
    await act(async () => {});
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(window.location.hash).toBe(PAGE);
    expect(plain((document.querySelector('input[name="annualRate"]') as HTMLInputElement).value)).toBe("8,5");
  });

  it("FIN-12@poc FR 4: while a save is on its way the fields take no input that its answer would wipe", async () => {
    let answer: (r: Reply) => void = () => {};
    const fake = api(loan(), () => new Promise<Reply>((resolve) => (answer = resolve)));
    renderAt(PAGE, fake.client);
    const field = await rate();
    type(field, "8,5");
    fireEvent.submit(field.form!);
    await waitFor(() => expect(sent(fake)).toHaveLength(1));
    expect([field.readOnly, payment().readOnly]).toEqual([true, true]);
    fireEvent.click(screen.getByRole("checkbox"));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    await act(async () => answer({ status: 200, body: loan("EUR", "310.00", "8.5") }));
    expect([field.readOnly, payment().readOnly]).toEqual([false, false]);
  });
});
