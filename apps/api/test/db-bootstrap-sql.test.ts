// #2191: the server runs db:bootstrap from the committed file infra/server/db-bootstrap.sql (no tunnel, no password of
// postgres). It is generated from bootstrapSql(), the one text bootstrapDatabase runs; neither can change alone.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bootstrapSql } from "../src/platform/db/migrate.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("#2191 db:bootstrap on the server", () => {
  it("#2191: infra/server/db-bootstrap.sql is what db-bootstrap.ts --sql prints", () => {
    const script = fileURLToPath(new URL("../scripts/db-bootstrap.ts", import.meta.url));
    const printed = execFileSync(process.execPath, [script, "--sql"], { encoding: "utf8" });
    expect(read("../../../infra/server/db-bootstrap.sql")).toBe(printed);
    expect(printed.endsWith(bootstrapSql())).toBe(true);
  });
});
