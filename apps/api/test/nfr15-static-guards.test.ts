import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { syntheticHouseholds } from "@willowsum/synthetic";
import { describe, expect, it } from "vitest";

/**
 * NFR-15@poc FR 21 (nothing prints a secret outside development), FR 23 (only synthetic data and sandboxes),
 * FR 24 (no home-made cryptography), AC3 / NFR-01@poc FR 4 (no calls to banks or aggregators; secrets stay on the
 * server) — read from the tracked sources of the repository, the way a review would.
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 })
  .split("\0")
  .filter(Boolean);
const text = (file: string): string => readFileSync(new URL(file, `file://${root}`), "utf8");
const isTest = (f: string): boolean => /(\.test\.|\/test\/|\/e2e\/|\/fixtures\/|\.stories\.)/.test(f);
const code = (f: string): boolean => /\.(ts|tsx|mjs|js)$/.test(f) && !f.includes("node_modules");
const sources = tracked.filter((f) => code(f) && !isTest(f) && /^(apps|packages|tools)\//.test(f));

describe("NFR-15@poc FR 24: no home-made cryptography; only vetted libraries and standard algorithms", () => {
  const withCrypto = sources.filter((f) =>
    /node:crypto|node-rs\/argon2|webcrypto|crypto\.subtle/.test(text(f)),
  );

  it("NFR-15@poc FR 24: ciphers are AES-256-GCM only, hashes SHA-256, MACs HMAC-SHA-256 — no ECB, CBC, DES, RC4, MD5 or SHA-1", () => {
    // Any quote style: the tools' .mjs sources use single quotes; Web Crypto names its algorithms too.
    const seen = {
      cipher: new Set<string>(),
      hash: new Set<string>(),
      hmac: new Set<string>(),
      digest: new Set<string>(),
    };
    // The one SHA-1: the lookup key the breached-password base is indexed by (NFR-01@accounts FR 6, k-anonymity).
    // It protects nothing here (passwords are stored with Argon2id). Only that one call in that one file is set
    // aside; anything else in the file, and SHA-1 anywhere else, still fails.
    const rangeLookup = "apps/api/src/platform/adapters/password-breach/http.ts";
    const rangeHash = 'createHash("sha1")';
    expect(text(rangeLookup).split(rangeHash)).toHaveLength(2);
    for (const f of withCrypto) {
      const s = f === rangeLookup ? text(f).replace(rangeHash, "") : text(f);
      for (const m of s.matchAll(/create(?:Cipheriv|Decipheriv)\(\s*["'`]([^"'`]+)["'`]/g))
        seen.cipher.add(m[1]!);
      for (const m of s.matchAll(/createHash\(\s*["'`]([^"'`]+)["'`]/g)) seen.hash.add(m[1]!);
      for (const m of s.matchAll(/createHmac\(\s*["'`]([^"'`]+)["'`]/g)) seen.hmac.add(m[1]!);
      for (const m of s.matchAll(/subtle\.digest\(\s*["'`]([^"'`]+)["'`]/g)) seen.digest.add(m[1]!);
      expect(s, `${f}: the legacy createCipher/createDecipher`).not.toMatch(/\bcreate(Cipher|Decipher)\(/);
      expect(s, `${f}: an algorithm name`).not.toMatch(
        /["'`](?:aes-\d+-(?:ecb|cbc|ctr)|aes-(?:cbc|ctr)|des|3des|des3|des-[\w-]+|rc4|md5|sha-?1|blowfish)["'`]/i,
      );
    }
    expect([...seen.cipher]).toEqual(["aes-256-gcm"]);
    expect([...seen.hash]).toEqual(["sha256"]);
    expect([...seen.hmac]).toEqual(["sha256"]);
    expect([...seen.digest].filter((d) => d !== "SHA-256")).toEqual([]);
  });

  it("NFR-15@poc FR 24: randomness for keys, tokens and nonces is the operating system's (randomBytes, randomUUID); Math.random appears only for retry jitter", () => {
    const users = sources.filter((f) => /Math\.random\(|\bMath\.random\b/.test(text(f)));
    for (const f of users) {
      const lines = text(f)
        .split("\n")
        .filter((l) => /Math\.random/.test(l) && !/^\s*(\*|\/\/)/.test(l));
      for (const line of lines)
        expect(`${f}: ${line}`).toMatch(/provider-client\.ts: .*options\.random \?\? Math\.random/);
    }
  });

  it("NFR-15@poc FR 24: passwords are hashed by the argon2 library, never by a hand-written scheme; no tables of a cipher are copied into the code", () => {
    const identity = text("apps/api/src/modules/identity/adapters/crypto.ts");
    expect(identity).toMatch(/@node-rs\/argon2/);
    for (const f of sources) {
      const s = text(f);
      expect(s, `${f}: an AES S-box`).not.toMatch(/0x63,\s*0x7c,\s*0x77,\s*0x7b/i);
      expect(s, `${f}: a SHA-256 round table`).not.toMatch(/0x428a2f98/i);
      expect(s, `${f}: a hand-written XOR of key bytes`).not.toMatch(
        /\bkey\[[^\]]+\]\s*\^\s*(?:data|plain|text|input|bytes)\[/,
      );
    }
  });

  it("NFR-15@poc FR 24: the crypto libraries the code depends on are the platform's and argon2 — nothing from a package of a kind `*-crypto` or `crypto-*`", () => {
    const manifests = tracked.filter((f) => /(^|\/)package\.json$/.test(f) && !f.includes("node_modules"));
    const names = manifests.flatMap((f) => {
      const p = JSON.parse(text(f)) as { dependencies?: object; devDependencies?: object };
      return Object.keys({ ...p.dependencies, ...p.devDependencies });
    });
    expect(
      names.filter((n) => /(^|[-/])(crypto|cipher|aes|sha\d*|md5|bcrypt)([-/]|$)|crypto-js|forge/.test(n)),
    ).toEqual([]);
  });
});

describe("NFR-15@poc FR 23: developers and agents work with synthetic data and sandboxes only", () => {
  it("NFR-15@poc FR 23: no environment file, key, certificate or credentials file is tracked", () => {
    const bad = tracked.filter((f) =>
      /(^|\/)\.env(\..+)?$/.test(f) && !/\.example$/.test(f)
        ? true
        : /\.(pem|key|p12|pfx|jks|keystore)$/.test(f) ||
          /(^|\/)(id_rsa|id_ed25519|credentials\.json|service-account[^/]*\.json)$/.test(f),
    );
    expect(bad).toEqual([]);
  });

  it("NFR-15@poc FR 23: every email address in the repository's code and fixtures is on a reserved domain (example.*, .test, .invalid, localhost)", () => {
    const reserved = /(^|\.)(example(\.(com|org|net|eu))?|test|invalid|localhost|example\.[a-z]+)$/;
    const offenders: string[] = [];
    for (const f of tracked.filter(
      (x) => /^(apps|packages|tools|infra)\//.test(x) && /\.(ts|tsx|mjs|json|csv|tf|yml|yaml)$/.test(x),
    )) {
      if (/(^|\/)(package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json)$/.test(f) || f.includes("node_modules"))
        continue;
      for (const m of text(f).matchAll(
        /[A-Za-z0-9._%+-]+@([A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)+)/g,
      )) {
        const domain = m[1]!.toLowerCase();
        if (/^[a-z]\.[a-z]$/.test(domain)) continue; // a one-letter placeholder such as a@b.c
        if (!reserved.test(domain) && !/\.(example|test|invalid)(\.[a-z]+)?$/.test(domain))
          offenders.push(`${f}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("NFR-15@poc FR 23: the generator that agents and tests draw their data from makes addresses on a reserved domain and the same data for the same seed", () => {
    const a = syntheticHouseholds("nfr-15-fr-23", 3);
    const b = syntheticHouseholds("nfr-15-fr-23", 3);
    expect(a).toEqual(b);
    const emails = JSON.stringify(a).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g) ?? [];
    for (const e of emails) expect(e).toMatch(/@[a-z0-9.-]*(example|test|invalid)[a-z.]*$/i);
  });

  it("NFR-15@poc FR 23: the key that tests and CI use is the fixed-label one, which the instance with real data refuses — no real key is in the repository", () => {
    const local = text("apps/api/src/platform/adapters/kms/local.ts");
    expect(local).toMatch(/NOT a secret/);
    expect(local).toMatch(/tests and CI only/);
  });
});

describe("NFR-15@poc FR 21: start-up and demo scripts never print a password or another secret", () => {
  const scripts = tracked.filter((f) =>
    /^apps\/api\/scripts\/[^/]+\.ts$/.test(f) && !isTest(f)
      ? true
      : /^tools\/(local-env|synthetic)\/(index|family)\.(mjs|ts)$/.test(f) ||
        /^tools\/local-env\/lib\/[^/]+\.mjs$/.test(f),
  );
  const SECRET =
    /\b(password|passwd|passphrase|secret|masterKey|keyBytes|privateKey|apiKey|token|dataKey|wrapped)\b/i;

  it("NFR-15@poc FR 21: no console or stream write in a start-up script has a password, secret, key or token among its values", () => {
    expect(scripts.length).toBeGreaterThan(8);
    const offenders: string[] = [];
    for (const f of scripts) {
      const s = text(f);
      for (const call of s.matchAll(
        /(?:console\.(?:log|info|warn|error|debug)|process\.std(?:out|err)\.write)\(([^;]*?)\);/gs,
      )) {
        // The values a call prints: the `${…}` parts of templates and the bare names; words inside quotes are text.
        const args = call[1]!;
        const values = [...args.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]!);
        const bare = args.replace(/`[^`]*`/g, "").replace(/"[^"]*"|'[^']*'/g, "");
        for (const v of [...values, bare])
          if (SECRET.test(v)) offenders.push(`${f}: ${call[0].slice(0, 90).replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("NFR-15@poc FR 21: the local-development script makes its role password for the run and says it is never printed; the local environment prints roles without passwords", () => {
    const dev = text("apps/api/scripts/local-dev.ts");
    expect(dev).toMatch(/randomBytes\(24\)\.toString\("hex"\)/);
    expect(dev).toMatch(/never printed/);
    expect(text("tools/local-env/index.mjs")).toMatch(/Roles \(no passwords\)/);
  });
});

describe("NFR-15@poc AC3 / NFR-01@poc FR 4: no bank or aggregator is called, no bank token is kept, and secrets stay on the server", () => {
  const apiSources = sources.filter((f) => f.startsWith("apps/api/") || f.startsWith("packages/"));
  const HOSTS = [
    "monobank",
    "privatbank",
    "privat24",
    "oschadbank",
    "pumb",
    "abank",
    "plaid",
    "nordigen",
    "gocardless",
    "saltedge",
    "truelayer",
    "tink.com",
    "yapily",
    "finverse",
    "powens",
    "belvo",
  ];

  it("NFR-15@poc AC3: no source names a bank's or an aggregator's host or SDK", () => {
    const offenders: string[] = [];
    for (const f of sources) {
      for (const m of text(f).matchAll(/https?:\/\/([A-Za-z0-9.-]+)|from "(@[^"]+|[^".][^"]*)"/g)) {
        const name = (m[1] ?? m[2])!.toLowerCase();
        if (HOSTS.some((h) => name.includes(h))) offenders.push(`${f}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("NFR-15@poc AC3: the hosts the server calls are the mail, CAPTCHA, breached-password and central-bank reference services only (NBU, ECB, Frankfurter) — public rates and the NBU registry, not an account of anyone", () => {
    const hosts = new Set<string>();
    for (const f of apiSources) {
      // A host built from the region is read whole, so that only Oracle's own domain passes after it.
      for (const m of text(f).matchAll(/https:\/\/([A-Za-z0-9.-]+(?:(?:\$\{\w+\}|<\w+>)[A-Za-z0-9.-]*)*)/g))
        hosts.add(m[1]!.toLowerCase().replace(/\$\{region\}/g, "<region>"));
    }
    const allowed = new Set([
      "api.resend.com",
      "challenges.cloudflare.com",
      // NFR-01@accounts FR 6: the breached-password range lookup; five hash characters leave.
      "api.pwnedpasswords.com",
      "bank.gov.ua",
      "www.ecb.europa.eu",
      // VAL-05@accounts FR 6: the public average of central banks' rates; only dates leave.
      "api.frankfurter.dev",
      "bank.example",
      "host",
      "app.example.org",
      "schemas.openxmlformats.org",
      // The OCI instance-principal token service, `https://auth.<region>.oraclecloud.com` (the region is read from the instance, C4).
      "auth.<region>.oraclecloud.com",
      // OCI Object Storage of our own cloud tenancy, `https://objectstorage.<region>.oraclecloud.com` (the erasure log, ADR-0013).
      "objectstorage.<region>.oraclecloud.com",
    ]);
    expect(
      [...hosts].filter((h) => !allowed.has(h) && !/\.(example|test|invalid)$|^example\./.test(h)),
    ).toEqual([]);
  });

  it("NFR-01@poc FR 4: the web client reads only the build variables meant for it — none of the server's secrets (keys, passwords, tokens) is named in it", () => {
    const web = tracked.filter((f) => f.startsWith("apps/web/src/") && code(f) && !isTest(f));
    const names = new Set<string>();
    for (const f of web) {
      const s = text(f);
      for (const m of s.matchAll(/import\.meta\.env\.([A-Z0-9_]+)/g)) names.add(m[1]!);
      for (const m of s.matchAll(/process\.env\.?\[?"?([A-Za-z0-9_]*)/g)) names.add(`process.env.${m[1]}`);
      const live = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(live, `${f}: a server variable in the client`).not.toMatch(
        /\bWS_[A-Z_]*(KEY|SECRET|PASSWORD|TOKEN)[A-Z_]*\b/,
      );
    }
    for (const n of names) expect(n).toMatch(/^(MODE|DEV|PROD|BASE_URL|SSR|VITE_[A-Z0-9_]+)$/);
  });
});
