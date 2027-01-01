import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { FLAGS, type Rollout } from "../../src/modules/feature-flags/index.ts";
import { parseFlagCommand } from "./flags-cli.ts";
import { DRAFT_STATES } from "../../src/modules/import-sessions/domain/index.ts";
import { E2E_FLAG_KEYS, E2E_TEST_STAGE_KEYS } from "../../test/e2e-support.ts";
import {
  DEV_DATABASE,
  WEB_PORT,
  busyPortsMessage,
  isPortFree,
  makeStopper,
  confirmationLink,
  databaseUrlFor,
  parseLocalDevArgs,
  parsePrompt,
  ENGINE_EMAIL,
  ENGINE_FLAG,
  NO_ACTOR,
  UNFINISHED_STATES,
  engineChangeMessage,
  engineFlagCommand,
  engineStateMessage,
  engineWorks,
  type EngineSpace,
  type EngineState,
  ROLES,
  localDevSettings,
  roleMailSink,
  localFiles,
  releaseFlagKeys,
  requiredOperationalFlagKeys,
  childExit,
  placesDir,
  placesDownload,
  placesEnv,
  roleEnv,
  roleErasure,
} from "./local-dev.ts";

const LINK_KEY = Buffer.alloc(32, 7).toString("base64");

describe("CICD-04 FR 1: pnpm local:dev — the whole app locally with one command", () => {
  it("takes only --fresh", () => {
    expect(parseLocalDevArgs([])).toEqual({ fresh: false });
    expect(parseLocalDevArgs(["--fresh"])).toEqual({ fresh: true });
    expect(() => parseLocalDevArgs(["--prod"])).toThrow(/unknown option/);
  });

  it("NFR-01@poc FR 2: --rotate-data-keys [--dry-run | --abort] runs the data-key rotation on the existing database, never with --fresh", () => {
    expect(parseLocalDevArgs(["--rotate-data-keys"])).toEqual({
      fresh: false,
      rotateDataKeys: { dryRun: false },
    });
    expect(parseLocalDevArgs(["--rotate-data-keys", "--dry-run"])).toEqual({
      fresh: false,
      rotateDataKeys: { dryRun: true },
    });
    expect(parseLocalDevArgs(["--rotate-data-keys", "--abort"])).toEqual({
      fresh: false,
      rotateDataKeys: { dryRun: false, abort: true },
    });
    expect(() => parseLocalDevArgs(["--dry-run"])).toThrow(/--rotate-data-keys/);
    expect(() => parseLocalDevArgs(["--abort"])).toThrow(/--rotate-data-keys/);
    expect(() => parseLocalDevArgs(["--rotate-data-keys", "--abort", "--dry-run"])).toThrow(
      /do not go together/,
    );
    expect(() => parseLocalDevArgs(["--fresh", "--rotate-data-keys"])).toThrow(/not with --fresh/);
  });

  it("uses its own persistent database on the same server", () => {
    expect(databaseUrlFor("postgres://u:p@127.0.0.1:5432/willowsum", DEV_DATABASE)).toBe(
      "postgres://u:p@127.0.0.1:5432/ws_dev",
    );
  });

  it("gives each role its own port and only synthetic providers and in-process telemetry", () => {
    const env = roleEnv({
      port: 41001,
      databaseUrl: "postgres://u:p@127.0.0.1:5433/ws_dev",
      password: "pw",
      modules: ["identity", "feature-flags"],
      path: "/bin",
      files: { kind: "directory", dir: "/state/files" },
      fileLinkKey: LINK_KEY,
      kmsKeyFile: "/home/owner/.config/willowsum/local-kms-key.json",
    });
    expect(env).toMatchObject({
      WS_PORT: "41001",
      WS_HOST: "127.0.0.1",
      WS_DB_HOST: "127.0.0.1",
      WS_DB_PORT: "5433",
      WS_DB_NAME: "ws_dev",
      WS_DB_SSL: "false",
      WS_DB_PASSWORD_IDENTITY: "pw",
      WS_DB_PASSWORD_FEATURE_FLAGS: "pw",
      WS_PROVIDER_MODE: "test",
      WS_TELEMETRY: "test",
      WS_TELEMETRY_ENVIRONMENT: "local",
      WS_ALLOWED_ORIGINS: "http://localhost:5173",
      WS_WEB_ORIGIN: "http://localhost:5173",
    });
    // The superuser's credentials never reach a role process (the worker's WS_ERASURE_ADMIN_URL alone, ACC-07: below).
    expect(JSON.stringify(env)).not.toContain("u:p");
    expect(env).not.toHaveProperty("DATABASE_URL");
  });

  it("every role gets the same file storage and link key: the API stores an import's original, the worker parses it", () => {
    const S3 = {
      WS_LOCAL_S3_PORT: "8333",
      WS_LOCAL_S3_REGION: "eu-local-1",
      WS_LOCAL_S3_BUCKET: "willowsum-files",
      WS_LOCAL_S3_ACCESS_KEY: "WSLOCALSYNTHETIC",
      WS_LOCAL_S3_SECRET_KEY: "synthetic-secret-value",
    };
    const filesOf = (files: ReturnType<typeof localFiles>) =>
      ROLES.map((_role, i) =>
        Object.fromEntries(
          Object.entries(
            roleEnv({
              port: 41000 + i,
              databaseUrl: "postgres://u:p@127.0.0.1:5433/ws_dev",
              password: "pw",
              modules: ["identity"],
              path: "/bin",
              files,
              fileLinkKey: LINK_KEY,
              kmsKeyFile: "/home/owner/.config/willowsum/local-kms-key.json",
            }),
          ).filter(([k]) => /^WS_(S3_|FILE)/.test(k)),
        ),
      );
    // With the S3 of `pnpm local:up`: every role on it, with the same key of signed links.
    const s3 = filesOf(localFiles(S3, "/state"));
    expect(s3[0]).toEqual({
      WS_S3_ENDPOINT: "http://127.0.0.1:8333",
      WS_S3_REGION: "eu-local-1",
      WS_S3_BUCKET: "willowsum-files",
      WS_S3_ACCESS_KEY_ID: "WSLOCALSYNTHETIC",
      WS_S3_SECRET_ACCESS_KEY: "synthetic-secret-value",
      WS_FILE_LINK_KEY: LINK_KEY,
    });
    expect(s3[1]).toEqual(s3[0]);
    expect(s3[2]).toEqual(s3[0]);
    // Without Docker: one directory of the run for every role, never each process's memory.
    const dir = filesOf(localFiles({}, "/state"));
    expect(dir[0]).toEqual({ WS_FILES_DIR: "/state/files", WS_FILE_LINK_KEY: LINK_KEY });
    expect(dir[1]).toEqual(dir[0]);
    expect(dir[2]).toEqual(dir[0]);
    // Half of the S3 settings is a mistake, said by name.
    expect(() => localFiles({ WS_LOCAL_S3_PORT: "8333" }, "/state")).toThrow(/WS_LOCAL_S3_SECRET_KEY/);
    expect(() => localFiles({ ...S3, WS_LOCAL_S3_PORT: "x" }, "/state")).toThrow(/WS_LOCAL_S3_PORT/);
  });

  it("turns on the operational flags a release flag requires (household.core under household.space-settings: GET /v1/space)", () => {
    const keys = requiredOperationalFlagKeys(FLAGS);
    expect(keys).toContain("household.core");
    expect(keys.every((k) => FLAGS[k as keyof typeof FLAGS].kind !== "release")).toBe(true);
    expect(
      requiredOperationalFlagKeys({
        a: { kind: "release", requires: "b" },
        b: { kind: "release", requires: "c" },
        c: { kind: "operational" },
        d: { kind: "operational" },
      }),
    ).toEqual(["c"]);
  });

  it("turns on every release flag and no operational one", () => {
    const keys = releaseFlagKeys(FLAGS);
    expect(keys).toContain("identity.sign-in");
    expect(keys).not.toContain("household.core");
    expect(keys.every((k) => FLAGS[k as keyof typeof FLAGS].kind === "release")).toBe(true);
  });

  it("ENG-08@engine FR 16: local:dev stores no state for the engine flag (it is on by default); e2e stores «test»", () => {
    expect(releaseFlagKeys(FLAGS)).not.toContain("import.reading-engine");
    expect(requiredOperationalFlagKeys(FLAGS)).not.toContain("import.reading-engine");
    expect(E2E_FLAG_KEYS).not.toContain("import.reading-engine");
    expect(E2E_FLAG_KEYS).toContain("data.import");
    expect(E2E_TEST_STAGE_KEYS).toEqual(["import.reading-engine"]);
  });

  it("prints the confirmation link in the letter's format and reads the prompt", () => {
    expect(confirmationLink("a/b")).toBe("http://localhost:5173/#/verify?token=a%2Fb");
    expect(parsePrompt("  anna@example.com ")).toEqual({ kind: "confirm", email: "anna@example.com" });
    expect(parsePrompt("limits")).toEqual({ kind: "limits" });
    expect(parsePrompt("   ")).toEqual({ kind: "none" });
  });
});

