import { z } from "zod";
import { PROVIDER_MODES, type ProviderMode } from "../adapters/port.ts";
import { LOCAL_ALLOWED_ORIGINS, parseAllowedOrigins } from "../http/origin.ts";
import {
  DEFAULT_CONNECTION_BUDGET,
  DEFAULT_CONNECTION_BUDGET_BY_ROLE,
  DEFAULT_CONNECTION_TIMEOUT_MS,
  JOB_CONNECTIONS,
} from "../db/connection-budget.ts";
import { DEFAULT_CONCURRENCY } from "../queue/worker.ts";
import { schemaName } from "../modules/rules.ts";
import { TELEMETRY_MODES, type TelemetryMode } from "../telemetry/modes.ts";
import { buildInfo, COMMIT_PATTERN, VERSION_PATTERN, type BuildInfo } from "./build-info.ts";
import {
  ERASURE_LOG_BUCKET_PATTERN,
  ERASURE_LOG_NAMESPACE_PATTERN,
  ERASURE_LOG_REGION_PATTERN,
} from "../adapters/erasure-log/index.ts";

/**
 * Process configuration (ARC-02 FR 3, CICD-12 FR 3): only environment variables (secrets are injected
 * into the environment by the pipeline from the secrets store), checked by a schema at start. With a
 * missing or invalid variable the process does not start, and the error names the variable — never its
 * value.
 */
export const ROLES = ["api", "worker", "scheduler"] as const;
export type Role = (typeof ROLES)[number];

