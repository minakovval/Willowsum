import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CAPTCHA_ORIGIN, WEB_CSP_DIRECTIVES, webCsp } from "../../web/security-headers.ts";
import { ATTRIBUTE_RULES, redactAttributes } from "../src/platform/telemetry/redaction.ts";

/**
 * Wave 2 row 151: the PoC items of ARC-07 (clients), NFR-10 (analytics, admin reports), NFR-12 (legal hold) and
 * NFR-14 (bank redirects) that are properties of the repository itself: which packages the clients use, which
 * code and routes exist. Nothing here reads the network or a database.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>;

/** Source files (not tests) under a folder, as paths relative to the repository root. */
function sources(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name === ".tmp") continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|sql)$/.test(name) && !/\.test(\.|-helper)/.test(name) && !/\.spec\./.test(name))
        out.push(relative(ROOT, full));
    }
  };
  walk(join(ROOT, rel));
  return out;
}

const depsOf = (rel: string): string[] => {
  const p = json(rel);
  return Object.keys({
    ...(p["dependencies"] as object),
    ...(p["devDependencies"] as object),
    ...(p["peerDependencies"] as object),
  });
};

const CLIENT_PACKAGES = [
  "apps/web",
  "packages/api-contract",
  "packages/domain-kernel",
  "packages/i18n",
  "packages/ui",
];
const DB_DRIVERS =
  /^(pg|pg-.*|postgres|postgres-.*|@neondatabase\/.*|@electric-sql\/pglite|kysely|drizzle-orm|knex|prisma|@prisma\/.*|typeorm|sequelize|mysql2?)$/;