const space = (n: number, over: Partial<EngineSpace> = {}): EngineSpace => ({
  spaceId: `00000000-0000-4000-8000-00000000000${n}`,
  name: `Простір ${n}`,
  ownerId: `10000000-0000-4000-8000-00000000000${n}`,
  ownerEmail: `person${n}@example.com`,
  marked: false,
  unfinished: 0,
  ...over,
});
const share: Rollout = { stage: "share", percent: 1 };
const engineState = (
  spaces: readonly EngineSpace[],
  reading?: "off" | "test" | "all" | "share",
  over: EngineState["flags"] = new Map(),
): EngineState => ({
  spaces,
  flags: new Map<string, Rollout>([
    ["data.import", { stage: "all" }],
    ...(reading
      ? [[ENGINE_FLAG, reading === "share" ? share : { stage: reading }] as [string, Rollout]]
      : []),
    ...over,
  ]),
});

describe("ENG-08@engine FR 16: the engine commands of the pnpm local:dev prompt", () => {
  it("ENG-08@engine FR 16: reads `engine`, `engine on|off`; an email after them is refused; a lone email stays the link", () => {
    expect(parsePrompt("engine")).toEqual({ kind: "engine-state" });
    expect(parsePrompt(" Engine ON ")).toEqual({ kind: "engine", on: true });
    expect(parsePrompt("engine off")).toEqual({ kind: "engine", on: false });
    expect(parsePrompt("engine off  anna@example.com")).toEqual({ kind: "engine-email" });
    expect(parsePrompt("engine on a@example.com b@example.com")).toEqual({ kind: "engine-help" });
    expect(parsePrompt("engine maybe")).toEqual({ kind: "engine-help" });
    expect(parsePrompt("engine@example.com")).toEqual({ kind: "confirm", email: "engine@example.com" });
    expect(ENGINE_EMAIL).toContain("на всі простори цього комп'ютера");
    expect(ENGINE_EMAIL).toContain("Нічого не змінено");
  });

  it("counts the unfinished imports by the module's draft states", () => {
    expect(UNFINISHED_STATES).toEqual(DRAFT_STATES);
  });

  it("ENG-08@engine FR 16: on is rollout «all», off is «off», for all spaces; with no space yet the actor is nil", () => {
    const state = engineState([space(1), space(2)]);
    expect(engineFlagCommand(state, true)).toEqual([
      "rollout",
      ENGINE_FLAG,
      "all",
      "--actor",
      space(1).ownerId,
    ]);
    expect(engineFlagCommand(state, false)).toContain("off");
    expect(engineFlagCommand(engineState([]), false)).toEqual([
      "rollout",
      ENGINE_FLAG,
      "off",
      "--actor",
      NO_ACTOR,
    ]);
    expect(parseFlagCommand(engineFlagCommand(engineState([]), true))).toMatchObject({ kind: "rollout" });
  });

  it("ENG-08@engine FR 16: with nothing stored it is on; a stored «off» wins; data.import off keeps it off", () => {
    expect(engineWorks(engineState([space(1)]), space(1))).toBe(true);
    expect(engineWorks(engineState([space(1)], "off"), space(1))).toBe(false);
    const marked = space(1, { marked: true });
    expect(engineWorks(engineState([marked], "test"), marked)).toBe(true);
    expect(engineWorks(engineState([space(1)], "test"), space(1))).toBe(false);
    const noImport = engineState([space(1)], undefined, new Map([["data.import", { stage: "off" }]]));
    expect(engineWorks(noImport, space(1))).toBe(false);
    expect(engineStateMessage(noImport)).toContain("не працює, бо імпорт (data.import) вимкнений");
    expect(engineChangeMessage(noImport, true)).toContain("НЕ запрацює");
    expect(engineStateMessage(engineState([space(1)]))).toContain(
      "«Простір 1» (person1@example.com): новий рушій увімкнений",
    );
    expect(engineStateMessage(engineState([space(1)], "off"))).toContain("новий рушій вимкнений");
    expect(engineStateMessage(engineState([]))).toContain("увімкнений. Просторів ще немає.");
    expect(engineStateMessage(engineState([], "off"))).toContain("вимкнений. Просторів ще немає.");
  });

  it("ENG-08@engine FR 16: the answers name every space, its unfinished imports (a count) and the 15 seconds", () => {
    const spaces = [space(1, { unfinished: 2 }), space(2)];
    const on = engineChangeMessage(engineState(spaces, "all"), true);
    expect(on).toContain("«Простір 1» (person1@example.com) новий рушій увімкнений");
    expect(on).toContain("«Простір 2»");
    expect(on).toContain("Незавершених імпортів: 2.");
    expect(on).toContain("«Перечитати»");
    expect(on).toContain("15 секунд");
    const off = engineChangeMessage(engineState(spaces, "off"), false);
    expect(off).toContain("«Простір 1» (person1@example.com) знову старий рушій");
    expect(off).toContain("Незавершених імпортів: 2. Їх треба прочитати ще раз або скасувати");
    expect(engineChangeMessage(engineState([], "off"), false)).toContain("старий рушій");
  });
});

