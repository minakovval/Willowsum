/**
 * The measurement itself (NFR-04@accounts AC 1, FR 4): an empty PostgreSQL database gets the schema, the real API
 * process (`src/main.ts --role api`, synthetic providers) is started on it, a synthetic user signs up over HTTP, the
 * synthetic generators fill that user's space, and every scenario is sent as sequential HTTP requests. Nothing but
 * synthetic data; the database must be empty and local.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FULL_PROFILE,
  generate,
  loadModuleGenerators,
  PERF_CURRENCIES,
  spreadOverCurrencies,
} from "@willowsum/synthetic";
import pg from "pg";
// @ts-expect-error -- the one source of the API latency SLOs is a plain module without types.
import { SLOS } from "../../../../tools/observability/definitions.mjs";
import { SYNTHETIC_CAPTCHA_PASS } from "../../src/platform/adapters/captcha/index.ts";
import { FLAGS } from "../../src/modules/feature-flags/index.ts";
import {
  bootstrapDatabase,
  enableContextLogin,
  enableModuleLogin,
  enableProbeLogin,
  migrate,
} from "../../src/platform/db/migrate.ts";
import type { SchemaExemptions } from "../../src/platform/db/schema-rules.ts";
import { topologicalOrder, type ModuleRules } from "../../src/platform/modules/rules.ts";
import { fileKeyManagement } from "../../src/platform/adapters/kms/key-file.ts";
import {
  assertLocalServer,
  DEV_DATABASE,
  releaseFlagKeys,
  requiredOperationalFlagKeys,
  roleEnv,
} from "./local-dev.ts";
import {
  summarise,
  type Kind,
  type Report,
  type Sample,
  type Statement,
  type Thresholds,
} from "./perf-report.ts";

const apiDir = fileURLToPath(new URL("../..", import.meta.url));
const modulesDir = path.join(apiDir, "src/modules");
const slo = (id: string) => (SLOS as { id: string; thresholdS?: number }[]).find((s) => s.id === id)!;

/** FR 1 from the SLOs of ARC-09 (one source); FR 2's 500 ms page has no SLO and is stated here. */
export const THRESHOLDS: Thresholds = {
  read: slo("api-read-latency").thresholdS! * 1000,
  "list-page": 500,
  write: slo("api-write-latency").thresholdS! * 1000,
};

/** The generators' tables of the set (the balance cache is rebuilt from the journal after the load). */
const TABLES = [
  "accounts.accounts",
  "accounts.account_owners",
  "accounts.subaccounts",
  "ledger.accounts",
  "ledger.entries",
  "ledger.postings",
  "transactions.transactions",
];
const WEB = "http://localhost:5173";

