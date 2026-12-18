#!/usr/bin/env node
// Створено: 2026-12-18
// PRC-02, A11 (АН-13): CLI of the agent-log archive. README.md next to this file. No network, never pushes.
import fs from "node:fs";
import { ROLES, archivePr, check, checkConfig, isDay, prune } from "./archive.mjs";

function parseArgs(argv) {
  const o = { run: [], _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) o._.push(a);
    else if (a === "--run") o.run.push(argv[++i]);
    else o[a.slice(2)] = argv[++i];
  }
  return o;
}

/** `role=a,log=/path,ms=1000,verdict=Ready`; a log path may not contain a comma. */
export function parseRun(s) {
  const r = {};
  for (const kv of (s ?? "").split(",")) {
    const i = kv.indexOf("=");
    if (i > 0) r[kv.slice(0, i)] = kv.slice(i + 1);
  }
  if (!ROLES.has(r.role) || !r.log) return null;
  if (r.ms !== undefined) r.ms = Number(r.ms);
  if (r.ms !== undefined && !Number.isFinite(r.ms)) return null;
  return r;
}

function loadConfig(o) {
  if (!o.config) return { errs: ["--config <file> is required"] };
  let c;
  try {
    c = JSON.parse(fs.readFileSync(o.config, "utf8"));
  } catch (e) {
    return { errs: [`--config: ${e.message}`] };
  }
  if (o["archive-dir"]) c.archiveDir = o["archive-dir"];
  const errs = checkConfig(c);
  return errs.length ? { errs } : { config: c };
}

export function main(argv, out = console.log, err = console.error) {
  const o = parseArgs(argv);
  const cmd = o._[0];
  const { config, errs } = loadConfig(o);
  if (errs) return errs.forEach((e) => err(e)), 2;
  if (cmd === "archive") {
    const runs = o.run.map(parseRun);
    if (!o.pr || !isDay(o.merged) || !runs.length || runs.includes(null)) {
      err("archive --config <file> --pr <n> --merged YYYY-MM-DD --run role=<a|r|s|f|c>,log=<path>[,ms=<n>][,verdict=<text>] …");
      return 2;
    }
    const { index, errors } = archivePr({ config, pr: Number(o.pr), merged: o.merged, runs });
    errors.forEach((e) => err(e));
    if (index) out(`PR ${index.pr}: ${index.runs.filter((e) => e.archived).length} archived, ${index.runs.filter((e) => e.skipped).length} numbers only, ${errors.length} failed`);
    return errors.length ? 1 : 0;
  }
  if (cmd === "prune") {
    const today = o.today ?? new Date().toISOString().slice(0, 10);
    if (!isDay(today)) return err("--today YYYY-MM-DD"), 2;
    const { removed } = prune({ config, today });
    out(`pruned ${removed.length} part(s)`);
    return 0;
  }
  if (cmd === "check") {
    const prs = (o.prs ?? "").split(",").filter(Boolean).map(Number);
    if (!isDay(o.day) || !prs.length || prs.some((n) => !Number.isInteger(n) || n <= 0)) {
      err("check --config <file> --day YYYY-MM-DD --prs <n,n,…> (PRs merged that day)");
      return 2;
    }
    const { missing } = check({ config, day: o.day, prs });
    for (const m of missing) out(`#${m.pr}: ${m.why}`);
    out(`${o.day}: ${prs.length - missing.length}/${prs.length} archived`);
    return missing.length ? 1 : 0;
  }
  err("commands: archive | prune | check (README.md)");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
