import { describe, expect, it } from "vitest";
import {
  isolatedStatementParser,
  type StatementAnalysis,
  type StatementEvent,
} from "../../file-parsers/index.ts";
import {
  currencyReadingOf,
  eventsInAccountCurrency,
  existingAccountOf,
  reviewUnderChoice,
} from "./account-currency.ts";
import { currencyFieldsOf, currencyReadings } from "./account-currency-service.ts";
import type { AccountRow } from "./account-rows.ts";
import { fileRows } from "./apply.ts";
import type { Decided, DecisionInput, FileReview } from "./review.ts";
import type { ParseTx, SealedParse } from "./parse.ts";

/** IMP-08@main-flows FR 7: the pure rule every reader of a file takes its rows through. Invented rows. */
const event = (over: Record<string, unknown> = {}): StatementEvent =>
  ({
    row: 2,
    date: "2026-03-17",
    currency: "EUR",
    legs: [{ amount: "-210.00", currency: "EUR" }],
    fee: null,
    original: null,
    flags: [],
    account: null,
    ...over,
  }) as unknown as StatementEvent;

const analysis = (headers: Record<string, string>) =>
  ({
    columns: Object.entries(headers).map(([role, header]) => ({ header, role: { chosen: { value: role } } })),
  }) as unknown as StatementAnalysis;
const PLAIN = analysis({ amount: "Сума", currency: "Валюта" });

const review = (over: Partial<FileReview> = {}) =>
  ({ batchFileId: "f", accountId: null, accountCurrency: null, checks: {}, ...over }) as FileReview;

const decided = (decision: DecisionInput): Decided => ({
  slot:
    decision.kind === "account-currency" || decision.kind === "file-account"
      ? `${decision.kind}:${decision.fileId}:${decision.account}`
      : decision.kind,
  fileId: "f",
  decision: decision as Decided["decision"],
  decidedBy: "u",
  decidedAt: new Date(0),
});
const choice = (currency: string | null, multiCurrency = false, account = "own") =>
  decided({ kind: "account-currency", fileId: "f", account, currency, multiCurrency });

const read = (events: StatementEvent[], decisions: Decided[], table = PLAIN) =>
  eventsInAccountCurrency(events, review(), decisions, table).map((e) => [
    e.currency,
    e.legs[0]!.currency,
    e.legs[0]!.amount,
  ]);
const asked = [null, null, "-210.00"];
const inUah = ["UAH", "UAH", "-210.00"];