export interface Options {
  /** A superuser URL of an empty database on this machine. */
  readonly databaseUrl: string;
  readonly runs: number;
  readonly warmup: number;
  readonly label: string;
  /** Rows per table instead of the full profile (tests). */
  readonly counts?: Readonly<Record<string, number>>;
  readonly log?: (line: string) => void;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function prepare(owner: pg.Client, modules: readonly string[], password: string): Promise<void> {
  const used = await owner.query("SELECT to_regnamespace('identity') IS NOT NULL AS used");
  if (used.rows[0].used)
    throw new Error("The database is not empty: the measurement needs a new, empty one.");
  // The run sets the passwords of the cluster-wide module roles: never under an application that is using them.
  const busy = await owner.query(
    "SELECT 1 FROM pg_stat_activity WHERE starts_with(usename, 'ws_mod_') AND datname <> current_database() LIMIT 1",
  );
  if (busy.rows.length > 0)
    throw new Error(
      "An application is connected to this PostgreSQL: the measurement needs a server of its own.",
    );
  // An idle or stopped application has no connection: its database shows by the objects the module roles own.
  const lived = await owner.query(
    `SELECT 1 FROM pg_shdepend s JOIN pg_database d ON d.oid = s.dbid JOIN pg_roles r ON r.oid = s.refobjid
      WHERE s.refclassid = 'pg_authid'::regclass AND starts_with(r.rolname, 'ws_mod_')
        AND d.datname <> current_database() AND d.datname !~ '^ws_(it|t)_' AND d.datname <> $1 LIMIT 1`,
    [DEV_DATABASE],
  );
  if (lived.rows.length > 0)
    throw new Error(
      "This PostgreSQL holds an application's database: the measurement needs a server of its own.",
    );
  await bootstrapDatabase(owner);
  await migrate(owner, {
    modules: [...modules],
    modulesDir,
    exemptions: JSON.parse(
      readFileSync(path.join(apiDir, "schema-exemptions.json"), "utf8"),
    ) as SchemaExemptions,
  });
  for (const module of modules) await enableModuleLogin(owner, module, password);
  await enableContextLogin(owner, password);
  await enableProbeLogin(owner, password);
  for (const key of [...releaseFlagKeys(FLAGS), ...requiredOperationalFlagKeys(FLAGS)])
    await owner.query(
      `INSERT INTO feature_flags.flags (key, stage, percent, fully_enabled_at) VALUES ($1, 'all', 100, now())
       ON CONFLICT (key) DO UPDATE SET stage = 'all', percent = 100, fully_enabled_at = now()`,
      [key],
    );
}

/** The generators' rows for the signed-up space, spread over three currencies, plus daily synthetic rates. */
async function seed(owner: pg.Client, householdId: string, counts: Options["counts"]): Promise<void> {
  const tables = (await loadModuleGenerators(modulesDir)).filter((t) => TABLES.includes(t.table));
  const spread = spreadOverCurrencies();
  let table = "";
  let rows: object[] = [];
  const flush = async () => {
    if (rows.length === 0) return;
    const columns = Object.keys(rows[0]!)
      .map((c) => owner.escapeIdentifier(c))
      .join(", ");
    await owner.query(
      `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM json_populate_recordset(null::${table}, $1)`,
      [JSON.stringify(rows)],
    );
    rows = [];
  };
  await owner.query("BEGIN");
  for (const next of generate({ seed: "willowsum", households: 1, tables, counts: counts ?? FULL_PROFILE })) {
    if (next.table !== table || rows.length === 5000) await flush();
    table = next.table;
    rows.push({ ...spread(table, next.row), household_id: householdId });
  }
  await flush();
  await owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
     SELECT d::date, c.currency, c.base + (extract(doy FROM d) % 7) / 10.0, 'NBU', now()
       FROM generate_series(DATE '2023-10-01', current_date, interval '1 day') d,
            (VALUES ('EUR', 45.0), ('USD', 41.0)) AS c(currency, base)`,
  );
  await owner.query(
    `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at)
     SELECT d::date, 'USD', 1.08 + (extract(doy FROM d) % 5) / 100.0, 'ECB', now()
       FROM generate_series(DATE '2023-10-01', current_date, interval '1 day') d`,
  );
  await owner.query("COMMIT");
}

const MIN_RUNS = 20;
const SCENARIO_BUDGET_MS = 180_000;
/** Below the shortest idle limit a space may set (5 min). */
const SIGN_IN_AGAIN_MS = 4 * 60_000;

interface Api {
  readonly child: ChildProcess;
  send(method: string, url: string, body?: unknown): Promise<Sample & { json: unknown; cookie?: string }>;
}

async function startApi(env: Record<string, string>, port: number): Promise<Api> {
  const probe = fileURLToPath(new URL("./query-probe.ts", import.meta.url));
  const child = spawn(
    process.execPath,
    ["--import", probe, path.join(apiDir, "src/main.ts"), "--role", "api"],
    {
      cwd: apiDir,
      env: { ...env, WS_PERF_PROBE: "on" },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    },
  );
  let stderr = "";
  child.stderr!.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const ready = await fetch(`${base}/health/ready`).then(
      (r) => r.status === 200,
      () => false,
    );
    if (ready) break;
    if (i > 200 || child.exitCode !== null) {
      child.kill();
      throw new Error(`The API did not become ready:\n${stderr}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const statements = () =>
    new Promise<Statement[]>((resolve) => {
      child.once("message", (m) => resolve(m as Statement[]));
      child.send("drain");
    });
  let cookie = "";
  return {
    child,
    async send(method, url, body) {
      await statements(); // what ran in the background since the last request is not this request's
      const started = performance.now();
      const res = await fetch(`${base}${url}`, {
        method,
        headers: {
          origin: WEB,
          ...(cookie ? { cookie } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      const ms = performance.now() - started;
      const set = res.headers.getSetCookie()[0]?.split(";")[0];
      if (set) cookie = set;
      const json = (text ? JSON.parse(text) : null) as { items?: unknown[] } | null;
      return {
        ms,
        status: res.status,
        statements: await statements(),
        json,
        ...(Array.isArray(json?.items) ? { items: json.items.length } : {}),
      };
    },
  };
}

/**
 * Sign-up, the confirmation link from the synthetic mail sink, sign-in: the session cookie stays in `api`. Returns the
 * sign-in: API requests never extend a session's idle limit (NFR-01 FR 11), so a long run signs in again.
 */
async function signUp(api: Api, sink: string): Promise<() => Promise<void>> {
  const email = "nfr04-load@example.com";
  const password = randomBytes(18).toString("base64url");
  const captchaToken = SYNTHETIC_CAPTCHA_PASS;
  const expect = async (url: string, body: object) => {
    const res = await api.send("POST", url, body);
    if (res.status !== 200) throw new Error(`POST ${url}: ${res.status}`);
  };
  await expect("/v1/registrations", { name: "Synthetic Load", email, password, captchaToken });
  const letter = (JSON.parse(readFileSync(sink, "utf8").trim().split("\n").at(-1)!) as { text: string }).text;
  const token = /[=/]([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(letter)?.[1];
  if (!token) throw new Error("No confirmation link in the synthetic letter");
  await expect("/v1/email-confirmations", { token });
  const signIn = () => expect("/v1/sessions", { email, password, captchaToken });
  await signIn();
  return signIn;
}

interface Scenario {
  readonly name: string;
  readonly kind: Kind;
  readonly method?: string;
  /** The request of run `i`; `request` in the report is that of run 0 with ids replaced. */
  readonly url: (i: number) => string;
  readonly body?: (i: number) => unknown;
}

/** Pages of 50 (first, middle, last) with filters, the account and card screens, summaries, heavy reads, writes. */
function scenarios(accountId: string, transactions: number, created: string[]): Scenario[] {
  const last = Math.max(1, Math.ceil(transactions / 50));
  const list = (name: string, query: string): Scenario => ({
    name,
    kind: "list-page",
    url: () => `/v1/transactions?pageSize=50${query}`,
  });
  const read = (name: string, url: string): Scenario => ({ name, kind: "read", url: () => url });
  const write = (name: string, method: string, url: Scenario["url"], body: Scenario["body"]): Scenario => ({
    name,
    kind: "write",
    method,
    url,
    ...(body ? { body } : {}),
  });
  const dates = "&filter=date.gte:2025-01-01&filter=date.lte:2025-12-31";
  return [
    list("list-page-first", ""),
    list("list-page-middle", `&page=${Math.ceil(last / 2)}`),
    list("list-page-deep", `&page=${last}`),
    list("list-filter-period", dates),
    list("list-filter-account-expenses", `&filter=accountId.eq:${accountId}&filter=type.eq:out`),
    list(
      "list-filter-amount-search",
      `&filter=amount.gte:100&filter=search.has:${encodeURIComponent("контрагент 42")}`,
    ),
    list("list-filter-period-middle", `${dates}&page=${Math.ceil(last / 6)}`),
    list("list-sort-base-amount", "&sort=-baseAmount"),
    read("accounts", "/v1/accounts"),
    read("accounts-summary-net-worth", "/v1/accounts/summary"),
    read("account-card", `/v1/accounts/${accountId}`),
    read("account-balance-history", `/v1/accounts/${accountId}/balance-history`),
    read("debts-cards-loans", "/v1/debts"),
    read("cashflow-year", "/v1/cashflow?type=year&period=2025"),
    write(
      "transaction-create",
      "POST",
      () => "/v1/transactions",
      (i) => ({
        accountId,
        amount: { amount: `-${1 + (i % 90)}.25`, currency: "EUR" },
        date: "2026-10-20",
        counterparty: "Синтетичний контрагент 1",
      }),
    ),
    write(
      "transaction-update",
      "PATCH",
      (i) => `/v1/transactions/${created[i % created.length]}`,
      (i) => ({
        counterparty: `Синтетичний контрагент ${2 + (i % 5)}`,
      }),
    ),
  ];
}

export async function measure(options: Options): Promise<Report> {
  assertLocalServer(options.databaseUrl);
  const log = options.log ?? (() => undefined);
  const startedAt = new Date().toISOString();
  const modules = topologicalOrder(
    JSON.parse(readFileSync(path.join(apiDir, "module-rules.json"), "utf8")) as ModuleRules,
  );
  const dir = mkdtempSync(path.join(os.tmpdir(), "ws-perf-"));
  const owner = new pg.Client({ connectionString: options.databaseUrl });
  let api: Api | undefined;
  try {
    await owner.connect();
    const password = randomBytes(24).toString("hex");
    await prepare(owner, modules, password);
    const port = await freePort();
    const sink = path.join(dir, "mail.jsonl");
    // Role processes never make a key file (NFR-01); this throwaway run makes its own.
    fileKeyManagement({ file: path.join(dir, "master.key") });
    const env = {
      ...roleEnv({
        port,
        webOrigin: WEB,
        databaseUrl: options.databaseUrl,
        password,
        modules,
        path: process.env["PATH"] ?? "",
        files: { kind: "directory", dir: path.join(dir, "files") },
        fileLinkKey: randomBytes(32).toString("base64"),
        kmsKeyFile: path.join(dir, "master.key"),
        mailSink: sink,
      }),
      WS_REAL_DATA: "false",
      WS_RATE_LIMITS: "off-load-test",
    };
    api = await startApi(env, port);
    const signIn = await signUp(api, sink);
    const me = await api.send("GET", "/v1/session");
    if (me.status !== 200) throw new Error(`No session: ${me.status}`);
    const householdId = (
      await owner.query<{ household_id: string }>("SELECT household_id FROM household.households")
    ).rows[0]!.household_id;
    log("seeding");
    await seed(owner, householdId, options.counts);
    execFileSync(
      process.execPath,
      [path.join(apiDir, "scripts/ledger-balances.ts"), "rebuild", householdId],
      {
        cwd: apiDir,
        env,
      },
    );
    await owner.query("ANALYZE");
    const count = async (from: string) =>
      (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`)).rows[0]!.n;
    const dataSet = {
      транзакцій: await count("transactions.transactions"),
      рахунків: await count("accounts.accounts"),
      проводок: await count("ledger.postings"),
      валюти: PERF_CURRENCIES.join(", "),
      "період транзакцій": "3 роки",
    };
    const accountId = (
      await owner.query<{ account_id: string }>(
        `SELECT account_id FROM accounts.subaccounts WHERE currency = 'EUR' AND account_id IN
           (SELECT account_id FROM transactions.transactions) ORDER BY account_id LIMIT 1`,
      )
    ).rows[0]!.account_id;
    const loadBefore = os.loadavg();
    const created: string[] = [];
    const results = [];
    for (const s of scenarios(accountId, dataSet.транзакцій, created)) {
      const samples: Sample[] = [];
      const method = s.method ?? "GET";
      let signedIn = 0;
      const started = Date.now();
      for (let i = -options.warmup; i < options.runs; i++) {
        // A scenario of seconds per request stops after its time budget; the report says how many runs it has.
        if (i >= MIN_RUNS && Date.now() - started > SCENARIO_BUDGET_MS) break;
        if (Date.now() - signedIn > SIGN_IN_AGAIN_MS) {
          await signIn();
          signedIn = Date.now();
        }
        const n = i + options.warmup;
        const res = await api.send(method, s.url(n), s.body?.(n));
        const id = (res.json as { id?: string } | null)?.id;
        if (s.name === "transaction-create" && id) created.push(id);
        if (i >= 0) samples.push(res);
      }
      const request = `${method} ${s.url(0).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "{id}")}`;
      const result = summarise({ name: s.name, kind: s.kind, request }, samples, THRESHOLDS);
      log(`${s.name}: p95 ${result.p95} ms, ${result.queries.median} statements, ${result.errors} errors`);
      results.push(result);
    }
    const settings = await owner.query<{ name: string; value: string }>(
      `SELECT name, current_setting(name) AS value FROM unnest($1::text[]) AS name`,
      [
        [
          "server_version",
          "shared_buffers",
          "work_mem",
          "effective_cache_size",
          "max_connections",
          "random_page_cost",
          "jit",
          "fsync",
          "synchronous_commit",
          "max_parallel_workers_per_gather",
        ],
      ],
    );
    const fixed = (load: number[]) => load.map((l) => l.toFixed(1)).join(" / ");
    return {
      label: options.label,
      startedAt,
      commit: execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: apiDir }).toString().trim(),
      environment: {
        CPU: `${os.cpus().length} × ${os.cpus()[0]?.model ?? "?"} (${os.arch()})`,
        RAM: `${Math.round(os.totalmem() / 2 ** 30)} ГБ`,
        ОС: `${os.type()} ${os.release()}`,
        "Node.js": process.version,
        ...Object.fromEntries(settings.rows.map((r) => [`PostgreSQL ${r.name}`, r.value])),
        "load average до (1/5/15 хв)": fixed(loadBefore),
        "load average після": fixed(os.loadavg()),
        "прогрів / прогонів на сценарій": `${options.warmup} / ${options.runs}`,
      },
      differencesFromProduction: [
        "Production (infra/): один сервер Oracle Always Free A1 (квота 4 OCPU / 24 ГБ, arm64), PostgreSQL 16 на тому ж сервері з проксі й застосунком.",
        "API тут — один процес `node src/main.ts --role api` з репозиторію, без образу контейнера, проксі Caddy, TLS і мережевої затримки.",
        "Постачальники синтетичні, телеметрія тестова, ліміти частоти вимкнені; воркер і планувальник не працюють.",
        "Запити йдуть по одному: одночасне навантаження (ARC-10 FR 1) не вимірюється.",
        `Сценарій зупиняється через ${SCENARIO_BUDGET_MS / 1000} с, щойно є ${MIN_RUNS} прогонів (колонка «Прогонів»).`,
        "Час містить роботу самого лічильника SQL: десятки тисяч запитів на один виклик API додають до секунди.",
        "Один простір у базі: інші простори не займають таблиць і кешу.",
      ],
      dataSet,
      scenarios: results,
    };
  } finally {
    api?.child.kill("SIGTERM");
    await owner.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}
