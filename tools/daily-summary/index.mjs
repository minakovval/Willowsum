#!/usr/bin/env node
// Створено: 2026-12-12
// `node tools/daily-summary/index.mjs [--date YYYY-MM-DD] [--dry-run] [--repo owner/name]`
// Складає денний підсумок для власника і коментує #1669 (оновлює коментар цієї дати, якщо він є).
// Потрібен GITHUB_TOKEN (чи `gh`); без залежностей. docs/ops/daily-summary.md.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseRecords } from "../token-report/records.mjs";
import { BOT_LOGIN, TARGET_ISSUE, SESSIONS_ISSUE, compose, dayWindow, inDay, isDate, parseSessions, plan, today } from "./lib.mjs";
import { STATE_ISSUE, isDoneComment, weightyDecisions } from "./rules.mjs";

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
const LOG_DIR = "docs/decisions/log";
const listLogs = () => readdirSync(`${root}/${LOG_DIR}`);

export async function collect(api, repo, date, { readText = (p) => readFileSync(`${root}/${p}`, "utf8"), listDir = listLogs } = {}) {
  const found = await attempt(async () => {
    const { from } = dayWindow(date);
    const closed = [];
    let truncated = false;
    for (let n = 1; n <= 5; n++) {
      const part = await api(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
      closed.push(...part);
      // відсортовано за оновленням: коли вся сторінка старша за початок доби, далі шукати нема чого
      if (part.length < 100 || part.every((p) => new Date(p.updated_at) < from)) break;
      if (n === 5) truncated = true; // п'ята повна сторінка, а до початку доби не дійшли
    }
    return { list: closed.filter((p) => inDay(p.merged_at, date)).sort((a, b) => a.merged_at.localeCompare(b.merged_at)), truncated };
  });
  const prs = found.error ? found : { value: found.value.list, truncated: found.value.truncated };
  const web = prs.error ? null : await attempt(async () => {
    const map = new Map();
    for (const p of prs.value) map.set(p.number, (await pages(api, `/repos/${repo}/pulls/${p.number}/files`, 10)).some((f) => f.filename.startsWith("apps/web/")));
    return map;
  });
  const sessions = await attempt(async () => parseSessions((await api(`/repos/${repo}/issues/${SESSIONS_ISSUE}`)).body));
  const records = await attempt(() => parseRecords(readText("docs/metrics/token-report.jsonl")));
  const prices = JSON.parse(readText("tools/token-report/prices.json"));
  return { prs, web, sessions, records, prices, rules: await collectRules(api, repo, date, prs, { readText, listDir }) };
}

/** Дані розділу «Правила: що потребує дії» (rules.mjs); кожна група окремо. */
export async function collectRules(api, repo, date, prs, { readText = (p) => readFileSync(`${root}/${p}`, "utf8"), listDir = listLogs } = {}) {
  const { from } = dayWindow(date);
  const issues = await attempt(() => pages(api, `/repos/${repo}/issues?state=all&since=${from.toISOString()}`, 5));
  const mainCheck = await attempt(async () => {
    const open = (await pages(api, `/repos/${repo}/issues?labels=main-check&state=open`, 2)).filter((i) => !i.pull_request);
    for (const i of open) i.doneLine = (await pages(api, `/repos/${repo}/issues/${i.number}/comments`, 3)).some(isDoneComment);
    return open;
  });
  const run = (file) => attempt(async () => (await api(`/repos/${repo}/actions/workflows/${file}/runs?branch=main&event=schedule&status=completed&per_page=1`)).workflow_runs?.[0] ?? null);
  const runs = { e2e: await run("e2e-main.yml"), evaluator: await run("evaluator.yml") };
  const state = await attempt(() => api(`/repos/${repo}/issues/${STATE_ISSUE}`));
  const openPrs = await attempt(async () => (await pages(api, `/repos/${repo}/pulls?state=open`, 3)).map((p) => p.number));
  // файли журналу з датою доби в назві: рішення зазвичай записують у файл того ж дня
  const decisions = await attempt(async () => weightyDecisions(listDir().filter((f) => f.startsWith(date) && f.endsWith(".md")).map((file) => ({ file, md: readText(`${LOG_DIR}/${file}`) })), date));
  const tokenComments = prs.error ? prs : await attempt(async () => {
    const map = new Map();
    for (const p of prs.value) map.set(p.number, (await pages(api, `/repos/${repo}/issues/${p.number}/comments`, 3)).map((c) => c.body));
    return map;
  });
  return { prs, issues, mainCheck, runs, state, openPrs, tokenComments, decisions };
}

/** Додає коментар чи оновлює коментар цієї дати. */
export async function publish(api, repo, date, text, author = BOT_LOGIN) {
  const comments = await pages(api, `/repos/${repo}/issues/${TARGET_ISSUE}/comments`, 20);
  const p = plan(comments, date, author);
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
  // у Actions пише github-actions[bot]; локально (gh чи власний токен) — власник токена
  const author = process.env.GITHUB_ACTIONS === "true" ? BOT_LOGIN : (await api("/user")).login;
  out(await publish(api, opts.repo, opts.date, text, author));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
