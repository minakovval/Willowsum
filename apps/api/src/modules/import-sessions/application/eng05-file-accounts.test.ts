// ENG-05@engine FR 6, FR 9, FR 12, AC 7, AC 14, AC 15, IMP-15@engine FR 2, AC 1, AC 2: the accounts the new engine finds, from
// the parse to the rows each account takes. Every file and account here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { namedWorkbook } from "../../../../test/xlsx.test-helper.ts";
import { isolatedStatementParser, type EngineAnswers, type EngineReading } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { fileRows } from "./apply.ts";
import type { BatchFile } from "./batches.ts";
import { runParse, type FileParse, type ParseBatchesTx, type ParsePorts, type SealedParse } from "./parse.ts";
import { carryReread, countedByKind } from "./reread-decisions.ts";
import { readiness, slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const PARSE = "00000000-0000-4000-8000-000000000004";
const MINE = "00000000-0000-4000-8000-000000000005";
const CASH = "00000000-0000-4000-8000-000000000006";
const AT = new Date("2026-07-01T10:00:00Z");
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const SUM = 6200;
const parser = isolatedStatementParser();

/** One sheet of one month: its rows carry the running balance from `start`, the opening balance printed above. */
const month = (start: number, mm: string, shop: string) => {
  let balance = start;
  const lines = [
    `Opening balance;;;${start / 100}`,
    "Date;Description;Amount;Balance",
    ...AMOUNTS.map((amount, at) => {
      balance += amount;
      return `${13 + at}.${mm}.2026;${shop} ${at};${amount / 100};${balance / 100}`;
    }),
  ];
  return lines.map((line) => line.split(";"));
};
/** Two sheets the balances do not join: two accounts, or one — the engine cannot prove which. */
const two = (first = "Everyday", second = "Savings") =>
  namedWorkbook([
    { name: first, rows: month(100000, "05", "May") },
    { name: second, rows: month(500000, "06", "June") },
  ]);
const TOTALS = [["Quarter in figures"]];
const joinedMonths = (summary = "Summary") =>
  namedWorkbook([
    { name: "April", rows: month(100000, "04", "April") },
    { name: "May", rows: month(100000 + SUM, "05", "May") },
    { name: "June", rows: month(100000 + 2 * SUM, "06", "June") },
    { name: summary, rows: TOTALS },
  ]);
const owners = (first: string, second: string): EngineAnswers =>
  ({ accounts: { split: "several", owners: { "0": first, "1": second } } }) as EngineAnswers;

interface Given {
  readonly answers?: EngineAnswers;
  readonly flag?: boolean | "absent";
  /** The account the person chose at the upload; null — none. */
  readonly accountId?: string | null;
  /** The app's rate of every currency and day; null — there is none. */
  readonly rate?: string | null;
  /** Lays another reading over the worker's. */
  readonly read?: (reading: EngineReading) => EngineReading;
}

/** The parse step over one file of one batch. */
async function parse(bytes: Uint8Array, given: Given = {}) {
  const accountId = given.accountId === undefined ? MINE : given.accountId;
  let own = {
    batchFileId: FILE,
    batchId: BATCH,
    parseId: PARSE,
    recipeId: null,
    usedRecipeId: null,
    recipeFormat: null,
    accountId,
    state: "pending",
    refusalCode: null,
    engineVersion: "27",
    rowsSealed: null,
    rowCount: null,
    requestedBy: "member",
    requestedAt: AT,
    parsedAt: null,
  } as FileParse;
  let state = "processing";
  const reviews: FileReview[] = [];
  const file = { id: FILE, batchId: BATCH, position: 1, fileId: "stored", format: "xlsx", createdAt: AT };
  const batch = () => ({ id: BATCH, state });
  const methods: Record<string, (...args: never[]) => unknown> = {
    lockParse: () => own,
    findBatch: batch,
    lockBatch: batch,
    files: () => [file as BatchFile],
    parses: () => [own],
    upsertParse: (next: FileParse) => void (own = next),
    reviews: () => reviews,
    upsertReview: (review: FileReview) => void reviews.push(review),
    decisions: () => [],
    statementEnds: () => [],
    previousStatement: () => null,
    updateBatch: (_id: never, next: never) => ({ id: BATCH, state: (state = next) }),
  };
  const tx = new Proxy(methods, {
    get:
      (all, name: string) =>
      async (...args: never[]) =>
        all[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const ports: ParsePorts = {
    original: async () => bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async () => ({ currencies: ["EUR"], kind: "current" }),
    parse: (_household, from, options, statement) => parser.parse(from, options, statement),
    seal: async (_household, _purpose, plain) => plain,
    recordUse: async () => {},
    ...(given.flag !== "absent" && {
      newEngine: async () => given.flag !== false,
      // What the step adds to the person's answers (the calculated sums) is laid over them, table by table.
      readEngine: (from, input, held) => {
        const tables = { ...given.answers?.tables };
        for (const [at, one] of Object.entries(held.tables ?? {})) tables[at] = { ...tables[at], ...one };
        const answers = { ...given.answers, ...held, ...(Object.keys(tables).length > 0 && { tables }) };
        const read = parser.readEngine(() => Promise.resolve(from), input, answers);
        return given.read ? read.then(given.read) : read;
      },
    }),
    ...(given.rate !== undefined && {
      rates: async (requests) =>
        requests.map(({ from, to, date }) =>
          given.rate ? { base: from, quote: to, rate: new Decimal(given.rate), date, source: "NBU" } : null,
        ),
    }),
  };
  let id = 0;
  await runParse({ newId: () => `id-${id++}`, now: () => AT }, tx, ports, HOUSEHOLD, {
    batchId: BATCH,
    batchFileId: FILE,
    parseId: PARSE,
  });
  if (!own.rowsSealed) throw new Error(`refused: ${own.refusalCode}`);
  const sealed = JSON.parse(new TextDecoder().decode(own.rowsSealed)) as SealedParse;
  const review = reviews.at(-1)!;
  return { parse: own, review, sealed, events: sealed.events.events, checks: review.checks };
}
type Parsed = Awaited<ReturnType<typeof parse>>;

const decided = (input: DecisionInput): Decided => ({
  slot: slotOf(input),
  fileId: FILE,
  decision: input as Decided["decision"],
  decidedBy: "member",
  decidedAt: AT,
});
const into = (account: string, accountId: string) =>
  decided({ kind: "file-account", fileId: FILE, account, action: "existing", accountId });
const looked = decided({ kind: "rows-reviewed", fileId: FILE });
const refusalOf = (file: Parsed, decisions: readonly Decided[], code: string) =>
  readiness([file.review], decisions).refusals.find((one) => one.code === code);

/** The rows each decided account takes, one part for an account, as the apply splits the plan. */
function taken(file: Parsed, decisions: readonly Decided[]) {
  const plan = readiness([file.review], decisions).files[0]!;
  const parts = plan.accounts ?? [{ key: undefined, accountId: MINE }];
  const events = eventsInAccountCurrency(file.events, file.review, decisions, file.sealed.analysis);
  return parts.map(({ key, accountId }) => {
    const part = fileRows(
      events,
      { ...plan, ...(key !== undefined && { accounts: [{ key, accountId }] }) },
      { accountCurrency: "EUR", checks: file.checks, accountId },
    );
    const amounts = part.rows.map((one) => one.amount.amount);
    return {
      accountId,
      rows: part.rows.map((one) => one.row),
      total: amounts.reduce((sum, one) => sum.plus(one), new Decimal(0)).toFixed(2),
      issues: part.issues,
    };
  });
}

describe("ENG-05@engine: the accounts of a file read by the new engine", () => {
  it("ENG-05@engine AC 15, FR 9, FR 12: two accounts are listed and «Застосувати» waits for each, the chosen one too", async () => {
    const file = await parse(two());
    expect(file.checks.accounts!.accounts).toMatchObject([
      { key: "a0", name: "Everyday", rowCount: 8, period: { from: "2026-05-13", to: "2026-05-20" } },
      { key: "a1", name: "Savings", rowCount: 8, period: { from: "2026-06-13", to: "2026-06-20" } },
    ]);
    expect(file.events.map((e) => e.account)).toEqual([...Array(8).fill("a0"), ...Array(8).fill("a1")]);
    expect(file.checks.bounds.closing).toBeNull();
    expect(refusalOf(file, [], "file-accounts")).toMatchObject({ files: [{ accounts: ["a0", "a1"] }] });
    // «Рахунки» asks whose each account is: the engine's own «owner» fields are not asked a second time.
    expect(file.checks.engine!.open.map((one) => one.field)).toEqual(["accounts-split"]);
    const one = refusalOf(file, [into("a0", MINE), looked], "file-accounts");
    expect(one).toMatchObject({ files: [{ accounts: ["a1"] }] });
    expect(readiness([file.review], [into("a0", MINE), looked]).ready).toBe(false);
  });

  it("ENG-05@engine AC 15, FR 12: two accounts in one CSV, which the old reading takes for one, never go into one in silence", async () => {
    const part = (iban: string, start: number, mm: string) => {
      let balance = start;
      return [
        `Account: ${iban}`,
        `Opening balance;;;${start / 100}`,
        "Date;Description;Amount;Balance",
        ...AMOUNTS.map((amount, at) => {
          balance += amount;
          return `${13 + at}.${mm}.2026;Shop ${mm}-${at};${amount / 100};${balance / 100}`;
        }),
      ];
    };
    const csv = new TextEncoder().encode(
      [
        ...part("UA213223130000026007233566001", 100000, "05"),
        "",
        ...part("UA903052992990004149123456789", 500000, "06"),
      ].join("\n"),
    );
    // The new engine asks of the column and the signs; with those answered it tells the two accounts apart.
    const file = await parse(csv, {
      answers: {
        tables: {
          "3": { roles: { amount: 2, balance: 3 }, direction: [{ field: "table", value: "as-marked" }] },
        },
      } as EngineAnswers,
    });
    expect(file.checks.accounts?.accounts.map((a) => a.rowCount)).toEqual([8, 8]);
    expect(refusalOf(file, [looked], "file-accounts")).toMatchObject({
      files: [{ accounts: ["a0", "a1"] }],
    });
  });

  it("IMP-15@engine AC 2, FR 2: whether the sheets are one account or two is asked, never split in silence", async () => {
    const file = await parse(two());
    const all = [into("a0", MINE), into("a1", CASH), looked];
    expect(readiness([file.review], all).ready).toBe(false);
    expect(refusalOf(file, all, "engine-fields")).toMatchObject({
      files: [{ fields: [{ field: "accounts-split" }] }],
    });
  });

  it.each([
    ["bound to the chosen account", MINE],
    ["with no account chosen", null],
  ])(
    "ENG-05@engine AC 14, FR 12: each operation goes to its own account exactly once, a file %s",
    async (_, accountId) => {
      const file = await parse(two(), {
        accountId,
        // With no account chosen the engine asks of each table whether it counts money or a debt.
        answers: {
          accounts: { split: "several" },
          ...(accountId === null && {
            tables: { "2": { moneyOrDebt: "money" }, "12": { moneyOrDebt: "money" } },
          }),
        } as EngineAnswers,
      });
      const all = [into("a0", MINE), into("a1", CASH), looked];
      expect(readiness([file.review], all).ready).toBe(true);
      const [mine, cash] = taken(file, all);
      expect(mine).toMatchObject({ accountId: MINE, total: "62.00", issues: [] });
      expect(cash).toMatchObject({ accountId: CASH, total: "62.00", issues: [] });
      expect(mine!.rows).toHaveLength(8);
      expect(new Set([...mine!.rows, ...cash!.rows]).size).toBe(16);
    },
  );

  it("ENG-05@engine AC 14, AC 15, FR 12: a skipped account gives no operation and none of its sums", async () => {
    const file = await parse(two(), { answers: owners(MINE, "skip") });
    expect(file.events.map((e) => e.description)).toEqual(AMOUNTS.map((_, at) => `May ${at}`));
    expect(file.checks.accounts).toBeUndefined();
    expect(file.checks.bounds).toMatchObject({ start: "2026-05-13", end: "2026-05-20", closing: "1062" });
    expect(file.parse.rowCount).toBe(8);
    expect(taken(file, [looked])).toMatchObject([{ total: "62.00", issues: [] }]);
    expect(taken(file, [looked])[0]!.rows).toHaveLength(8);
  });

  it("IMP-15@engine AC 1, ENG-05@engine AC 7, FR 9: joined sheets are one account, the summary sheet is skipped with why", async () => {
    const file = await parse(joinedMonths("Summary 26001234567890"));
    expect(file.events).toHaveLength(24);
    expect(file.checks.accounts).toBeUndefined();
    expect(file.checks.sheets).toEqual([
      { sheet: "May", reason: "continuation" },
      { sheet: "June", reason: "continuation" },
      { sheet: "Summary ...7890", reason: "no-transactions" },
    ]);
  });

  it("ENG-05@engine FR 6: a number that names an account is kept by its last 4 digits only", async () => {
    const [first, second] = ["UA213223130000026007233566001", "UA903052992990004149123456789"];
    const file = await parse(two(first.slice(0, 29), second.slice(0, 29)));
    expect(file.checks.accounts!.accounts.map((a) => a.name)).toEqual(["...6001", "...6789"]);
    // The old reading's sealed column examples are its own, unchanged here.
    const kept = JSON.stringify([file.checks, file.events, file.sealed.engine]);
    for (const iban of [first, second]) expect(kept).not.toContain(iban.slice(4, -4));
  });

  it("ENG-05@engine FR 10: a re-read keeps what was decided of an account that is still the same one", async () => {
    const file = await parse(two(), { accountId: null });
    const mine = into("a0", MINE);
    const noted = { ...mine, decision: { ...mine.decision, heldCurrency: "EUR" } } as Decided;
    const merged = decided({
      kind: "file-account",
      fileId: FILE,
      account: "a1",
      action: "merge",
      into: "a0",
    });
    const coin = decided({
      kind: "account-currency",
      fileId: FILE,
      account: "a1",
      currency: "EUR",
      multiCurrency: false,
    });
    const reread = (after: FileReview) =>
      carryReread(file.review, after, [file.review], [noted, merged, coin], file.events, new Set());
    const same = reread(file.review);
    expect(same.lost).toEqual([]);
    expect(same.carried).toEqual([noted, merged, coin]);

    // The block that took the key is another account: nothing decided of the first goes to it, nor is merged into it.
    const { accounts } = file.checks;
    const [first, second] = accounts!.accounts;
    const other = (one: object): FileReview => ({
      ...file.review,
      checks: {
        ...file.checks,
        accounts: { ...accounts!, accounts: [{ ...first!, ...one }, second!] },
      } as FileReview["checks"],
    });
    // Two nameless blocks of one period that changed places differ by their rows alone (numbered as the original view does).
    expect([first!.firstRow, second!.firstRow]).toEqual([2, 10]);
    const moved = [
      { name: "Travel" },
      { period: null },
      { currency: "USD" },
      { firstRow: second!.firstRow! },
    ];
    for (const one of moved) {
      const { carried, lost } = reread(other(one));
      expect(carried).toEqual([coin]);
      expect(countedByKind(lost)).toBe("file-account:2");
    }

    // One account before, several now: its own decision has no place, and that is told.
    const single = {
      ...file.review,
      checks: { ...file.checks, accounts: undefined },
    } as unknown as FileReview;
    const own = into("own", MINE);
    const now = carryReread(single, file.review, [single], [own], file.events, new Set());
    expect(countedByKind(now.lost)).toBe("file-account:1");
  });

  /** Two card statements on two sheets: the GBP purchase of the second prints no sum of the account. */
  const cards = () => {
    const sheet = (...rows: string[]) =>
      ["Date;Description;Original amount;Original currency;Billing amount", ...rows].map((l) => l.split(";"));
    return namedWorkbook([
      {
        name: "Everyday",
        rows: sheet("13.04.2026;a;-12,00;EUR;-12,00", "15.04.2026;b;-8,00;EUR;-8,00"),
      },
      {
        name: "Savings",
        rows: sheet(
          "13.05.2026;c;-12,00;EUR;-12,00",
          "14.05.2026;d;-12,00;GBP;",
          "15.05.2026;e;-7,00;EUR;-7,00",
        ),
      },
    ]);
  };
  const billed = {
    roles: { amount: 4, balance: null },
    currency: { kind: "one", code: "EUR" },
    direction: [{ field: "table", value: "as-marked" }],
  };
  const billedCards = (second: string) =>
    ({ ...owners(MINE, second), tables: { "1": billed, "4": billed } }) as EngineAnswers;
  const gbpRow = (file: Parsed) => file.events.find((e) => e.row === 5);
  const all = [into("a0", MINE), into("a1", CASH), looked];

  it("ENG-06@engine FR 9, ENG-05@engine FR 12: a sum calculated at the app's rate goes into its row's account", async () => {
    const file = await parse(cards(), { answers: billedCards(CASH), rate: "1.17" });
    expect(gbpRow(file)).toMatchObject({ account: "a1", legs: [{ amount: "-14.04" }] });
    expect(taken(file, all).map((part) => part.total)).toEqual(["-20.00", "-33.04"]);
  });

  it("ENG-05@engine AC 14: nor is a calculated sum of a skipped account taken", async () => {
    const file = await parse(cards(), { answers: billedCards("skip"), rate: "1.17" });
    expect(gbpRow(file)).toBeUndefined();
    expect(taken(file, [looked])).toMatchObject([{ total: "-20.00" }]);
  });

  it("ENG-06@engine edge case 13, ENG-05@engine FR 12: with no rate the row keeps its account, and a sum typed in the review is taken there", async () => {
    const file = await parse(cards(), { answers: billedCards(CASH), rate: null });
    expect(gbpRow(file)).toMatchObject({ account: "a1", legs: [] });
    const fields = { date: "2026-05-14", amount: "-14.00", currency: "EUR" };
    const sum = decided({
      kind: "row-fields",
      fileId: FILE,
      row: gbpRow(file)!.row,
      fields,
    } as DecisionInput);
    expect(taken(file, [...all, sum]).map((part) => part.total)).toEqual(["-20.00", "-33.00"]);
  });

  it("ENG-05@engine AC 14: with no rate the row of a skipped account stays out of the chosen one", async () => {
    const file = await parse(cards(), { answers: billedCards("skip"), rate: null });
    expect(gbpRow(file)).toBeUndefined();
    expect(taken(file, [looked])).toMatchObject([{ total: "-20.00" }]);
  });

  it("ENG-05@engine FR 12: off — a file with two accounts' sheets is read byte for byte the old way", async () => {
    const [absent, off] = [await parse(two(), { flag: "absent" }), await parse(two(), { flag: false })];
    expect(off.sealed).toEqual(absent.sealed);
    expect(off.review).toEqual(absent.review);
    expect(off.sealed.engine).toBeUndefined();
  });
});

describe("IMP-15@main-flows FR 4: too many accounts of the new reading", () => {
  it("IMP-15@main-flows FR 4: the file is refused before any of them is made", async () => {
    let named = 0;
    const many = (reading: EngineReading): EngineReading => ({
      ...reading,
      blocks: Array.from({ length: 201 }, (_, id) => ({
        ...reading.blocks[0]!,
        id,
        get name() {
          named += 1;
          return null;
        },
      })),
    });
    await expect(parse(await two(), { read: many })).rejects.toThrow("refused: TOO_MANY_ACCOUNTS");
    expect(named).toBe(0);
  });
});

// Every parse starts the isolated reader, and a case reads its file several times.
describe("ENG-08@engine FR 16: no return to the old reading", { timeout: 30_000 }, () => {
  const MOVES = ["-10.00", "-5.00", "100.00", "-20.00", "-7.00", "15.00", "-3.00", "-8.00"];
  const ROWS = [2, 3, 4, 5, 6, 7, 8, 9];
  const table = (header: string, cells: (move: string, at: number) => readonly string[]) =>
    new TextEncoder().encode(
      [
        header,
        ...MOVES.map((move, at) => [`${13 + at}.05.2026`, `Shop ${at}`, ...cells(move, at)].join(";")),
      ].join("\n"),
    );
  /** Money out and money in of one account in two columns. */
  const sides = (header: string) =>
    table(header, (move) => (move.startsWith("-") ? [move.slice(1), ""] : ["", move]));
  /** One running balance from 1000.00, and `of` naming the account of each row. */
  const named = (heading: string, of: readonly [string, string]) => {
    let balance = 100000;
    return table(`Date;Description;${heading};Amount;Balance`, (move, at) => {
      balance += Number(move.replace(".", ""));
      return [of[at % 2]!, move, (balance / 100).toFixed(2)];
    });
  };
  /** How many accounts the previous engine names: what the same parse step gives with the flag off. */
  const oldAccounts = async (bytes: Uint8Array) =>
    (await parse(bytes, { flag: false })).checks.accounts?.accounts.length;
  const fields = (file: Parsed) => file.checks.engine!.open.map((one) => one.field);
  const sums = (file: Parsed) => file.events.map((e) => e.legs[0]?.amount ?? null);

  /** The card's questions answered one after another by the first variant of each. */
  async function answered(bytes: Uint8Array) {
    let answers: EngineAnswers = {};
    let reading: EngineReading | undefined;
    const asked: string[] = [];
    for (;;) {
      const file = await parse(bytes, { answers, read: (one) => (reading = one) });
      const next = reading!.open.find(
        (one) => one.blocks && one.variants.length > 0 && !asked.includes(one.field),
      );
      if (!next) return { file, asked };
      asked.push(next.field);
      const more = next.variants[0]!.answers;
      answers = {
        ...answers,
        ...more,
        tables: { ...answers.tables, ...more.tables },
        accounts: { ...answers.accounts, ...more.accounts },
      };
    }
  }

  it.each([
    ["a column of account names", named("Wallet", ["Main", "Savings"])],
    ["two cards in one table", named("Card", ["5168 **** **** 0042", "4149 **** **** 0043"])],
  ])("ENG-08@engine AC 20: %s — the new reading asks one account or several", async (_, bytes) => {
    expect(await oldAccounts(bytes)).toBe(2);
    const first = await parse(bytes);
    expect(sums(first)).toEqual(MOVES.map((move) => new Decimal(move).toString()));
    expect(first.events.every((e) => e.account === undefined)).toBe(true);
    expect(first.checks.accounts).toBeUndefined();
    expect(fields(first)).toContain("accounts-split");
    expect(readiness([first.review], [looked]).ready).toBe(false);

    const several = await parse(bytes, { answers: { accounts: { split: "several" } } });
    expect(several.events.map((e) => [e.row, e.account])).toEqual(
      ROWS.map((row) => [row, row % 2 === 0 ? "a0" : "a1"]),
    );
    expect(readiness([several.review], [looked]).ready).toBe(false);
    const decisions = [into("a0", MINE), into("a1", CASH), looked];
    expect(readiness([several.review], decisions).ready).toBe(true);
    expect(taken(several, decisions)).toEqual([
      { accountId: MINE, rows: [2, 4, 6, 8], total: "80.00", issues: [] },
      { accountId: CASH, rows: [3, 5, 7, 9], total: "-18.00", issues: [] },
    ]);

    const one = await parse(bytes, { answers: { accounts: { split: "one" } } });
    expect(one.checks.accounts).toBeUndefined();
    expect(readiness([one.review], [looked]).ready).toBe(true);
    expect(taken(one, [looked])).toEqual([{ accountId: MINE, rows: ROWS, total: "62.00", issues: [] }]);
  });

  it("ENG-08@engine AC 20: the account question answered first still leaves «Застосувати» waiting for the sum", async () => {
    const bytes = table("Date;Description;Wallet;Amount;Fee total", (move, at) => [
      at % 2 === 0 ? "Main" : "Savings",
      move,
      "1.00",
    ]);
    const first = await parse(bytes);
    expect(fields(first)).toEqual(expect.arrayContaining(["amount", "accounts-split"]));
    for (const split of ["one", "several"] as const) {
      const early = await parse(bytes, { answers: { accounts: { split } } });
      expect(fields(early)).toContain("amount");
      expect(fields(early)).not.toContain("accounts-split");
      expect(sums(early)).toEqual(ROWS.map(() => null));
      expect(readiness([early.review], [looked]).ready).toBe(false);
    }
  });

  it("ENG-08@engine AC 20: a wide table — nothing is ready before the answers, no row is lost after them", async () => {
    const bytes = table("Date;Text;Cash;Card", (move, at) => (at % 2 === 0 ? [move, ""] : ["", move]));
    expect(await oldAccounts(bytes)).toBe(2);
    const first = await parse(bytes);
    expect(first.events.map((e) => e.row)).toEqual(ROWS);
    expect(sums(first)).toEqual(ROWS.map(() => null));
    // The columns name accounts: that is asked beside the sum, on the first card.
    expect(fields(first)).toEqual(["amount", "accounts-split", "owner"]);
    expect(readiness([first.review], [looked]).ready).toBe(false);

    const { file, asked } = await answered(bytes);
    expect(asked).toEqual(["amount", "direction", "accounts-split"]);
    expect(file.checks.accounts).toBeUndefined();
    // Each row is an operation or a line the card lists as not read: the sums of one column are not taken.
    expect(file.events.map((e) => e.row)).toEqual(ROWS);
    const unread = file.events.filter((e) => e.legs.length === 0).map((e) => e.row);
    expect(unread).toHaveLength(4);
    expect(file.checks.engine!.review!.rows).toEqual(unread);
  });

  it("ENG-08@engine AC 20: a wide table with sums in both columns of a row — a look at the named rows is required", async () => {
    const bytes = new TextEncoder().encode(
      [
        "Date;Text;Cash;Card",
        "13.05.2026;Shop 0;-10.00;-1.00",
        "14.05.2026;Shop 1;-20.00;-2.00",
        "15.05.2026;Shop 2;-30.00;-3.00",
        "16.05.2026;Shop 3;100.00;4.00",
      ].join("\n"),
    );
    let reading: EngineReading | undefined;
    const early = { accounts: { split: "one" } } as EngineAnswers;
    const first = await parse(bytes, { answers: early, read: (one) => (reading = one) });
    expect(readiness([first.review], [looked]).ready).toBe(false);
    const sum = reading!.open.find((one) => one.field === "amount")!.variants[0]!.answers;
    const file = await parse(bytes, { answers: { ...early, ...sum } });
    expect(sums(file)).toEqual(["-10", "-20", "-30", "100"]);
    expect(file.checks.engine!.open).toEqual([]);
    expect(file.checks.engine!.review).toEqual({ reason: "unrecognised", rows: [2, 3, 4, 5] });
    expect(readiness([file.review], []).ready).toBe(false);
    expect(readiness([file.review], [looked]).ready).toBe(true);
    expect(taken(file, [looked])).toEqual([
      { accountId: MINE, rows: [2, 3, 4, 5], total: "40.00", issues: [] },
    ]);
  });

  it.each(["Date;Text;Dare;Avere", "Date;Text;Ut fra konto;Inn på konto"])(
    "ENG-08@engine AC 20: %s, taken for accounts by the old reading — one account and no account question",
    async (header) => {
      const bytes = sides(header);
      expect(await oldAccounts(bytes)).toBe(2);
      const first = await parse(bytes);
      expect(sums(first)).toEqual(ROWS.map(() => null));
      expect(readiness([first.review], [looked]).ready).toBe(false);

      const { file, asked } = await answered(bytes);
      // ENG-06@engine FR 11: a pair whose headers name the sides is taken with its direction in one answer.
      expect(asked).toEqual(["amount"]);
      expect(file.checks.accounts).toBeUndefined();
      expect(file.events.map((e) => e.row)).toEqual(ROWS);
      expect(file.events.every((e) => e.account === undefined && e.legs.length === 1)).toBe(true);
    },
  );
});