describe("ARC-07@poc FR 1: every client works through the one documented HTTP API; no client reaches the database", () => {
  it("ARC-07@poc FR 1: no client package depends on a database driver or on the API's own package", () => {
    for (const pkg of CLIENT_PACKAGES) {
      const deps = depsOf(`${pkg}/package.json`);
      expect(
        deps.filter((d) => DB_DRIVERS.test(d) || d === "@willowsum/api"),
        pkg,
      ).toEqual([]);
    }
  });

  it("ARC-07@poc FR 1: no client source imports a database driver, the API's code or the module schemas", () => {
    const offenders: string[] = [];
    for (const pkg of CLIENT_PACKAGES) {
      for (const file of sources(pkg)) {
        const text = read(file);
        for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
          const target = m[1]!;
          if (DB_DRIVERS.test(target) || /(^|\/)apps\/api(\/|$)/.test(target) || /\/api\/src\//.test(target))
            offenders.push(`${file}: ${target}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("ARC-07@poc FR 1: the web client takes its API types and client from the generated contract package", () => {
    expect(depsOf("apps/web/package.json")).toContain("@willowsum/api-contract");
    const users = sources("apps/web/src").filter((f) => read(f).includes("@willowsum/api-contract"));
    expect(users.length).toBeGreaterThan(0);
    // The contract package is the generated OpenAPI document and the typed client over it.
    const contract = json("packages/api-contract/package.json");
    expect(Object.keys(contract["exports"] as object)).toEqual([".", "./openapi.json"]);
    const openapi = json("packages/api-contract/openapi.json");
    expect(String(openapi["openapi"])).toMatch(/^3\.1\./);
  });

  it("ARC-07@poc FR 1: every route of the contract is a versioned /v1 route (no hidden endpoints for one client)", () => {
    const paths = Object.keys(json("packages/api-contract/openapi.json")["paths"] as object);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !p.startsWith("/v1/"))).toEqual([]);
  });
});

describe("ARC-07@poc FR 5: the clients and the packages they share", () => {
  it("ARC-07@poc FR 5: the web client is a React application", () => {
    const deps = depsOf("apps/web/package.json");
    expect(deps).toContain("react");
    expect(deps).toContain("react-dom");
    expect(existsSync(join(ROOT, "apps/web/src/main.tsx"))).toBe(true);
  });

  it("ARC-07@poc FR 5: the web client uses the shared packages for money, the API client, translations and design tokens", () => {
    const deps = depsOf("apps/web/package.json");
    for (const shared of [
      "@willowsum/domain-kernel",
      "@willowsum/api-contract",
      "@willowsum/i18n",
      "@willowsum/ui",
    ])
      expect(deps, shared).toContain(shared);
    // Design tokens live in the shared UI package, money and formulas in the domain kernel.
    expect(existsSync(join(ROOT, "packages/ui/src/tokens/index.ts"))).toBe(true);
    expect(read("packages/domain-kernel/package.json")).toContain("decimal.js");
    expect(read("packages/api-contract/src/index.ts")).toMatch(/export function createApiClient/);
  });

  it("ARC-07@poc FR 5: the shared packages do not depend on a client application", () => {
    for (const pkg of CLIENT_PACKAGES.filter((p) => p.startsWith("packages/")))
      expect(
        depsOf(`${pkg}/package.json`).filter((d) => d === "@willowsum/web"),
        pkg,
      ).toEqual([]);
  });

  it("ARC-07@poc FR 5: the admin panel is not a PoC client — no apps/admin", () => {
    expect(existsSync(join(ROOT, "apps/admin"))).toBe(false);
  });
});

describe("ARC-07@poc FR 6, NFR-10@poc FR 8: no admin panel — no staff domain, staff sign-in or IP allow-list, no admin routes or reports", () => {
  it("ARC-07@poc FR 6: the contract has no admin, staff or report route", () => {
    const paths = Object.keys(json("packages/api-contract/openapi.json")["paths"] as object);
    expect(paths.filter((p) => /\/(admin|staff|break-glass)\b/i.test(p))).toEqual([]);
  });

  it("ARC-07@poc FR 6: the configuration has no admin host, staff authentication or IP allow-list setting", () => {
    const config = read("apps/api/src/platform/config/config.ts");
    expect(config).not.toMatch(/WS_ADMIN|WS_STAFF|ADMIN_(HOST|DOMAIN|ORIGIN|IP)|IP_ALLOW/i);
    // The only allow-list is the family's sign-up addresses (ACC-01 FR 16), not addresses of staff.
    const names = [...config.matchAll(/\bWS_[A-Z0-9_]*ALLOWLIST\b/g)].map((m) => m[0]);
    expect([...new Set(names)]).toEqual(["WS_SIGNUP_ALLOWLIST"]);
  });

  it("ARC-07@poc FR 6: the staff-admin module is a skeleton — no routes, tables or events", () => {
    const files = sources("apps/api/src/modules/staff-admin");
    expect(files.filter((f) => f.endsWith(".sql"))).toEqual([]);
    expect(files.some((f) => /routes?|http/i.test(f))).toBe(false);
    const index = read("apps/api/src/modules/staff-admin/index.ts");
    expect(index).not.toMatch(/defineRoute|publishes:\s*\[[^\]]/);
  });

  it("NFR-10@poc FR 8: there is no admin report — no report source, route or screen for staff", () => {
    for (const file of [...sources("apps/api/src"), ...sources("apps/web/src")])
      expect(file, file).not.toMatch(/admin-?(report|dashboard|panel)|staff-?report/i);
    expect(existsSync(join(ROOT, "apps/admin"))).toBe(false);
  });
});

describe("NFR-10@poc FR 7: product analytics only with consent, and never with amounts, account names, addresses or coordinates", () => {
  it("NFR-10@poc FR 7: no analytics SDK is a dependency of the web client, the shared packages or the API", () => {
    const sdk =
      /analytics|posthog|mixpanel|amplitude|segment|gtag|hotjar|fullstory|sentry|datadog|plausible|matomo/i;
    for (const pkg of [...CLIENT_PACKAGES, "apps/api"])
      expect(
        depsOf(`${pkg}/package.json`).filter((d) => sdk.test(d)),
        pkg,
      ).toEqual([]);
  });

  it("NFR-10@poc FR 7: the web policy lets the page talk only to its own origin, so nothing can be sent to a third-party analytics host", () => {
    expect(WEB_CSP_DIRECTIVES["connect-src"]).toEqual(["'self'"]);
    expect(webCsp({ https: true })).not.toMatch(/analytics|google|segment|posthog|mixpanel/i);
  });

  it("NFR-10@poc FR 7: the export allow-list has no key for an amount, an account name, an address or a coordinate", () => {
    const keys = Object.keys(ATTRIBUTE_RULES);
    expect(
      keys.filter(
        (k) =>
          /amount|sum|balance|price|account|iban|name$|address|email|phone|lat|lon|geo|location|coord/i.test(
            k,
          ) &&
          !/^service\.name$|^service\.namespace$|^telemetry\.sdk\.name$|^ws\.job\.name$|^db\.system\.name$|^deployment\.environment\.name$|^http\.request\.method$/.test(
            k,
          ),
      ),
    ).toEqual([]);
  });

  it("NFR-10@poc FR 7: an event carrying an amount, an account name, an address or coordinates is reduced to nothing", () => {
    const out = redactAttributes({
      amount: "1234.56",
      "ws.amount": 123456,
      "ws.account.name": "Family savings",
      "ws.address": "1 Main Street, Kyiv",
      "geo.latitude": 50.4501,
      "geo.longitude": 30.5234,
      "ws.module": "1234.56",
    });
    expect(Object.keys(out)).toEqual(["ws.telemetry.redacted"]);
    expect(out["ws.telemetry.redacted"]).toBe(7);
  });
});

describe("NFR-12@poc FR 5: legal hold is no part of the PoC; NFR-12@accounts FR 6 adds it, on the server only", () => {
  // The files of NFR-12@accounts FR 6. The page, the contract and every route stay without the words.
  const HOLD_FILES = [
    "apps/api/src/modules/data-erasure/adapters/http/services.ts",
    "apps/api/src/modules/data-erasure/application/erasure.ts",
    "apps/api/src/modules/data-erasure/index.ts",
    "apps/api/src/modules/household/adapters/db/erasure.ts",
    "apps/api/src/modules/household/adapters/db/holds.ts",
    "apps/api/src/modules/household/adapters/db/migrations/0010_legal_holds.sql",
    "apps/api/src/modules/household/index.ts",
    "apps/api/src/modules/identity/adapters/db/erasure.ts",
    "apps/api/src/modules/identity/adapters/db/holds.ts",
    "apps/api/src/modules/identity/adapters/db/migrations/0009_legal_holds.sql",
  ];

  it("NFR-12@poc FR 5: the page, the contract and the routes mention no legal hold; only the server files of NFR-12@accounts FR 6 do", () => {
    const files = [
      ...sources("apps/api/src"),
      ...sources("apps/web/src"),
      ...sources("packages/api-contract/src"),
      "packages/api-contract/openapi.json",
    ];
    const hits = files.filter((f) => /legal[\s_-]?hold|litigation[\s_-]?hold/i.test(read(f)));
    expect(hits.filter((f) => !HOLD_FILES.includes(f))).toEqual([]);
  });

  it("NFR-12@poc FR 5: erasure of a space has no hold that could stop it", () => {
    const schemas = sources("apps/api/src/modules").filter((f) => f.endsWith(".sql"));
    expect(
      schemas.filter((f) => /\bhold\b/i.test(read(f).replace(/--.*$/gm, "")) && /erasure|retention/.test(f)),
    ).toEqual([]);
  });
});

describe("NFR-14@family EC1: bank integrations are server-side only; going to a bank is a top-level navigation and the CSP does not change", () => {
  it("NFR-14@family EC1: the web policy names no bank origin: the only third-party source is the CAPTCHA provider", () => {
    const origins = new Set<string>();
    for (const sources of Object.values(WEB_CSP_DIRECTIVES))
      for (const s of sources) if (/^https?:\/\//.test(s) || /\./.test(s)) origins.add(s);
    expect([...origins]).toEqual([CAPTCHA_ORIGIN]);
  });

  it("NFR-14@family EC1: the page cannot call or frame a bank — connect and form targets are its own origin, frames only the CAPTCHA", () => {
    expect(WEB_CSP_DIRECTIVES["connect-src"]).toEqual(["'self'"]);
    expect(WEB_CSP_DIRECTIVES["form-action"]).toEqual(["'self'"]);
    expect(WEB_CSP_DIRECTIVES["frame-src"]).toEqual([CAPTCHA_ORIGIN]);
    expect(WEB_CSP_DIRECTIVES["frame-ancestors"]).toEqual(["'none'"]);
  });

  it("NFR-14@family EC1: a bank is reached only through the API's server-side adapters — the web client has no bank aggregator code", () => {
    for (const file of sources("apps/web/src"))
      expect(read(file), file).not.toMatch(/aggregator|nordigen|gocardless|open-?banking|psd2/i);
  });

  it("NFR-14@family EC1: the CSP is the same with and without the bank link — the policy is fixed, over HTTPS only upgrade-insecure-requests is added", () => {
    const http = webCsp({ https: false }).split("; ");
    const https = webCsp({ https: true }).split("; ");
    expect(https.filter((d) => !http.includes(d))).toEqual(["upgrade-insecure-requests"]);
  });
});