describe("CICD-04: stopping and busy ports", () => {
  it("a second stop waits for the first and returns only when it is done (a failed start never prints «running»)", async () => {
    const events: string[] = [];
    let finish!: () => void;
    const stop = makeStopper(async (code) => {
      events.push(`start ${code}`);
      await new Promise<void>((resolve) => (finish = resolve));
      events.push("done");
    });
    const first = stop(0);
    const second = stop(1).then(() => events.push("second returned"));
    await Promise.resolve();
    expect(events).toEqual(["start 0"]);
    finish();
    await Promise.all([first, second]);
    expect(events).toEqual(["start 0", "done", "second returned"]);
    expect(first).toBe(stop(2));
  });

  it("names every busy port in plain words and says nothing when all are free", async () => {
    expect(await busyPortsMessage([1, 2], async () => true)).toBe("");
    expect(await busyPortsMessage(undefined, async (port) => port !== WEB_PORT)).toMatch(
      /Порт 5173 зайнятий/,
    );
    const message = await busyPortsMessage([5174, 5173, 5175], async (port) => port === 5175);
    expect(message).toMatch(/Порт 5174 зайнятий іншою програмою\. Закрийте її/);
    expect(message).toMatch(/Порт 5173 зайнятий/);
    expect(message).not.toMatch(/5175/);
  });

  it("detects a real listener", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as { port: number };
    expect(await isPortFree(port)).toBe(false);
    await new Promise((resolve) => server.close(resolve));
    expect(await isPortFree(port)).toBe(true);
  });
});

