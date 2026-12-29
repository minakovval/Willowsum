import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { FLAGS } from "../../src/modules/feature-flags/index.ts";
import { DRAFT_STATES } from "../../src/modules/import-sessions/domain/index.ts";
import { E2E_FLAG_KEYS } from "../../test/e2e-support.ts";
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
  ENGINE_FLAG,
  UNFINISHED_STATES,
  chooseEngineSpaces,
  engineChangeMessage,
  engineFlagCommands,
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

  it("ENG-08@engine FR 16: no setup that opens every function turns on a flag switched on by hand", () => {
    expect(FLAGS["import.reading-engine"].byHand).toBe(true);
    expect(releaseFlagKeys(FLAGS)).not.toContain("import.reading-engine");
    expect(E2E_FLAG_KEYS).not.toContain("import.reading-engine");
    expect(E2E_FLAG_KEYS).toContain("data.import");
    expect(
      requiredOperationalFlagKeys({
        a: { kind: "release", requires: "b" },
        b: { kind: "operational", byHand: true },
        c: { kind: "release", byHand: true, requires: "d" },
        d: { kind: "operational" },
      }),
    ).toEqual([]);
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
const engineState = (
  spaces: readonly EngineSpace[],
  reading: "off" | "test" | "all" | "share" = "off",
  over: EngineState["flags"] = new Map(),
): EngineState => ({
  spaces,
  flags: new Map([
    ["data.import", { stage: "all" }],
    [ENGINE_FLAG, reading === "share" ? { stage: "share", percent: 1 } : { stage: reading }],
    ...over,
  ]),
});

describe("ENG-08@engine FR 16: the engine commands of the pnpm local:dev prompt", () => {
  it("reads `engine`, `engine on|off [email]`; a lone email stays the confirmation link", () => {
    expect(parsePrompt("engine")).toEqual({ kind: "engine-state" });
    expect(parsePrompt(" Engine ON ")).toEqual({ kind: "engine", on: true });
    expect(parsePrompt("engine off  anna@example.com")).toEqual({
      kind: "engine",
      on: false,
      email: "anna@example.com",
    });
    expect(parsePrompt("engine maybe")).toEqual({ kind: "engine-help" });
    expect(parsePrompt("engine on a@example.com b@example.com")).toEqual({ kind: "engine-help" });
    expect(parsePrompt("engine@example.com")).toEqual({ kind: "confirm", email: "engine@example.com" });
  });

  it("counts the unfinished imports by the module's draft states", () => {
    expect(UNFINISHED_STATES).toEqual(DRAFT_STATES);
  });

  it("without an email takes the only space; with several changes nothing and lists the emails", () => {
    expect(chooseEngineSpaces([space(1)])).toEqual({ spaces: [space(1)] });
    const several = chooseEngineSpaces([space(1), space(2)]);
    expect("refusal" in several && several.refusal).toMatch(
      /Нічого не змінено.*person1@example\.com, person2@example\.com/,
    );
    const unknown = chooseEngineSpaces([space(1)], "nobody@example.com");
    expect("refusal" in unknown && unknown.refusal).toMatch(/nobody@example\.com\. Нічого не змінено/);
    expect("refusal" in chooseEngineSpaces([])).toBe(true);
  });

  it("with an email takes every space that person owns, whatever the letter case", () => {
    const two = [space(1), space(2, { ownerEmail: "person1@example.com" }), space(3)];
    expect(chooseEngineSpaces(two, "Person1@example.com")).toEqual({ spaces: two.slice(0, 2) });
  });

  it("«on» moves the flag to «test» only from «off», never lowering «share» or «all»; «off» only unmarks", () => {
    const one = space(1);
    const mark = ["test-space", one.spaceId, "on", "--actor", one.ownerId];
    expect(engineFlagCommands(engineState([one]), [one], true)).toEqual([
      ["rollout", ENGINE_FLAG, "test", "--actor", one.ownerId],
      mark,
    ]);
    expect(engineFlagCommands({ spaces: [one], flags: new Map() }, [one], true)).toHaveLength(2);
    for (const stage of ["test", "share", "all"] as const)
      expect(engineFlagCommands(engineState([one], stage), [one], true)).toEqual([mark]);
    expect(engineFlagCommands(engineState([one], "test"), [one], false)).toEqual([
      ["test-space", one.spaceId, "off", "--actor", one.ownerId],
    ]);
  });

  it("the new engine works only with its flag and data.import on for the space", () => {
    const marked = space(1, { marked: true });
    expect(engineWorks(engineState([marked], "test"), marked)).toBe(true);
    expect(engineWorks(engineState([space(1)], "test"), space(1))).toBe(false);
    const noImport = engineState([marked], "test", new Map([["data.import", { stage: "off" }]]));
    expect(engineWorks(noImport, marked)).toBe(false);
    expect(engineStateMessage(noImport)).toContain("не працює, бо імпорт (data.import) вимкнений");
    expect(engineChangeMessage(noImport, noImport, [marked], true)).toContain("НЕ запрацює");
    expect(engineStateMessage(engineState([marked], "test"))).toContain(
      "«Простір 1» (person1@example.com): новий рушій увімкнений",
    );
    expect(engineStateMessage(engineState([space(1)]))).toContain("новий рушій вимкнений");
  });

  it("«on» says the 15 seconds, what happens to unfinished imports, other test functions and other spaces", () => {
    const targets = [space(1, { unfinished: 2 })];
    const before = engineState([...targets, space(2, { marked: true })]);
    const after = engineState(
      [space(1, { unfinished: 2, marked: true }), space(2, { marked: true })],
      "test",
      new Map([["debts.payoff", { stage: "test" }]]),
    );
    const message = engineChangeMessage(before, after, targets, true);
    expect(message).toContain("новий рушій увімкнений");
    expect(message).toContain("Незавершених імпортів: 2.");
    expect(message).toContain("«Перечитати»");
    expect(message).toContain("увімкнувся ще й тут (ці простори вже були тестовими): «Простір 2»");
    expect(message).toContain("інші функції: debts.payoff");
    expect(message).toContain("15 секунд");
  });

  it("«off» asks to read unfinished imports again, and never claims a switch off under «all» or «share»", () => {
    const one = space(1, { unfinished: 3 });
    const off = (stage: "test" | "all" | "share", marked: boolean) =>
      engineChangeMessage(
        engineState([space(1, { marked: true })], stage),
        engineState([{ ...one, marked }], stage),
        [one],
        false,
      );
    expect(off("test", false)).toContain("знову старий рушій");
    expect(off("test", false)).toContain("Незавершених імпортів: 3. Їх треба прочитати ще раз або скасувати");
    expect(off("all", false)).toContain("це НЕ вимкнуло новий рушій");
    expect(off("all", false)).not.toContain("знову старий рушій");
    expect(off("share", false)).toContain("сама позначка його не вимикає");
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