describe("IMP-08@main-flows FR 7: rows read in the account's currency", () => {
  it("IMP-08@main-flows AC47: a row with no amount in the chosen currency is asked, never relabelled", () => {
    expect(read([event()], [choice("UAH")])).toEqual([asked]);
  });

  it("IMP-08@main-flows AC47: an amount column headed with the chosen code is in it; headed with another it is not", () => {
    const uah = analysis({ amount: "Сума (UAH)", currency: "Валюта" });
    expect(read([event()], [choice("UAH")], uah)).toEqual([inUah]);
    expect(read([event({ currency: null })], [choice("EUR")], uah)).toEqual([asked]);
  });

  it("IMP-08@main-flows AC47: beside the operation's currency column the amounts are the account's, whatever codes the rows name", () => {
    const card = analysis({ amount: "Сума", currency: "Валюта операції" });
    const usd = event({ currency: "USD", legs: [{ amount: "-210.00", currency: "USD" }] });
    expect(read([event(), usd], [choice("UAH")], card)).toEqual([inUah, inUah]);
  });

  it("IMP-08@main-flows AC47: the debited amount beside the purchase is taken only when the account was read in one currency", () => {
    const bought = event({ original: { amount: "-5.00", currency: "EUR" } });
    expect(read([bought], [choice("UAH")])).toEqual([inUah]);
    const other = event({ currency: "GBP", legs: [{ amount: "-210.00", currency: "GBP" }] });
    expect(read([bought, other], [choice("UAH")])).toEqual([asked, asked]);
  });

  it("IMP-08@main-flows AC47: an amount the file itself puts in another currency than the purchase is asked, never relabelled", () => {
    const with_ = (amount: string, currency: string | null) => event({ original: { amount, currency } });
    // «-210.00 EUR» beside a purchase in the chosen currency, or in a third one: the amount is in EUR.
    expect(read([with_("-9000.00", "UAH")], [choice("UAH")])).toEqual([asked]);
    expect(read([with_("-230.00", "USD")], [choice("UAH")])).toEqual([asked]);
    // The amount equals the purchase in EUR: it is that purchase, not a debit in UAH.
    expect(read([with_("-210.00", "EUR")], [choice("UAH")])).toEqual([asked]);
    expect(read([with_("210.00", null)], [choice("UAH")])).toEqual([asked]);
    // It equals the purchase in the chosen currency; or the purchase's own currency is the one that was read.
    expect(read([with_("-210.00", "UAH")], [choice("UAH")])).toEqual([inUah]);
    expect(read([with_("-5.00", "EUR")], [choice("UAH")])).toEqual([inUah]);
    // A file that names no currency for the amount takes the choice, unless the purchase in it is another amount.
    const silent = (amount: string, currency: string) =>
      event({
        currency: null,
        legs: [{ amount: "-210.00", currency: null }],
        original: { amount, currency },
      });
    expect(read([silent("-5.00", "USD")], [choice("UAH")])).toEqual([inUah]);
    expect(read([silent("-5.00", "UAH")], [choice("UAH")])).toEqual([asked]);
  });

  it("IMP-08@main-flows AC47: a fee headed with another currency than the chosen one makes the row a question", () => {
    const headed = (fee: string) => analysis({ amount: "Сума", currency: "Валюта операції", fee });
    const paid = event({ fee: { amount: "1.20", currency: "EUR" } });
    expect(read([paid], [choice("UAH")], headed("Комісія (EUR)"))).toEqual([asked]);
    expect(read([event()], [choice("UAH")], headed("Комісія (EUR)"))).toEqual([inUah]);
    expect(read([paid], [choice("UAH")], headed("Комісія (UAH)"))).toEqual([inUah]);
    expect(read([paid], [choice("UAH")], headed("Комісія"))).toEqual([inUah]);
  });

  it("IMP-08@main-flows AC47: «у кількох валютах» keeps each row's own and never lends one", () => {
    expect(read([event(), event({ currency: null })], [choice(null, true)])).toEqual([
      ["EUR", "EUR", "-210.00"],
      asked,
    ]);
  });

  it("IMP-08@main-flows AC49: rows of an existing account are left as read", () => {
    const taken = decided({
      kind: "file-account",
      fileId: "f",
      account: "own",
      action: "existing",
      accountId: "AB",
    });
    expect(read([event()], [taken, choice("UAH")])).toEqual([["EUR", "EUR", "-210.00"]]);
    expect(existingAccountOf([taken.decision], review(), "own")).toBe("ab");
    expect(existingAccountOf([], review({ accountId: "CD" }), "own")).toBe("cd");
    expect(reviewUnderChoice(review({ accountId: "cd", accountCurrency: "EUR" }), [choice("UAH")])).toEqual(
      review({ accountId: "cd", accountCurrency: "EUR" }),
    );
  });

  it("IMP-08@main-flows FR 7, FR 21: a file put into another is read under the target file's choice, not its own", () => {
    const into = decided({
      kind: "file-account",
      fileId: "f",
      account: "own",
      action: "merge",
      intoFile: "g",
    });
    const target = (currency: string | null, multiCurrency = false) =>
      decided({ kind: "account-currency", fileId: "g", account: "own", currency, multiCurrency });
    const silent = event({ currency: null, legs: [{ amount: "-210.00", currency: null }] });
    expect(read([silent], [into, choice("EUR"), target("UAH")])).toEqual([inUah]);
    expect(read([event()], [into, choice("EUR"), target("UAH")])).toEqual([asked]);
    expect(read([event(), silent], [into, target(null, true)])).toEqual([["EUR", "EUR", "-210.00"], asked]);
    // Nothing chosen on the target: as read; its own stored choice waits until the files are taken apart.
    expect(read([event()], [into, choice("UAH")])).toEqual([["EUR", "EUR", "-210.00"]]);
    expect(reviewUnderChoice(review({ accountCurrency: "EUR" }), [into, target("UAH")]).accountCurrency).toBe(
      "UAH",
    );
    expect(reviewUnderChoice(review({ accountCurrency: "EUR" }), [into, choice("UAH")]).accountCurrency).toBe(
      "EUR",
    );
  });

  it("IMP-08@main-flows AC47: an account added to another follows the other's choice", () => {
    const merged = decided({
      kind: "file-account",
      fileId: "f",
      account: "a1",
      action: "merge",
      into: "a0",
    });
    expect(read([event({ account: "a1", currency: null })], [merged, choice("EUR", false, "a0")])).toEqual([
      ["EUR", "EUR", "-210.00"],
    ]);
  });

  it("IMP-08@main-flows AC44: the ground of the reading — chosen, account, header, derived from equal amounts, unknown, none", () => {
    const sealed = (events: StatementEvent[], table: StatementAnalysis, derived?: string[]) =>
      ({
        analysis: table,
        events: { events, ...(derived ? { derivedCurrencies: derived } : {}) },
      }) as unknown as SealedParse;
    const own = sealed([event()], analysis({ amount: "Сума (EUR)" }));
    expect(currencyReadingOf(own, "own", { currency: "UAH", multiCurrency: false }, null)).toMatchObject({
      currency: "UAH",
      currencyBasis: "chosen",
    });
    expect(currencyReadingOf(own, "own", null, ["UAH", "EUR"])).toMatchObject({
      currency: null,
      multiCurrency: true,
      currencyBasis: "account",
    });
    expect(currencyReadingOf(own, "own", null, null)).toMatchObject({
      currencyBasis: "header",
      currencyBasisColumn: "Сума (EUR)",
    });
    expect(currencyReadingOf(sealed([event()], PLAIN, [""]), "own", null, null)).toMatchObject({
      currencyBasis: "equal-amounts",
    });
    const silent = [event({ currency: null })];
    expect(currencyReadingOf(sealed(silent, PLAIN), "own", null, null)).toMatchObject({
      currency: null,
      currencyBasis: "unknown",
    });
    // No currency column, header or mark anywhere: still a reading, so the person can say it.
    expect(currencyReadingOf(sealed(silent, analysis({ amount: "Сума" })), "own", null, null)).toEqual({
      currency: null,
      multiCurrency: false,
      currencyBasis: "unknown",
      currencyBasisColumn: null,
    });
  });
});