describe("#1140: pnpm evaluator's mail sink reaches the api role only", () => {
  const SINK = "/tmp/ws-evaluator-0a1b2c/mail-sink.jsonl";
  const role = (mailSink?: string) =>
    roleEnv({
      port: 41001,
      databaseUrl: "postgres://u:p@127.0.0.1:5433/ws_t_evaluator_0a1b2c3d",
      password: "pw",
      modules: ["identity"],
      path: "/bin",
      files: { kind: "directory", dir: "/state/files" },
      fileLinkKey: LINK_KEY,
      kmsKeyFile: "/tmp/run/kms.json",
      ...(mailSink !== undefined ? { mailSink } : {}),
    });

  it("is read from WS_EVALUATOR_MAIL_SINK, an absolute path; unset or empty for a person's run", () => {
    expect(localDevSettings({ WS_EVALUATOR_MAIL_SINK: SINK }, "/state", "/key.json").mailSink).toBe(SINK);
    expect(localDevSettings({}, "/state", "/key.json").mailSink).toBeUndefined();
    expect(localDevSettings({ WS_EVALUATOR_MAIL_SINK: "" }, "/state", "/key.json").mailSink).toBeUndefined();
    expect(() => localDevSettings({ WS_EVALUATOR_MAIL_SINK: "sink.jsonl" }, "/state", "/key.json")).toThrow(
      /WS_EVALUATOR_MAIL_SINK: an absolute path/,
    );
  });

  it("the role environment carries it only when given, with the synthetic providers", () => {
    expect(role(SINK)).toMatchObject({ WS_EVALUATOR_MAIL_SINK: SINK, WS_PROVIDER_MODE: "test" });
    expect("WS_EVALUATOR_MAIL_SINK" in role()).toBe(false);
  });

  it("pnpm local:dev gives the sink to the api role only, never to the other roles", () => {
    for (const r of ROLES)
      expect(roleMailSink(r, { mailSink: SINK })).toEqual(r === "api" ? { mailSink: SINK } : {});
    expect(roleMailSink("api", {})).toEqual({});
  });
});

