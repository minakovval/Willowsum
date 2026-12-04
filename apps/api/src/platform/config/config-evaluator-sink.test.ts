import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

/** #1140: `WS_EVALUATOR_MAIL_SINK` only for the synthetic mail adapter on a local run; refused elsewhere. */
const base = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "synthetic-synthetic-synthetic",
  WS_DB_CONTEXT_PASSWORD: "synthetic-synthetic-synthetic",
  WS_DB_PASSWORD_IDENTITY: "synthetic-synthetic-synthetic",
};
const SINK = "/tmp/ws-evaluator-0a1b2c/mail-sink.jsonl";
const live = {
  WS_PROVIDER_MODE: "live",
  WS_WEB_ORIGIN: "https://app.example.org",
  WS_CAPTCHA_SECRET: "synthetic-synthetic-synthetic",
  WS_MAIL_API_KEY: "synthetic-synthetic-synthetic",
  WS_MAIL_FROM: "Willowsum <no-reply@example.org>",
  WS_SIGNUP_ALLOWLIST: "olena.synthetic@example.test",
};

function variablesOf(fn: () => unknown): readonly string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.variables;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("#1140 evaluator mail sink configuration", () => {
  it("a local test-mode api takes the sink path", () => {
    expect(loadConfig({ ...base, WS_EVALUATOR_MAIL_SINK: SINK }, "api", ["identity"]).identity.mailSink).toBe(
      SINK,
    );
  });

  it("unset: no sink", () => {
    expect(loadConfig(base, "api", ["identity"]).identity.mailSink).toBeUndefined();
  });

  it("never with the live mail provider", () => {
    expect(
      variablesOf(() => loadConfig({ ...base, ...live, WS_EVALUATOR_MAIL_SINK: SINK }, "api", ["identity"])),
    ).toContain("WS_EVALUATOR_MAIL_SINK");
  });

  for (const environment of ["staging", "production"])
    it(`never in ${environment}`, () => {
      const deployed = { ...base, ...live, WS_TELEMETRY_ENVIRONMENT: environment, WS_TELEMETRY: "off" };
      expect(
        variablesOf(() => loadConfig({ ...deployed, WS_EVALUATOR_MAIL_SINK: SINK }, "api", ["identity"])),
      ).toContain("WS_EVALUATOR_MAIL_SINK");
    });

  it("only an absolute path", () => {
    expect(
      variablesOf(() => loadConfig({ ...base, WS_EVALUATOR_MAIL_SINK: "mail.jsonl" }, "api", ["identity"])),
    ).toContain("WS_EVALUATOR_MAIL_SINK");
  });
});