describe("IMP-08@main-flows FR 7: the reading fields of a row of «Рахунки»", () => {
  const unknown = {
    currency: null,
    multiCurrency: false,
    currencyBasis: "unknown",
    currencyBasisColumn: null,
  } as const;
  const fields = (row: Partial<AccountRow>, wallets: Record<string, string[]> = {}) => {
    const of = { accountId: null, currency: null, ...row } as AccountRow;
    return currencyFieldsOf(of, new Map([[of, unknown]]), new Map(Object.entries(wallets)));
  };

  it("IMP-08@main-flows AC45: nothing names a currency — «unknown»; a statement header names it — «header»", () => {
    expect(fields({})).toEqual(unknown);
    expect(fields({ currency: "UAH" })).toEqual({ ...unknown, currency: "UAH", currencyBasis: "header" });
  });

  it("IMP-08@main-flows AC49: the existing account's currency wins over a file that names none", () => {
    expect(fields({ accountId: "AB" }, { ab: ["EUR"] })).toEqual({
      ...unknown,
      currency: "EUR",
      currencyBasis: "account",
    });
  });
});

describe("IMP-08@main-flows FR 7: the work of reading the currencies of a batch", () => {
  it("IMP-08@main-flows AC44: the rows of one file at a time are loaded and opened, each file once", async () => {
    const ids = ["f1", "f2", "f3"];
    const stored = { v: 1, analysis: PLAIN, events: { events: [event(), event({ account: "a1" })] } };
    const steps: string[] = [];
    const tx = {
      parses: (_: string, rowsOf?: string) => {
        steps.push(`load ${rowsOf}`);
        return Promise.resolve(
          ids.map((id) => ({
            batchFileId: id,
            parseId: id,
            state: "parsed",
            rowsSealed: rowsOf === "all" || rowsOf === id ? new Uint8Array(1) : null,
          })),
        );
      },
    } as unknown as ParseTx;
    const open = () => {
      steps.push("open");
      return Promise.resolve(new TextEncoder().encode(JSON.stringify(stored)));
    };
    const rows = ids.flatMap((fileId) =>
      [null, "a1"].map((key) => ({ parts: [{ fileId, key }], accountId: null, currency: "EUR" })),
    ) as unknown as AccountRow[];
    const readings = await currencyReadings(tx, open, "b", rows, []);
    expect(steps).toEqual(ids.flatMap((id) => [`load ${id}`, "open"]));
    expect(rows.map((r) => readings.get(r)?.currency)).toEqual(rows.map(() => "EUR"));
  });
});