describe("ACC-07: «Очистити всі дані» is wired in pnpm local:dev (GET /v1/space/clear-data answered 500 INTERNAL: no erasure log)", () => {
  const ADMIN = "postgres://admin:supersecret@127.0.0.1:5432/ws_dev";
  const role = (name: string) =>
    roleEnv({
      port: 41001,
      databaseUrl: ADMIN,
      password: "pw",
      modules: ["identity"],
      path: "/bin",
      files: { kind: "directory", dir: "/state/files" },
      fileLinkKey: LINK_KEY,
      kmsKeyFile: "/home/owner/.config/willowsum/local-kms-key.json",
      ...roleErasure(name, { stateDir: "/state" }, ADMIN),
    });

  it("every role has the erasure log folder of the run, beside the files and outside the database", () => {
    for (const name of ROLES) expect(role(name)["WS_ERASURE_LOG_DIR"]).toBe("/state/erasure-log");
  });

  it("only the worker role gets the login that lets the erasure roles in", () => {
    for (const name of ROLES)
      if (name === "worker") expect(role(name)["WS_ERASURE_ADMIN_URL"]).toBe(ADMIN);
      else expect(role(name)).not.toHaveProperty("WS_ERASURE_ADMIN_URL");
  });

  it("the superuser's credentials reach no role but the worker, and the worker only in WS_ERASURE_ADMIN_URL", () => {
    for (const name of ROLES) {
      const rest = Object.fromEntries(
        Object.entries(role(name)).filter(([key]) => key !== "WS_ERASURE_ADMIN_URL"),
      );
      expect(JSON.stringify(rest)).not.toContain("supersecret");
      expect(JSON.stringify(rest)).not.toContain("admin:");
      expect(rest).not.toHaveProperty("DATABASE_URL");
    }
  });
});

describe("BUD-14@main-flows AC24: local:dev downloads the base of places beside the app", () => {
  it("into the state directory, which the roles are told of; WS_PLACES_DOWNLOAD=off — no download", () => {
    expect(placesDownload({}, "/repo", "/state")).toEqual([
      "/repo/tools/places/index.mjs",
      "download",
      "--dir",
      placesDir("/state"),
    ]);
    expect(placesDir("/state")).toBe("/state/places");
    expect(placesDownload({ WS_PLACES_DOWNLOAD: "off" }, "/repo", "/state")).toBeNull();
    // A cloud agent's container downloads only when told to.
    expect(placesDownload({ CLAUDE_CODE_REMOTE: "true" }, "/repo", "/state")).toBeNull();
    expect(
      placesDownload({ CLAUDE_CODE_REMOTE: "true", WS_PLACES_DOWNLOAD: "on" }, "/repo", "/state"),
    ).not.toBeNull();
    const env = (placesDirectory?: string) =>
      roleEnv({
        port: 1,
        databaseUrl: "postgres://u:p@127.0.0.1:5433/ws_dev",
        password: "pw",
        modules: ["categorization"],
        path: "/bin",
        files: { kind: "directory", dir: "/state/files" },
        fileLinkKey: LINK_KEY,
        kmsKeyFile: "/state/kms.key",
        ...(placesDirectory ? { placesDir: placesDirectory } : {}),
      });
    expect(env(placesDir("/state"))["WS_PLACES_DIR"]).toBe("/state/places");
    expect(env()).not.toHaveProperty("WS_PLACES_DIR");
  });
});

describe("BUD-14: the background download as a child of local:dev", () => {
  it("its end stops nothing; a failed one shows its last line, and while the app stops nothing is said", () => {
    expect(childExit(1, true, true)).toBe("ignore");
    expect(childExit(0, false, true)).toBe("ignore");
    expect(childExit(0, true, false)).toBe("ignore");
    expect(childExit(1, true, false)).toBe("report");
    expect(childExit(null, true, false)).toBe("report");
    expect(childExit(0, false, false)).toBe("stop");
  });

  it("gets PATH and, when set, the proxy and certificate variables, nothing else", () => {
    expect(placesEnv({ PATH: "/bin", DATABASE_URL: "postgres://x", GH_TOKEN: "x" })).toEqual({
      PATH: "/bin",
    });
    const network = {
      HTTPS_PROXY: "http://proxy.invalid:1",
      HTTP_PROXY: "http://proxy.invalid:2",
      NO_PROXY: "localhost",
      NODE_EXTRA_CA_CERTS: "/ca.crt",
      SystemRoot: "C:/Windows",
    };
    expect(placesEnv({ PATH: "/bin", HOME: "/h", ...network })).toEqual({ PATH: "/bin", ...network });
  });
});