export interface Config {
  readonly role: Role;
  /** HTTP port: the API itself for `api`, the health probes for every role. */
  readonly port: number;
  /**
   * Address the HTTP server listens on: every interface (`0.0.0.0`, containers) or only this machine
   * (`127.0.0.1`, `pnpm local:dev`: another program on the same port of another address is not reached instead).
   */
  readonly host: (typeof LISTEN_HOSTS)[number];
  readonly shutdownTimeoutMs: number;
  /**
   * Version and commit of this build (`WS_VERSION`, `WS_COMMIT`, injected by the build; empty or unset: the root
   * package.json's version and «dev»), served by `/health/live` (build-info.ts).
   */
  readonly build: BuildInfo;
  /** Source of the plan matrix (plan-catalog); PoC: every feature enabled (П-24). */
  readonly planEntitlements: (typeof PLAN_ENTITLEMENT_SOURCES)[number];
  /**
   * Which implementation of every provider port runs (ARC-05 FR 2, ADR-0005): `test` (synthetic, no network;
   * the default, so local development and CI never reach a provider) or `live` (deployed environments).
   */
  readonly providerMode: ProviderMode;
  /**
   * Telemetry (ARC-09, ADR-0006): `test` (the default, local development and CI — kept in memory, nothing
   * leaves the process), `otlp` (export over OTLP/HTTP to the endpoint; from MVP) or `off` (no export:
   * structured log lines on standard output, trace ids still made; the PoC in production, owner's decision of
   * 2026-11-12). Replacing the service or turning export on is a change of these variables only.
   */
  readonly telemetry: {
    readonly mode: TelemetryMode;
    /** `deployment.environment.name` of every signal (`local`, `ci`, `staging`, `production`). */
    readonly environment: string;
    /** Only with mode `otlp`. */
    readonly otlp?: {
      /** Base URL; signals go to `<endpoint>/v1/traces`, `/v1/metrics`, `/v1/logs`. */
      readonly endpoint: string;
      /** Value of the `Authorization` header (secret). */
      readonly authorization: string;
    };
  };
  /**
   * Staging or production (`WS_TELEMETRY_ENVIRONMENT`): served over HTTPS only, so HSTS is sent and session
   * cookies are `__Secure-` (NFR-14, NFR-15 FR 5).
   */
  readonly deployed: boolean;
  /** HTTP protections of the API (NFR-14, NFR-15 FR 5; ADR-0007). */
  readonly http: {
    /** Proxies in front of the API whose forwarded headers are trusted (`WS_TRUSTED_PROXY_HOPS`, default 0). */
    readonly trustedProxyHops: number;
    /** `on` (default everywhere) or `off-load-test` (a load test only; refused in production). */
    readonly rateLimits: (typeof RATE_LIMIT_MODES)[number];
    /** Origins whose pages may send write requests (`WS_ALLOWED_ORIGINS`; default below in loadConfig). */
    readonly allowedOrigins: ReadonlySet<string>;
    /**
     * The Cloudflare Access check (C9b; `WS_ACCESS_CHECK=on`): requests need a valid `Cf-Access-Jwt-Assertion`.
     * Undefined (the default): off, as long as Access is not in front of the app.
     */
    readonly access?: { readonly teamDomain: string; readonly audience: string };
  };
  /**
   * Sign-up and sign-in (ACC-01, ADR-0009). In staging and production the api role starts only with the live
   * CAPTCHA and mail adapters configured (ACC-01 FR 12: no server without CAPTCHA on a public environment).
   */
  readonly identity: {
    /** The web app's origin, for links in letters (`WS_WEB_ORIGIN`; locally the Vite dev server). */
    readonly webOrigin: string;
    /** Secret key of the CAPTCHA site (`WS_CAPTCHA_SECRET`); with `WS_PROVIDER_MODE=live`. */
    readonly captchaSecret?: string;
    /** The mail API key and sender (`WS_MAIL_API_KEY`, `WS_MAIL_FROM`); with `WS_PROVIDER_MODE=live`. */
    readonly mail?: { readonly apiKey: string; readonly from: string };
    /**
     * The family's addresses that may sign up (`WS_SIGNUP_ALLOWLIST`, from the secret store; ACC-01 FR 16), trimmed
     * and lower case. Required for the api role in staging and production; not set locally and in CI, where every
     * address may sign up. Personal data: never logged.
     */
    readonly signUpAllowlist?: ReadonlySet<string>;
    /**
     * The evaluator's mail sink (`WS_EVALUATOR_MAIL_SINK`, set only by `pnpm evaluator` through `pnpm local:dev`):
     * the synthetic mail adapter also appends letters to `@example.com` personas to this file. Only with
     * `WS_PROVIDER_MODE=test` outside staging and production; elsewhere the configuration is refused.
     */
    readonly mailSink?: string;
  };
  /**
   * Alerts of the app itself (CICD-07 FR 6; owner decision 2026-11-12: PoC alerts are letters from the app's mail
   * adapter). `email` — the product owner's address (`WS_ALERT_EMAIL`); a deployed scheduler without it logs
   * `alerts.recipient_missing` at error level. Personal data: never logged.
   */
  readonly alerts: { readonly email?: string };
  /** The switch of the market price feed (`WS_MARKET_PRICE_FEED=on`; INV-02@accounts FR 7). */
  readonly marketPriceFeed: boolean;
  /**
   * Stored files (ARC-06 FR 4, NFR-01 FR 4; IMP-01): the S3-compatible storage (`WS_S3_ENDPOINT`, `WS_S3_REGION`,
   * `WS_S3_BUCKET`, `WS_S3_ACCESS_KEY_ID`, `WS_S3_SECRET_ACCESS_KEY` — all or none) and the key of signed links
   * (`WS_FILE_LINK_KEY`, base64 of ≥ 32 bytes, from the secret store). In staging and production without both, no file
   * is served or stored (main.ts wires no storage: the import routes answer 500); locally and in CI without them the
   * files stay in the process's memory under a key drawn at start. Secrets: never logged.
   */
  readonly files: {
    readonly s3?: {
      readonly endpoint: string;
      readonly region: string;
      readonly bucket: string;
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
    };
    readonly linkKey?: Buffer;
    /**
     * `WS_UPLOAD_MEMORY_MIB` (IMP-19 follow-up #1627): the memory all statement uploads of the process hold together,
     * in MiB (files up to 100 MiB are held in memory while read and stored); an upload past it gets 429 with
     * `Retry-After`. At least 100, at most 8192; unset: 512.
     */
    readonly uploadMemoryMib?: number;
    /**
     * Local only (`pnpm local:dev` without the S3 of `pnpm local:up`): the directory the api, worker and scheduler
     * processes share for the objects (`WS_FILES_DIR`, an absolute path). Refused in staging and production and
     * together with the S3 settings.
     */
    readonly dir?: string;
    /**
     * The virus check of uploads (BUD-13@import FR 4, IMP-19@import FR 6): clamd (`WS_CLAMD_ADDRESS`, `host:port` or a
     * Unix socket path). Locally only, `WS_FILE_SCANNER=test` asks for the test checker (EICAR only; synthetic files).
     * With neither, every upload is refused: a file that was not checked is never stored.
     */
    readonly clamdAddress?: string;
    readonly testScanner?: boolean;
  };
  /**
   * «Clear all data» and the owner's erasure (NFR-12; ADR-0013). `logDir` (`WS_ERASURE_LOG_DIR`, an absolute path): the
   * local erasure log's folder, outside the database (test provider mode only; a deployed process uses the live log).
   * `adminUrl` (`WS_ERASURE_ADMIN_URL`, a postgres URL of the migration role, from the secret store; worker role only):
   * what lets the worker give the erasure roles of audit and ledger their one-time login for the length of a run. Without
   * it the worker takes no «clear all data» job; the request waits in the queue. Never logged.
   */
  readonly erasure: {
    readonly logDir?: string;
    readonly adminUrl?: string;
    /**
     * The live erasure log (NFR-16 FR 9): `WS_ERASURE_LOG_NAMESPACE`, `_BUCKET`, `_REGION` and the optional pair
     * `WS_ERASURE_LOG_COPY_BUCKET`, `_COPY_REGION` (both or neither). None is a secret. Deployed processes in `live`
     * mode only; with one of the first three missing there is none and the process's log fails closed.
     */
    readonly liveLog?: {
      readonly namespace: string;
      readonly bucket: string;
      readonly region: string;
      readonly copy?: { readonly bucket: string; readonly region: string };
    };
  };
  /**
   * The local KMS adapter (NFR-01@PoC FR 3, NFR-15@PoC FR 26; ARC-06 FR 1). `realData` (`WS_REAL_DATA=true`) marks an
   * instance that holds real data — the owner's `pnpm local:dev`: it never runs with the fixed-label test key, so it
   * needs `keyFile`. `keyFile` (`WS_KMS_KEY_FILE`, an absolute path) is the installation's key file, made with a
   * random key on the first start (platform/adapters/kms/key-file.ts); only its path is configured, never a key.
   * Local only: refused in staging and production, which use the live KMS.
   */
  readonly kms: {
    readonly realData: boolean;
    readonly keyFile?: string;
    /**
     * The managed KMS (OCI Vault; ARC-06 FR 1, CICD-12 FR 4): the master key's id and the vault's two endpoints
     * (`WS_KMS_KEY_ID`, `WS_KMS_CRYPTO_ENDPOINT`, `WS_KMS_MANAGEMENT_ENDPOINT` — all or none). None is a secret and
     * there is no credential: the server authenticates as its instance principal. Required in staging and
     * production, refused everywhere else.
     */
    readonly vault?: {
      readonly keyId: string;
      readonly cryptoEndpoint: string;
      readonly managementEndpoint: string;
    };
  };
  readonly database: {
    readonly host: string;
    readonly port: number;
    readonly name: string;
    readonly ssl: boolean;
    /** Password of each module's login role `ws_mod_<schema>` (ARC-01). */
    readonly modulePasswords: ReadonlyMap<string, string>;
    /** Password of `ws_probe`, which may only read the applied-migrations list (readiness). */
    readonly probePassword: string;
    /** Password of `ws_context`, which may only bind module connections to a household (ARC-03). */
    readonly contextPassword: string;
    /** `WS_DB_CONNECTION_BUDGET`: most connections of all module pools together (ARC-01 FR 3). */
    readonly connectionBudget: number;
    /** `WS_DB_CONNECTION_TIMEOUT_MS`: how long a request waits for a free connection. */
    readonly connectionTimeoutMillis: number;
    /** `WS_DB_SPACE_SHARE`: most connections of one module pool one space holds at once (#494; default pool − 1). */
    readonly spaceShare?: number;
  };
  /** `WS_WORKER_CONCURRENCY` (ARC-04, #1191): jobs the worker runs at once; unset: the queue's default (4). */
  readonly workerConcurrency?: number;
}

