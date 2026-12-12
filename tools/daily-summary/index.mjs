#!/usr/bin/env node
// Створено: 2026-12-12
// `node tools/daily-summary/index.mjs [--date YYYY-MM-DD] [--dry-run] [--repo owner/name]`
// Складає денний підсумок для власника і коментує #1669 (оновлює коментар цієї дати, якщо він є).
// Потрібен GITHUB_TOKEN (чи `gh`); без залежностей. docs/ops/daily-summary.md.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseRecords } from "../token-report/records.mjs";
import { TARGET_ISSUE, SESSIONS_ISSUE, compose, dayWindow, inDay, isDate, parseSessions, pendingTexts, plan, today } from "./lib.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

export function makeApi(env = process.env, fetchImpl = fetch) {
  const base = env.GITHUB_API_URL ?? "https://api.github.com";
  return async (path, { method = "GET", body } = {}) => {
    if (!env.GITHUB_TOKEN) {
      const args = ["api", path, "-X", method, ...(body ? ["--input", "-"] : [])];
      return JSON.parse(execFileSync("gh", args, { encoding: "utf8", input: body ? JSON.stringify(body) : undefined, maxBuffer: 64 << 20 }) || "null");
    }
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}

const attempt = async (fn) => {
  try {
    return { value: await fn() };
  } catch (e) {
    return { error: String(e.message ?? e).split("\n")[0].slice(0, 200) };
  }
};

async function pages(api, path, max = 5) {
  const all = [];
  for (let n = 1; n <= max; n++) {
    const part = await api(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${n}`);
    all.push(...part);
    if (part.length < 100) break;
  }
  return all;
}

/** Дані доби: кожна група окремо, збій однієї не ховає решту. */
export async function collect(api, repo, date, { readText = (p) => readFileSync(`${root}/${p}`, "utf8") } = {}) {
  const prs = await attempt(async () => {
    const { from } = dayWindow(date);
    const closed = [];
    for (let n = 1; n <= 5; n++) {
      const part = await api(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
      closed.push(...part);
      // відсортовано за оновленням: коли вся сторінка старша за початок доби, далі шукати нема чого
      if (part.length < 100 || part.every((p) => new Date(p.updated_at) < from)) break;
    }
    return closed.filter((p) => inDay(p.merged_at, date)).sort((a, b) => a.merged_at.localeCompare(b.merged_at));
  });
  const web = prs.error ? null : await attempt(async () => {
    const map = new Map();
    for (const p of prs.value) map.set(p.number, (await pages(api, `/repos/${repo}/pulls/${p.number}/files`, 10)).some((f) => f.filename.startsWith("apps/web/")));
    return map;
  });
  const sessions = await attempt(async () => parseSessions((await api(`/repos/${repo}/issues/${SESSIONS_ISSUE}`)).body));
  const records = await attempt(() => parseRecords(readText("docs/metrics/token-report.jsonl")));
  const prices = JSON.parse(readText("tools/token-report/prices.json"));
  const pending = await attempt(() => pendingTexts(readText("docs/design/ARTIFACTS.md")));
  return { prs, web, sessions, records, prices, pending };
}

/** Додає коментар чи оновлює коментар цієї дати. */
export async function publish(api, repo, date, text) {
  const comments = await pages(api, `/repos/${repo}/issues/${TARGET_ISSUE}/comments`, 20);
  const p = plan(comments, date);
  if (p.action === "update") {
    await api(`/repos/${repo}/issues/comments/${p.id}`, { method: "PATCH", body: { body: text } });
    return `оновлено коментар ${p.id}`;
  }
  const c = await api(`/repos/${repo}/issues/${TARGET_ISSUE}/comments`, { method: "POST", body: { body: text } });
  return `додано коментар ${c.id}`;
}

export async function main(argv, { api = makeApi(), out = (s) => process.stdout.write(`${s}\n`), readText } = {}) {
  const opts = { date: today(), dryRun: false, repo: process.env.GITHUB_REPOSITORY ?? "minakovval/Willowsum" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") opts.dryRun = true;
    else if (argv[i] === "--date") opts.date = argv[++i];
    else if (argv[i] === "--repo") opts.repo = argv[++i];
    else return out(`невідомий аргумент: ${argv[i]}`), 2;
  }
  if (!isDate(opts.date)) return out("--date: потрібен формат YYYY-MM-DD"), 2;
  const text = compose(opts.date, await collect(api, opts.repo, opts.date, readText ? { readText } : {}));
  if (opts.dryRun) return out(text), 0;
  out(await publish(api, opts.repo, opts.date, text));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