/** IMP-08@main-flows FR 7, AC47: whole files read by the real engine, the choice is UAH. Invented rows. */
const readFile = async (headers: string, row: string) => {
  const lines = [`Date;Description;${headers}`, `17.03.2026;Kawa Test;${row}`, `18.03.2026;Pub Test;${row}`];
  const p = await isolatedStatementParser().parse(new TextEncoder().encode(lines.join("\n") + "\n"), {}, {});
  const review = { batchFileId: "f", accountId: null, checks: p.checks } as unknown as FileReview;
  const choice: Decided = {
    slot: "account-currency:f:own",
    fileId: "f",
    decision: {
      kind: "account-currency",
      fileId: "f",
      account: "own",
      currency: "UAH",
      multiCurrency: false,
    },
    decidedBy: "u",
    decidedAt: new Date(0),
  };
  const [event] = eventsInAccountCurrency(p.events.events, review, [choice], p.analysis);
  const { rows } = fileRows(
    [event!],
    { fileId: "f", balance: null, excluded: [], flipped: [], forced: [], readings: [], dateOrder: null },
    { ...review, accountCurrency: "UAH" },
  );
  // What the apply writes says the same as «Перевірка» shows: a question is never written.
  expect(rows.map((r) => r.amount.currency)).toEqual(event!.currency === null ? [] : [event!.currency]);
  return { amount: event!.legs[0]?.amount, currency: event!.currency };
};

describe("IMP-08@main-flows FR 7: the choice of a currency on whole files", () => {
  it.each([
    ["Kwota operacji;Waluta operacji", "-48.00;EUR"],
    ["Kwota operacji;Waluta operacji;Saldo", "-48.00;EUR;900.00"],
    ["Importe operación;Divisa origen", "-48.00;EUR"],
    ["Purchase amount;Transaction currency", "-48.00;EUR"],
    ["Сума покупки;Валюта операції", "-48.00;EUR"],
    ["EUR Amount;Transaction currency", "-48.00;EUR"],
    ["Amount (EUR);Валюта", "-48.00;USD"],
    ["Сума (EUR);Валюта операції", "-48.00;UAH"],
    ["Сума;Валюта операції;Сума в гривні", "-48.00;EUR;-2236.80"],
    ["Сума;Валюта операції;Amount (UAH)", "-48.00;EUR;-2236.80"],
    ["Amount;Transaction currency;Billed amount", "-48.00;EUR;-2236.80"],
    ["Importe;Divisa origen;Importe en la cuenta", "-48.00;EUR;-2236.80"],
    ["Сума;Валюта операції;Залишок;Списано", "-48.00;EUR;900.00;-2236.80"],
    ["Сума;Валюта операції;Комісія;Курс;Залишок;Списано", "-48.00;EUR;0.00;46.60;900.00;-2236.80"],
    // The amount cell prints its own currency: the choice never replaces it.
    ["Сума;Валюта операції", "-48.00 EUR;EUR"],
    ["Сума;Валюта операції", "-48.00 €;EUR"],
    ["Сума;Валюта операції", "-48.00 EUR;USD"],
    ["Сума (UAH)", "-48.00 EUR"],
    ["Сума (UAH);Валюта", "-48.00 EUR;EUR"],
    ["Сума (UAH);Валюта операції", "-48.00 EUR;EUR"],
    ["Amount;Original amount", "-48.00 EUR;-5.00"],
    ["Amount;Original amount;Original currency", "-48.00 EUR;-5.00;EUR"],
    ["Сума;Сума операції;Валюта операції", "-48.00 EUR;-5.00;EUR"],
    ["Сума;Валюта операції;Комісія", "-48.00;EUR;1.00 EUR"],
    // A mark or a code that cannot be the chosen currency.
    ["Сума;Валюта", "-48.00;$"],
    ["Сума;Валюта", "-48.00;QQQ"],
    ["Сума", "-48.00 $"],
    // A code that is no current one is a currency too, printed in the amount or named by its header.
    ["Сума;Валюта операції", "-48.00 BGN;BGN"],
    ["Сума;Валюта операції", "-48.00 HRK;EUR"],
    ["Сума (UAH)", "-48.00 BGN"],
    ["Сума (BGN);Валюта операції", "-48.00;EUR"],
    ["Сума;Валюта операції;Комісія", "-48.00;EUR;1.00 BGN"],
    ["Сума;Валюта операції;Комісія, BGN", "-48.00;EUR;1.00"],
    // The header names the currency by its symbol, or by a code before a sum's or a fee's word.
    ["Сума (€);Валюта операції", "-48.00;EUR"],
    ["Сума €;Валюта операції", "-48.00;USD"],
    ["Сума (€)", "-48.00"],
    ["Amount ($);Transaction currency", "-48.00;USD"],
    ["CAD$ Amount;Transaction currency", "-48.00;USD"],
    ["Сума;Валюта операції;Комісія (€)", "-48.00;EUR;1.00"],
    ["Сума;Валюта операції;EUR Fee", "-48.00;EUR;1.00"],
    // The currency column says UAH, the amount or the fee prints EUR.
    ["Сума;Валюта", "-48.00 EUR;UAH"],
    ["Сума;Валюта операції;Комісія", "-48.00;UAH;1.00 EUR"],
    // A figure under a blank header may be the debited one; a blank amount header does not say whose it is.
    ["Сума;Валюта операції;", "-48.00;EUR;-2236.80"],
    ["Сума;Валюта операції;Залишок;", "-48.00;EUR;900.00;-2236.80"],
    ["Сума;Валюта операції;;", "-48.00;EUR;-2236.80;-7.00"],
    [";Валюта операції", "-48.00;EUR"],
  ])("IMP-08@main-flows AC47: «%s» — the purchase is a question, never 48 UAH", async (headers, row) => {
    expect(await readFile(headers, row)).toEqual({ amount: "-48.00", currency: null });
  });

  it.each([
    ["Сума;Валюта операції", "-2236.80;EUR"],
    ["Сума (UAH);Валюта операції", "-2236.80;EUR"],
    ["UAH amount;Transaction currency", "-2236.80;EUR"],
    ["Kwota;Waluta operacji;Saldo", "-2236.80;EUR;900.00"],
    ["Сума в валюті картки;Валюта операції", "-2236.80;EUR"],
    ["Сума;Валюта операції;Комісія;Курс;Залишок", "-2236.80;EUR;0.00;46.60;900.00"],
    ["Сума;Валюта операції;MCC;Кешбек", "-2236.80;EUR;5411;1.20"],
    ["Kwota operacji;Waluta operacji;Kwota na rachunku", "-48.00;EUR;-2236.80"],
    ["Kwota operacji;Waluta operacji;Billed amount", "-48.00;EUR;-2236.80"],
    ["Сума;Валюта операції", "-2236.80 UAH;EUR"],
    ["Сума;Валюта операції", "-2236.80 ₴;EUR"],
    ["Сума;Валюта операції;Комісія", "-2236.80;EUR;1.00 UAH"],
    ["Сума;Валюта операції", "-2236.80;$"],
    ["Сума;Валюта операції;Залишок;", "-2236.80;EUR;900.00;"],
    ["Сума (₴);Валюта операції", "-2236.80;EUR"],
    ["Сума, грн;Валюта операції;Комісія (₴)", "-2236.80;EUR;0.00"],
  ])("IMP-08@main-flows AC47: «%s» — the debited amount is in the chosen currency", async (headers, row) => {
    expect(await readFile(headers, row)).toEqual({ amount: "-2236.80", currency: "UAH" });
  });
});