/** Upper bound of `WS_WORKER_CONCURRENCY` (with a budget of `value × JOB_CONNECTIONS + 1`; the default 16 holds 5). */
export const WORKER_CONCURRENCY_MAX = 15;

export class ConfigError extends Error {
  readonly variables: readonly string[];

  constructor(variables: readonly string[]) {
    super(`Configuration error: missing or invalid ${variables.join(", ")}`);
    this.name = "ConfigError";
    this.variables = variables;
  }
}

/** `WS_RATE_LIMITS`: on, or off only for a load test (NFR-14 FR 9). */
export const RATE_LIMIT_MODES = ["on", "off-load-test"] as const;

/**
 * API instances that may run with rate-limit counters in process memory (NFR-14 FR 10): one. With more
 * (`WS_API_INSTANCES` > 1) and limits on, the process refuses to start until a shared store exists (ADR-0007).
 */
export const MAX_INSTANCES_WITH_MEMORY_RATE_LIMITS = 1;

/** The web app's local dev server (Vite): the origin of links in letters outside staging and production. */
export const LOCAL_WEB_ORIGIN = "http://localhost:5173";

/** Mirrors plan-catalog's ENTITLEMENT_SOURCES (a test keeps them equal; platform code cannot import modules). */
export const PLAN_ENTITLEMENT_SOURCES = ["all-enabled"] as const;

const secret = z.string().min(16);
/** A vault endpoint of Oracle Cloud: https, a host under oraclecloud.com, no port, path, credentials or query. */
const vaultEndpoint = z.string().regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.oraclecloud\.com$/);
const port = z.coerce.number().int().min(1).max(65_535);

/** Environments where telemetry must be set explicitly and may not be `test` (in memory). */
export const DEPLOYED_ENVIRONMENTS: ReadonlySet<string> = new Set(["staging", "production"]);

/** https, or http only for a collector on this machine; no credentials, query or fragment in the URL. */
export function isTelemetryEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return (
    (url.protocol === "https:" || (url.protocol === "http:" && local)) &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    // A bare «?» or «#» leaves search and hash empty but would break the signal paths appended to the URL.
    !value.includes("?") &&
    !value.includes("#")
  );
}

/** One plain ASCII address: a dot-atom local part, a domain of at least two labels; at most 254 characters. */
const ALLOWLIST_ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/**
 * `WS_SIGNUP_ALLOWLIST` (ACC-01 FR 16): addresses separated by commas, spaces or line breaks. Each is trimmed and
 * lowered, the same normalisation identity uses for the login key, so «Olena@Example.TEST » matches
 * «olena@example.test». Only ASCII addresses are accepted (the sign-up form accepts no other), so Unicode
 * normalisation cannot make two spellings meet. Undefined when nothing is listed or any entry is not an address:
 * a typo must stop the start, not silently close (or open) sign-up for someone.
 */
export function parseSignUpAllowlist(value: string): ReadonlySet<string> | undefined {
  const entries = value.split(/[\s,]+/).filter((entry) => entry !== "");
  if (entries.length === 0) return undefined;
  const list = new Set<string>();
  for (const entry of entries) {
    if (entry.length > 254 || !ALLOWLIST_ADDRESS.test(entry)) return undefined;
    list.add(entry.toLowerCase());
  }
  return list;
}

/** `WS_HOST`: every interface or only the loopback address of this machine. */
export const LISTEN_HOSTS = ["0.0.0.0", "127.0.0.1"] as const;

export function modulePasswordVariable(module: string): string {
  return `WS_DB_PASSWORD_${schemaName(module).toUpperCase()}`;
}

/** A Cloudflare Access team host (`<team>.cloudflareaccess.com` or a custom one): a lowercase DNS name, no scheme or path. */
const ACCESS_TEAM_DOMAIN_RE =
  /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** The application's Audience (AUD) tag: a long hexadecimal string. */
const ACCESS_AUD_RE = /^[0-9a-f]{32,128}$/;

/**
 * The vault's settings of a deployed process in `live` mode (ARC-06 FR 1; CICD-12 FR 3): without them the process
 * does not start, and the error names the variables, never a value.
 */