describe("IMP-08@main-flows FR 7: the ground of the reading on whole files", () => {
  it.each([
    ["the amount cells print «€»", "Дата;Сума;Опис", "-5,00 €", "column", "Сума"],
    ["the amount cells print the code", "Дата;Сума;Опис", "-5.00 EUR", "column", "Сума"],
    ["the currency column is empty", "Дата;Сума;Валюта;Опис", "-5.00 EUR;", "column", "Сума"],
    ["the currency column says it", "Дата;Сума;Валюта;Опис", "-5.00;EUR", "column", "Валюта"],
    [
      "only the balance's header names it",
      "Дата;Сума;Залишок (EUR);Опис",
      "-5.00;95.00",
      "header",
      "Залишок (EUR)",
    ],
    ["the debit's header names it", "Дата;Дебет (EUR);Кредит (EUR);Опис", "5.00;", "header", "Дебет (EUR)"],
    ["the amount's header names it", "Дата;Сума (EUR);Опис", "-5.00", "header", "Сума (EUR)"],
  ])(
    "IMP-08@main-flows AC44: %s — the ground names the column that says so",
    async (_, header, cells, currencyBasis, currencyBasisColumn) => {
      const lines = [header, `17.03.2026;${cells};Kawa Test`, `18.03.2026;${cells};Pub Test`];
      const p = await isolatedStatementParser().parse(
        new TextEncoder().encode(lines.join("\n") + "\n"),
        {},
        {},
      );
      expect(currencyReadingOf(p, "own", null, null)).toEqual({
        currency: "EUR",
        multiCurrency: false,
        currencyBasis,
        currencyBasisColumn,
      });
    },
  );
});