export function requireVault(config: Pick<Config, "kms">): NonNullable<Config["kms"]["vault"]> {
  if (config.kms.vault === undefined)
    throw new ConfigError(["WS_KMS_CRYPTO_ENDPOINT", "WS_KMS_KEY_ID", "WS_KMS_MANAGEMENT_ENDPOINT"]);
  return config.kms.vault;
}

/**
 * Reads the configuration of one process. `modules` are the declared modules (module-rules.json): each
 * needs the password of its database role.
 */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
  role: string,
  modules: readonly string[],
): Config {
  const shape = {
    WS_PORT: port.default(8080),
    WS_HOST: z.enum(LISTEN_HOSTS).default("0.0.0.0"),
    WS_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    // Empty is unset: a docker build without the build arg leaves the variable empty (apps/api/Dockerfile).
    WS_VERSION: z.union([z.literal(""), z.string().regex(VERSION_PATTERN)]).optional(),
    WS_COMMIT: z.union([z.literal(""), z.string().regex(COMMIT_PATTERN)]).optional(),
    WS_PLAN_ENTITLEMENTS: z.enum(PLAN_ENTITLEMENT_SOURCES).default("all-enabled"),
    WS_PROVIDER_MODE: z.enum(PROVIDER_MODES).default("test"),
    WS_TELEMETRY: z.enum(TELEMETRY_MODES).optional(),
    WS_TELEMETRY_ENVIRONMENT: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/)
      .default("local"),
    WS_OTLP_ENDPOINT: z.string().refine(isTelemetryEndpoint).optional(),
    WS_OTLP_AUTHORIZATION: secret.optional(),
    WS_TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    WS_RATE_LIMITS: z.enum(RATE_LIMIT_MODES).default("on"),
    WS_API_INSTANCES: z.coerce.number().int().min(1).max(64).default(1),
    // ARC-01 FR 3: the most PostgreSQL connections this process holds for its modules' pools (the binding pool's 2 come
    // on top); the cluster's max_connections must cover every process, the migration run and the probes.
    WS_DB_CONNECTION_BUDGET: z.coerce.number().int().min(2).max(90).optional(),
    WS_DB_CONNECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(120_000)
      .default(DEFAULT_CONNECTION_TIMEOUT_MS),
    // #494: one space's share of each module pool; its further transactions wait without a connection. Unset: the pool's
    // size minus one, so one connection of each pool stays for the other spaces (`spaceShareSize`).
    WS_DB_SPACE_SHARE: z.coerce.number().int().min(1).max(90).optional(),
    // ARC-04 (#1191): jobs the worker runs at once; each holds a module connection and the next pass needs one more, so
    // the value plus one must fit the process's connection budget (checked below). Unset: 4 (the queue's default).
    WS_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(WORKER_CONCURRENCY_MAX).optional(),
    WS_UPLOAD_MEMORY_MIB: z.coerce.number().int().min(100).max(8192).optional(),
    // C9b: off until the owner turns Cloudflare Access on (OW9, NFR-17, DNS); then the next two are required.
    WS_ACCESS_CHECK: z.enum(["off", "on"]).default("off"),
    WS_ACCESS_TEAM_DOMAIN: z.string().regex(ACCESS_TEAM_DOMAIN_RE).optional(),
    WS_ACCESS_AUD: z.string().regex(ACCESS_AUD_RE).optional(),
    WS_ALLOWED_ORIGINS: z
      .string()
      .refine((v) => parseAllowedOrigins(v) !== undefined)
      .optional(),
    WS_WEB_ORIGIN: z
      .string()
      .refine((v) => parseAllowedOrigins(v)?.size === 1)
      .optional(),
    WS_CAPTCHA_SECRET: secret.optional(),
    WS_MAIL_API_KEY: secret.optional(),
    // A display name and an address on one line, e.g. `Willowsum <no-reply@example.org>`.
    WS_MAIL_FROM: z
      .string()
      .regex(/^[^\r\n<>]{0,100}<[^\s@<>]+@[^\s@<>]+>$|^[^\s@<>]+@[^\s@<>]+$/)
      .optional(),
    // The family's addresses (ACC-01 FR 16); a secret-store value, never in the repository.
    WS_SIGNUP_ALLOWLIST: z
      .string()
      .refine((v) => parseSignUpAllowlist(v) !== undefined)
      .optional(),
    // An absolute path in the run's directory of `pnpm evaluator` (lead decision 2026-12-04, #1140).
    WS_EVALUATOR_MAIL_SINK: z
      .string()
      .regex(/^\/[^\0\r\n]{1,4095}$/)
      .optional(),
    // INV-02@accounts FR 7: the market price feed is off unless switched on; a deployed one also needs a
    // recorded licence confirmation (module fx-rates), which no setting can replace.
    WS_MARKET_PRICE_FEED: z.enum(["off", "on"]).default("off"),
    // One plain address (CICD-07 FR 6): the product owner, recipient of the app's alert letters.
    WS_ALERT_EMAIL: z
      .string()
      .max(254)
      .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)
      .optional(),
    WS_S3_ENDPOINT: z
      .string()
      .regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i)
      .optional(),
    WS_S3_REGION: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .optional(),
    WS_S3_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/)
      .optional(),
    WS_S3_ACCESS_KEY_ID: z
      .string()
      .regex(/^[\x21-\x7e]{3,128}$/)
      .optional(),
    WS_S3_SECRET_ACCESS_KEY: secret.optional(),
    WS_FILE_LINK_KEY: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .refine((v) => Buffer.from(v, "base64").length >= 32)
      .optional(),
    WS_FILES_DIR: z
      .string()
      .regex(/^\/[^\0\r\n]{1,500}$/)
      .optional(),
    WS_CLAMD_ADDRESS: z
      .string()
      .regex(/^(\/[^\0\r\n]{1,100}|[A-Za-z0-9.-]{1,253}:[0-9]{1,5})$/)
      .optional(),
    WS_FILE_SCANNER: z.literal("test").optional(),
    WS_ERASURE_LOG_DIR: z
      .string()
      .regex(/^\/[^\0\r\n]{1,500}$/)
      .optional(),
    WS_ERASURE_LOG_NAMESPACE: z.string().regex(ERASURE_LOG_NAMESPACE_PATTERN).optional(),
    WS_ERASURE_LOG_BUCKET: z.string().regex(ERASURE_LOG_BUCKET_PATTERN).optional(),
    WS_ERASURE_LOG_REGION: z.string().regex(ERASURE_LOG_REGION_PATTERN).optional(),
    WS_ERASURE_LOG_COPY_BUCKET: z.string().regex(ERASURE_LOG_BUCKET_PATTERN).optional(),
    WS_ERASURE_LOG_COPY_REGION: z.string().regex(ERASURE_LOG_REGION_PATTERN).optional(),
    WS_ERASURE_ADMIN_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\/[^\s\0]{1,500}$/)
      .optional(),
    WS_REAL_DATA: z.enum(["true", "false"]).default("false"),
    // Only a path: a value shaped like a key (base64 of 32 bytes, which may start with «/») is refused.
    WS_KMS_KEY_FILE: z
      .string()
      .regex(/^\/[^\0\r\n]{1,500}$/)
      .refine((v) => !/^[A-Za-z0-9+/]{43}=$/.test(v))
      .optional(),
    WS_KMS_KEY_ID: z
      .string()
      .regex(/^ocid1\.key\.[A-Za-z0-9._-]{1,200}$/)
      .optional(),
    WS_KMS_CRYPTO_ENDPOINT: vaultEndpoint.optional(),
    WS_KMS_MANAGEMENT_ENDPOINT: vaultEndpoint.optional(),
    WS_DB_HOST: z.string().min(1),
    WS_DB_PORT: port.default(5432),
    WS_DB_NAME: z.string().regex(/^[a-z_][a-z0-9_]*$/),
    WS_DB_SSL: z.enum(["true", "false"]).default("true"),
    WS_DB_PROBE_PASSWORD: secret,
    WS_DB_CONTEXT_PASSWORD: secret,
    ...Object.fromEntries(modules.map((m) => [modulePasswordVariable(m), secret])),
  } satisfies z.ZodRawShape;
  const problems: string[] = [];
  if (!(ROLES as readonly string[]).includes(role)) problems.push("--role (api | worker | scheduler)");
  const parsed = z.object(shape).safeParse(env);
  if (!parsed.success) {
    // Only the variable names leave this function: zod messages could echo values.
    for (const issue of parsed.error.issues) problems.push(String(issue.path[0]));
  }
  // A deployed environment must choose its telemetry explicitly and may not keep it in memory: a forgotten
  // WS_TELEMETRY there would silently lose every signal. `otlp` exports; `off` (the PoC, owner 2026-11-12)
  // keeps the structured logs on the server without export. Elsewhere the default stays `test`.
  if (
    parsed.success &&
    DEPLOYED_ENVIRONMENTS.has(parsed.data.WS_TELEMETRY_ENVIRONMENT) &&
    (parsed.data.WS_TELEMETRY ?? "test") === "test"
  )
    problems.push("WS_TELEMETRY");
  // The exporter's endpoint and its secret header are required only when telemetry is exported.
  if (parsed.success && parsed.data.WS_TELEMETRY === "otlp") {
    if (parsed.data.WS_OTLP_ENDPOINT === undefined) problems.push("WS_OTLP_ENDPOINT");
    if (parsed.data.WS_OTLP_AUTHORIZATION === undefined) problems.push("WS_OTLP_AUTHORIZATION");
  }
  if (parsed.success) {
    const deployed = DEPLOYED_ENVIRONMENTS.has(parsed.data.WS_TELEMETRY_ENVIRONMENT);
    // The evaluator's mail sink is for the synthetic mail adapter on a local run only (#1140): never beside the
    // live provider, never in staging or production.
    if (
      parsed.data.WS_EVALUATOR_MAIL_SINK !== undefined &&
      (deployed || parsed.data.WS_PROVIDER_MODE === "live")
    )
      problems.push("WS_EVALUATOR_MAIL_SINK");
    // NFR-14 FR 9: limits can be switched off only for a load test, which never runs in production.
    if (parsed.data.WS_RATE_LIMITS !== "on" && parsed.data.WS_TELEMETRY_ENVIRONMENT === "production")
      problems.push("WS_RATE_LIMITS");
    // NFR-14 FR 10: counters live in process memory; more API instances need a shared store first.
    if (
      role === "api" &&
      parsed.data.WS_RATE_LIMITS === "on" &&
      parsed.data.WS_API_INSTANCES > MAX_INSTANCES_WITH_MEMORY_RATE_LIMITS
    )
      problems.push("WS_API_INSTANCES");
    // NFR-15 FR 5: staging and production take HTTPS origins only (http only for this machine, locally).
    if (
      deployed &&
      [...(parseAllowedOrigins(parsed.data.WS_ALLOWED_ORIGINS ?? "") ?? [])].some(
        (o) => !o.startsWith("https://"),
      )
    )
      problems.push("WS_ALLOWED_ORIGINS");
  }
  if (parsed.success && role === "api") {
    const d = parsed.data;
    const deployed = DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT);
    // ACC-01 FR 12: staging and production never run the synthetic CAPTCHA (or mail): live adapters only.
    if (deployed && d.WS_PROVIDER_MODE !== "live") problems.push("WS_PROVIDER_MODE");
    if (deployed && (d.WS_WEB_ORIGIN === undefined || !d.WS_WEB_ORIGIN.startsWith("https://")))
      problems.push("WS_WEB_ORIGIN");
    // C9b: the check needs the team and the application's tag; without either it would trust nothing or everything.
    if (d.WS_ACCESS_CHECK === "on") {
      if (d.WS_ACCESS_TEAM_DOMAIN === undefined) problems.push("WS_ACCESS_TEAM_DOMAIN");
      if (d.WS_ACCESS_AUD === undefined) problems.push("WS_ACCESS_AUD");
    }
    // ACC-01 FR 16: a public API never runs with sign-up open to every address.
    if (deployed && d.WS_SIGNUP_ALLOWLIST === undefined) problems.push("WS_SIGNUP_ALLOWLIST");
    if (d.WS_PROVIDER_MODE === "live") {
      if (d.WS_CAPTCHA_SECRET === undefined) problems.push("WS_CAPTCHA_SECRET");
      if (d.WS_MAIL_API_KEY === undefined) problems.push("WS_MAIL_API_KEY");
      if (d.WS_MAIL_FROM === undefined) problems.push("WS_MAIL_FROM");
    }
  }
  if (parsed.success && role === "scheduler") {
    const d = parsed.data;
    // VAL-05 FR 3, FR 4: a deployed scheduler stores official NBU rates and mails the owner through the live mail
    // adapter; the synthetic feed and mail sender never run there (as for the api role, ACC-01 FR 12).
    if (DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT) && d.WS_PROVIDER_MODE !== "live")
      problems.push("WS_PROVIDER_MODE");
    // VAL-05 FR 4: alert letters go through the live mail adapter, which needs its key and sender. A deployed scheduler
    // without the address still starts (main.ts logs `alerts.recipient_missing` at error level).
    if (d.WS_PROVIDER_MODE === "live" && d.WS_ALERT_EMAIL !== undefined) {
      if (d.WS_MAIL_API_KEY === undefined) problems.push("WS_MAIL_API_KEY");
      if (d.WS_MAIL_FROM === undefined) problems.push("WS_MAIL_FROM");
    }
  }
  if (parsed.success) {
    // ARC-06 FR 4, NFR-01 FR 4: the S3 settings come all together, over HTTPS in staging and production. Without them
    // (or the key of signed links) a deployed process serves no file at all: main.ts wires no storage in memory there.
    const d = parsed.data;
    const s3 = {
      WS_S3_ENDPOINT: d.WS_S3_ENDPOINT,
      WS_S3_REGION: d.WS_S3_REGION,
      WS_S3_BUCKET: d.WS_S3_BUCKET,
      WS_S3_ACCESS_KEY_ID: d.WS_S3_ACCESS_KEY_ID,
      WS_S3_SECRET_ACCESS_KEY: d.WS_S3_SECRET_ACCESS_KEY,
    };
    if (Object.values(s3).some((v) => v !== undefined))
      for (const [name, value] of Object.entries(s3)) if (value === undefined) problems.push(name);
    if (DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT) && d.WS_S3_ENDPOINT?.startsWith("http://"))
      problems.push("WS_S3_ENDPOINT");
    // A directory of this machine is never the storage of a deployed process, nor a second storage beside S3.
    if (
      d.WS_FILES_DIR !== undefined &&
      (DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT) || d.WS_S3_ENDPOINT !== undefined)
    )
      problems.push("WS_FILES_DIR");
    // The test checker finds only the EICAR string: never in a deployed or live-provider process, never beside a real one.
    if (
      d.WS_FILE_SCANNER !== undefined &&
      (DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT) ||
        d.WS_PROVIDER_MODE === "live" ||
        d.WS_CLAMD_ADDRESS !== undefined)
    )
      problems.push("WS_FILE_SCANNER");
  }
  // The login that lets the erasure roles in belongs to the worker alone: no other process holds it.
  if (parsed.success && role !== "worker" && parsed.data.WS_ERASURE_ADMIN_URL !== undefined)
    problems.push("WS_ERASURE_ADMIN_URL");
  if (parsed.success) {
    // NFR-01@PoC FR 3, NFR-15@PoC FR 26: an instance with real data never runs with the fixed-label test key, whose
    // key anyone with the repository derives: locally it needs its installation's key file. A file of this machine is
    // never the master key of a deployed process (the live KMS is).
    const d = parsed.data;
    const deployed = DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT);
    if (d.WS_KMS_KEY_FILE !== undefined && deployed) problems.push("WS_KMS_KEY_FILE");
    if (d.WS_REAL_DATA === "true" && !deployed && d.WS_KMS_KEY_FILE === undefined)
      problems.push("WS_KMS_KEY_FILE");
    // ARC-06 FR 1, CICD-12 FR 4: the vault's settings come all together, and only a deployed process in `live` mode
    // takes them (and must have them): a local or CI process can never be pointed at the cloud KMS by configuration.
    const vault = {
      WS_KMS_KEY_ID: d.WS_KMS_KEY_ID,
      WS_KMS_CRYPTO_ENDPOINT: d.WS_KMS_CRYPTO_ENDPOINT,
      WS_KMS_MANAGEMENT_ENDPOINT: d.WS_KMS_MANAGEMENT_ENDPOINT,
    };
    const live = deployed && d.WS_PROVIDER_MODE === "live";
    // All or none; and none outside a deployed live process. That a deployed live process has them is checked by
    // `requireVault` at its start (main.ts), so the process stops before it serves anything.
    const given = Object.entries(vault).filter(([, value]) => value !== undefined);
    if (!live) for (const [name] of given) problems.push(name);
    else if (given.length > 0 && given.length < 3)
      for (const [name, value] of Object.entries(vault)) if (value === undefined) problems.push(name);
  }
  if (parsed.success) {
    // NFR-16 FR 9: the live erasure log, like the vault, is only a deployed live process's: a local or CI process can
    // never be pointed at the cloud by configuration. The copy's two come together and name another place.
    const d = parsed.data;
    const live = DEPLOYED_ENVIRONMENTS.has(d.WS_TELEMETRY_ENVIRONMENT) && d.WS_PROVIDER_MODE === "live";
    const names = [
      "WS_ERASURE_LOG_NAMESPACE",
      "WS_ERASURE_LOG_BUCKET",
      "WS_ERASURE_LOG_REGION",
      "WS_ERASURE_LOG_COPY_BUCKET",
      "WS_ERASURE_LOG_COPY_REGION",
    ] as const;
    if (!live) problems.push(...names.filter((name) => d[name] !== undefined));
    else {
      const { WS_ERASURE_LOG_COPY_BUCKET: bucket, WS_ERASURE_LOG_COPY_REGION: region } = d;
      if ((bucket === undefined) !== (region === undefined))
        problems.push(bucket === undefined ? "WS_ERASURE_LOG_COPY_BUCKET" : "WS_ERASURE_LOG_COPY_REGION");
      if (bucket !== undefined && bucket === d.WS_ERASURE_LOG_BUCKET && region === d.WS_ERASURE_LOG_REGION)
        problems.push("WS_ERASURE_LOG_COPY_BUCKET", "WS_ERASURE_LOG_COPY_REGION");
    }
  }
  if (parsed.success) {
    // ARC-04 (#1191, #1281): the worker's module pools hold concurrency + 1 connections; the budget must cover what its
    // jobs hold at once (JOB_CONNECTIONS each) and the dispatch connection, or they wait for each other's slots.
    const c = parsed.data.WS_WORKER_CONCURRENCY;
    const budget =
      parsed.data.WS_DB_CONNECTION_BUDGET ??
      (DEFAULT_CONNECTION_BUDGET_BY_ROLE as Record<string, number>)[role] ??
      DEFAULT_CONNECTION_BUDGET;
    // Unset: the queue's default concurrency runs, so a budget set below it is refused too (naming the budget).
    if (role === "worker" && (c ?? DEFAULT_CONCURRENCY) * JOB_CONNECTIONS + 1 > budget)
      problems.push(c === undefined ? "WS_DB_CONNECTION_BUDGET" : "WS_WORKER_CONCURRENCY");
  }
  if (problems.length > 0 || !parsed.success) throw new ConfigError([...new Set(problems)].sort());
  const v = parsed.data as Record<string, unknown>;
  const telemetryMode = (v["WS_TELEMETRY"] ?? "test") as TelemetryMode;
  return {
    role: role as Role,
    port: v["WS_PORT"] as number,
    host: v["WS_HOST"] as Config["host"],
    shutdownTimeoutMs: v["WS_SHUTDOWN_TIMEOUT_MS"] as number,
    build: buildInfo(v["WS_VERSION"] as string | undefined, v["WS_COMMIT"] as string | undefined),
    planEntitlements: v["WS_PLAN_ENTITLEMENTS"] as Config["planEntitlements"],
    providerMode: v["WS_PROVIDER_MODE"] as ProviderMode,
    telemetry: {
      mode: telemetryMode,
      environment: v["WS_TELEMETRY_ENVIRONMENT"] as string,
      ...(telemetryMode === "otlp"
        ? {
            otlp: {
              endpoint: v["WS_OTLP_ENDPOINT"] as string,
              authorization: v["WS_OTLP_AUTHORIZATION"] as string,
            },
          }
        : {}),
    },
    deployed: DEPLOYED_ENVIRONMENTS.has(v["WS_TELEMETRY_ENVIRONMENT"] as string),
    http: {
      trustedProxyHops: v["WS_TRUSTED_PROXY_HOPS"] as number,
      rateLimits: v["WS_RATE_LIMITS"] as Config["http"]["rateLimits"],
      // Not set: the Vite dev and preview servers locally; none in staging and production, where every
      // write from a browser page is then refused (fail closed) until the web app's origin is configured.
      allowedOrigins:
        v["WS_ALLOWED_ORIGINS"] !== undefined
          ? parseAllowedOrigins(v["WS_ALLOWED_ORIGINS"] as string)!
          : DEPLOYED_ENVIRONMENTS.has(v["WS_TELEMETRY_ENVIRONMENT"] as string)
            ? new Set<string>()
            : LOCAL_ALLOWED_ORIGINS,
      ...(v["WS_ACCESS_CHECK"] === "on" && role === "api"
        ? {
            access: {
              teamDomain: v["WS_ACCESS_TEAM_DOMAIN"] as string,
              audience: v["WS_ACCESS_AUD"] as string,
            },
          }
        : {}),
    },
    identity: {
      webOrigin: (v["WS_WEB_ORIGIN"] as string | undefined) ?? LOCAL_WEB_ORIGIN,
      ...(v["WS_PROVIDER_MODE"] === "live" && v["WS_CAPTCHA_SECRET"] !== undefined
        ? { captchaSecret: v["WS_CAPTCHA_SECRET"] as string }
        : {}),
      ...(v["WS_PROVIDER_MODE"] === "live" &&
      v["WS_MAIL_API_KEY"] !== undefined &&
      v["WS_MAIL_FROM"] !== undefined
        ? { mail: { apiKey: v["WS_MAIL_API_KEY"] as string, from: v["WS_MAIL_FROM"] as string } }
        : {}),
      ...(v["WS_SIGNUP_ALLOWLIST"] !== undefined
        ? { signUpAllowlist: parseSignUpAllowlist(v["WS_SIGNUP_ALLOWLIST"] as string)! }
        : {}),
      ...(v["WS_PROVIDER_MODE"] === "test" && v["WS_EVALUATOR_MAIL_SINK"] !== undefined
        ? { mailSink: v["WS_EVALUATOR_MAIL_SINK"] as string }
        : {}),
    },
    ...(v["WS_WORKER_CONCURRENCY"] !== undefined
      ? { workerConcurrency: v["WS_WORKER_CONCURRENCY"] as number }
      : {}),
    marketPriceFeed: v["WS_MARKET_PRICE_FEED"] === "on",
    alerts: v["WS_ALERT_EMAIL"] !== undefined ? { email: v["WS_ALERT_EMAIL"] as string } : {},
    files: {
      ...(v["WS_S3_ENDPOINT"] !== undefined
        ? {
            s3: {
              endpoint: v["WS_S3_ENDPOINT"] as string,
              region: v["WS_S3_REGION"] as string,
              bucket: v["WS_S3_BUCKET"] as string,
              accessKeyId: v["WS_S3_ACCESS_KEY_ID"] as string,
              secretAccessKey: v["WS_S3_SECRET_ACCESS_KEY"] as string,
            },
          }
        : {}),
      ...(v["WS_FILE_LINK_KEY"] !== undefined
        ? { linkKey: Buffer.from(v["WS_FILE_LINK_KEY"] as string, "base64") }
        : {}),
      ...(v["WS_FILES_DIR"] !== undefined ? { dir: v["WS_FILES_DIR"] as string } : {}),
      ...(v["WS_CLAMD_ADDRESS"] !== undefined ? { clamdAddress: v["WS_CLAMD_ADDRESS"] as string } : {}),
      ...(v["WS_FILE_SCANNER"] === "test" ? { testScanner: true } : {}),
      ...(v["WS_UPLOAD_MEMORY_MIB"] !== undefined
        ? { uploadMemoryMib: v["WS_UPLOAD_MEMORY_MIB"] as number }
        : {}),
    },
    erasure: {
      ...(v["WS_ERASURE_LOG_DIR"] !== undefined ? { logDir: v["WS_ERASURE_LOG_DIR"] as string } : {}),
      ...(v["WS_ERASURE_ADMIN_URL"] !== undefined ? { adminUrl: v["WS_ERASURE_ADMIN_URL"] as string } : {}),
      ...(v["WS_ERASURE_LOG_NAMESPACE"] !== undefined &&
      v["WS_ERASURE_LOG_BUCKET"] !== undefined &&
      v["WS_ERASURE_LOG_REGION"] !== undefined
        ? {
            liveLog: {
              namespace: v["WS_ERASURE_LOG_NAMESPACE"] as string,
              bucket: v["WS_ERASURE_LOG_BUCKET"] as string,
              region: v["WS_ERASURE_LOG_REGION"] as string,
              ...(v["WS_ERASURE_LOG_COPY_BUCKET"] !== undefined
                ? {
                    copy: {
                      bucket: v["WS_ERASURE_LOG_COPY_BUCKET"] as string,
                      region: v["WS_ERASURE_LOG_COPY_REGION"] as string,
                    },
                  }
                : {}),
            },
          }
        : {}),
    },
    kms: {
      realData: v["WS_REAL_DATA"] === "true",
      ...(v["WS_KMS_KEY_FILE"] !== undefined ? { keyFile: v["WS_KMS_KEY_FILE"] as string } : {}),
      ...(v["WS_KMS_KEY_ID"] !== undefined
        ? {
            vault: {
              keyId: v["WS_KMS_KEY_ID"] as string,
              cryptoEndpoint: v["WS_KMS_CRYPTO_ENDPOINT"] as string,
              managementEndpoint: v["WS_KMS_MANAGEMENT_ENDPOINT"] as string,
            },
          }
        : {}),
    },
    database: {
      host: v["WS_DB_HOST"] as string,
      port: v["WS_DB_PORT"] as number,
      name: v["WS_DB_NAME"] as string,
      ssl: v["WS_DB_SSL"] === "true",
      modulePasswords: new Map(modules.map((m) => [m, v[modulePasswordVariable(m)] as string])),
      probePassword: v["WS_DB_PROBE_PASSWORD"] as string,
      contextPassword: v["WS_DB_CONTEXT_PASSWORD"] as string,
      connectionBudget:
        (v["WS_DB_CONNECTION_BUDGET"] as number | undefined) ??
        (DEFAULT_CONNECTION_BUDGET_BY_ROLE as Record<string, number>)[role] ??
        DEFAULT_CONNECTION_BUDGET,
      connectionTimeoutMillis: v["WS_DB_CONNECTION_TIMEOUT_MS"] as number,
      ...(v["WS_DB_SPACE_SHARE"] !== undefined ? { spaceShare: v["WS_DB_SPACE_SHARE"] as number } : {}),
    },
  };
}
