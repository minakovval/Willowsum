#!/usr/bin/env node
// PRC-02 (owner, 2026-12-06, docs/decisions/log/2026-12-06-owner-dashboard-redesign.md): writes state.json for the
// owner dashboard (index.html): focus, open owner questions with options, the current release, pace, actual SP and
// the price of 1 SP, where the money went (development / lead / processes / defects), releases by phase, cloud,
// risks and token cost.
//   node tools/progress-dashboard/state.mjs --dashboard <dashboard.json> --out <state.json> [--prev <previous state.json>]
// Reads the repository (docs/plans, docs/metrics, tags, `git log` of main) and, with `gh api` GET only, issue #180
// (the session ledger), the merged and open PRs and the `bug` / `tech-debt` / `follow-up` issues. Writes only --out.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { applyCorrections, fileKind, leadView, costOf as priceOf } from '../token-report/records.mjs';
import * as L from './state-lib.mjs';
import { loadRegister } from '../screenshots/batch-register-lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
if (!args.out || !args.dashboard) { console.error('usage: state.mjs --dashboard <dashboard.json> --out <state.json>'); process.exit(2); }
const R = (p) => readFileSync(p, 'utf8');
const sh = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', maxBuffer: 256 << 20 });
const gh = (path) => JSON.parse(sh('gh', ['api', path]));
const ghAll = (path) => JSON.parse(sh('gh', ['api', '--paginate', '--slurp', path])).flat();
const DAY = L.DAY;
const REPO = process.env.GH_REPO || process.env.GITHUB_REPOSITORY || 'minakovval/Willowsum';

const pub = JSON.parse(R(args.dashboard));
const block = (id) => pub.blocks.find((b) => b.id === id)?.markdown ?? [];
const now = new Date(pub.asOf ?? Date.now());
const sha = sh('git', ['rev-parse', '--short', 'HEAD']).trim();
const tags = new Set(sh('git', ['tag']).split('\n'));

// ---- GitHub ----
const ledger = gh('repos/{owner}/{repo}/issues/180').body ?? '';
const bugLike = new Set();
const bugs = [];
for (const i of ghAll('repos/{owner}/{repo}/issues?labels=bug&state=all&per_page=100')) {
  bugLike.add(i.number);
  if (!i.pull_request) bugs.push({ n: i.number, opened: i.created_at, closed: i.closed_at });
}
// answers the owner sent from the page (owner-answer) and the weekly-limit readings (owner-limit): by the label, and the
// owner's own issues of the last 60 days that carry the page's marker, because an issue opened on GitHub can lose its
// label (#1298, the mobile site drops the `labels` of issues/new); another account's issue is never read as the owner's
const keysOf = (b) => (b ?? '').match(/<!-- owner-key: (.*?) -->/u)?.[1].split(' ') ?? [];
const ownerRecent = ghAll(`repos/{owner}/{repo}/issues?creator={owner}&state=all&since=${new Date(now - 60 * DAY).toISOString()}&per_page=100`);
const answers = L.ownerIssues(ghAll('repos/{owner}/{repo}/issues?labels=owner-answer&state=all&per_page=100'), ownerRecent, '<!-- owner-key: ')
  .filter((i) => now - new Date(i.created_at) <= 60 * DAY)
  .map((i) => ({ n: i.number, title: i.title, state: i.state, created: i.created_at, closed: i.closed_at, comments: i.comments, keys: keysOf(i.body), by: i.user?.login ?? null, app: !!i.performed_via_github_app, reason: i.state_reason ?? null }));
const limitReads = L.ownerIssues(ghAll('repos/{owner}/{repo}/issues?labels=owner-limit&state=all&per_page=100'), ownerRecent, '<!-- owner-limit ')
  .map((i) => ({ at: i.created_at, pct: Number((i.body ?? '').match(/<!-- owner-limit (\d+(?:\.\d+)?) -->/u)?.[1]) })).filter((x) => x.pct > 0 && x.pct <= 100);
const closedPrs = ghAll('repos/{owner}/{repo}/pulls?state=closed&per_page=100');
const unmerged = closedPrs.filter((p) => !p.merged_at && now - new Date(p.closed_at) <= 7 * DAY).map((p) => ({ n: p.number, title: p.title, opened: p.created_at, closed: p.closed_at }));
const merged = closedPrs.filter((p) => p.merged_at)
  .map((p) => ({ number: p.number, title: p.title, body: p.body ?? '', merged_at: p.merged_at }));
const openRaw = ghAll('repos/{owner}/{repo}/pulls?state=open&per_page=100');
const openPrs = openRaw.map((p) => ({ n: p.number, title: p.title, draft: p.draft, hours: Math.round((now - new Date(p.updated_at)) / 36e5) }));
// ---- stuck PRs: waiting for the owner, red CI, or no movement for 2 days ----
const stuck = L.stuckPrs(openRaw, (p) => gh(`repos/{owner}/{repo}/commits/${p.head.sha}/check-runs?per_page=100`).check_runs, now);
// D2 (Д-11): the state of `main`: the newest run of each check on the head of main; a failed read is «unknown», never green.
// Д-10: decision cards in project threads that wait for the owner, from the block in the body of #179 (count and age only).
const chat = (() => {
  try { return L.chatWaits(gh('repos/{owner}/{repo}/issues/179').body, now); } catch { return null; }
})();
const mainState = (() => {
  try { return L.mainState(gh('repos/{owner}/{repo}/commits/main/check-runs?per_page=100').check_runs); } catch { return null; }
})();

// ---- journal, plans, register ----
// read as token-report reads it: a correction line (the retro step split, #1505) replaces the record it names
const journal = applyCorrections(R('docs/metrics/token-report.jsonl').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const prRecs = journal.filter((r) => r.kind === 'pr');
// a journal record's «plan» is read as a body line, so «wave-8.md №5 (частина 1)» is a part there too
const planRefs = [...prRecs.filter((r) => r.plan).map((r) => L.planRefOf(`Рядок плану: ${r.plan}`)), ...merged.map((p) => L.planRefOf(p.body))];

const releasesMd = R('docs/plans/releases.md');
const rels = L.parseReleases(releasesMd);
const KEYS = rels.map((r) => r.key);
const register = R('docs/plans/owner-questions-later.md');
const TYPEORDER = { П: 0, Р: 1, Т: 2, В: 3, У: 4 };
const questions = L.parseRegister(register).map((q) => {
  const row = register.split('\n').find((l) => l.startsWith(`| ${q.id} |`)) ?? '';
  const seen = [...(row.match(/\d{4}-\d\d-\d\d/g) ?? []).map((d) => `${d}T12:00:00Z`),
    sh('git', ['log', '--reverse', '--format=%cI', '-S', q.id, 'HEAD', '--', 'docs/plans']).trim().split('\n')[0]].filter(Boolean).sort((a, b) => new Date(a) - new Date(b));
  return { ...q, since: seen[0] ?? null, days: seen[0] ? Math.floor((now - new Date(seen[0])) / DAY) : null };
}).sort((a, b) => (a.blocking === b.blocking ? 0 : a.blocking ? -1 : 1) || KEYS.indexOf(a.release) - KEYS.indexOf(b.release)
  || TYPEORDER[a.type] - TYPEORDER[b.type] || (b.days ?? 0) - (a.days ?? 0));
const openQ = new Set(questions.filter((q) => q.blocking).map((q) => q.id));

const match = L.releaseMatcher(rels);
const waveFiles = readdirSync('docs/plans').map((f) => f.match(/^(poc-wave|wave)-(\d+)\.md$/)).filter(Boolean).sort((a, b) => a[2] - b[2]);
const waveRows = [];
for (const [file, kind, n] of waveFiles) {
  const created = sh('git', ['log', '--diff-filter=A', '--format=%as', '-1', '--', `docs/plans/${file}`]).trim();
  for (const w of L.parseWave(R(`docs/plans/${file}`), file, match)) {
    waveRows.push({ ...w, wave: `Хвиля ${n}`, created, rel: kind === 'poc-wave' ? 'poc' : w.rel,
      closed: kind === 'poc-wave' || w.done, needsOwner: w.waitsOwner || L.qIdsIn(w.note).some((q) => openQ.has(q)) });
  }
}
// card row ids («release-main-flows.md G10») name wave rows; the last part of a row closes it, earlier parts leave it partial
const rowAlias = L.rowAliases(waveRows);
const rowKeyOf = (body) => { const k = L.planRowOf(body); return k ? rowAlias.get(k) ?? k : null; };
const rowsBy = L.rowClosure(planRefs, rowAlias);
for (const w of waveRows) {
  const k = `${w.file} ${w.row}`;
  if (rowsBy.closed.has(k)) w.closed = true;
  else if (!w.closed && rowsBy.partial.has(k)) w.partial = [...new Set(rowsBy.partial.get(k).sort((a, b) => a.part - b.part).map((r) => (r.of ? `${r.part} з ${r.of}` : String(r.part))))];
}
const hasCard = (key) => existsSync(`docs/plans/release-${key}.md`);
const reqOf = (key) => { const r = rels.find((x) => x.key === key); return (r?.items.match(/\b[A-Z]{2,4}-\d+\b/) ?? (hasCard(key) ? R(`docs/plans/release-${key}.md`) : '').match(/\b[A-Z]{2,4}-\d+\b/))?.[0]; };
const cardRowsCache = new Map();
const cardRows = (key) => { if (!cardRowsCache.has(key)) { const req = hasCard(key) && reqOf(key); cardRowsCache.set(key, req ? L.parseCardRows(R(`docs/plans/release-${key}.md`), key, req, merged.map((p) => p.title)) : []); } return cardRowsCache.get(key); };
// a release with no wave rows takes its dev rows from the «Рядки наперед» table of its card
const rowsOf = (key) => { const w = waveRows.filter((x) => x.rel === key); return w.some((x) => x.phase === 'dev') ? w : [...w, ...cardRows(key)]; };
const statuses = L.releaseStatus(rels, tags, rowsOf, hasCard);
const sum = (xs) => xs.reduce((a, w) => a + w.sp, 0);

// ---- runway: open rows of every wave of a release not yet released (waves belong to releases since wave 8, so
// «the two newest waves» left out the current release, 2026-12-12) ----
// Pace (`pace7`, `perDay`, `days`, `paceFrom`) is filled in below, once each merged PR has its actual SP.
const runway = L.runwayOf(waveRows, rels, statuses);
const freeSp = runway.freeSp;

// ---- current release ----
const releases = rels.map((r, i) => ({ ...r, status: statuses[i] }));
const cur = releases.find((r) => r.status === 'active') ?? releases.find((r) => r.status === 'closing') ?? releases.find((r) => r.status !== 'done');
const curRows = rowsOf(cur.key).filter((r) => r.rel === cur.key && !(r.file.startsWith('poc-')));
const card = hasCard(cur.key) ? R(`docs/plans/release-${cur.key}.md`) : '';
const current = {
  key: cur.key, name: cur.name, goal: L.clean(card.match(/\*\*Мета:\*\*\s*([^\n]+(?:\n[^\n#][^\n]*)*)/u)?.[1].replace(/\s+/g, ' ') ?? ''),
  spDone: sum(curRows.filter((r) => r.closed)), spTotal: sum(curRows), rowsDone: curRows.filter((r) => r.closed).length, rowsTotal: curRows.length,
  open: curRows.filter((r) => !r.closed).map((r) => ({ row: `${r.file.replace('.md', '')} · ${r.row}`, title: r.title, sp: r.sp, needsOwner: r.needsOwner, parts: r.partial ?? null })),
};

// ---- PoC exit conditions (dashboard.json, block exit-poc) ----
const exitRows = block('exit-poc').map(L.cells).filter((c) => c.length === 4 && /^\d\./.test(c[0]));
const actionsAll = exitRows.map((c) => ({ what: L.clean(c[0].replace(/^\d\.\s*/, '')), status: c[1] }));
const actions = exitRows.filter((c) => c[1] !== 'виконано').map((c) => ({ cond: c[0].match(/^\d+/)[0], what: L.clean(c[0].replace(/^\d+\.\s*/, '')),
  owner: /[Вв]ласник|local:backup/u.test(c[0] + c[3]) && !/агента/u.test(c[0]) }));
const pocTag = tags.has('release-poc');

// ---- cost: the session ledger of #180, then the journal for the days after it (owner, 2026-12-11) ----
const prices = JSON.parse(R('tools/token-report/prices.json'));
const costOf = (t) => priceOf(t, prices); // null for an unknown model family: its PR has no sum, never $0
const ledgerSessions = L.parseSessions(ledger);
const ledgerEnd = ledgerSessions.length ? new Date(Math.max(...ledgerSessions.map((s) => +s.end))).toISOString().slice(0, 10) : '';
const others = L.otherSessions(journal, now, (t) => priceOf(t, prices));
const sessions = [...ledgerSessions, ...L.journalSessions(leadView(journal), ledgerEnd, (t) => priceOf(t, prices), now), ...others];
const days = L.spreadDays(sessions, now);
const first = [...days.keys()][0] ?? now.toISOString().slice(0, 10);
const fileSnaps = R('docs/metrics/limit-snapshots.jsonl').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const snaps = [...fileSnaps, ...limitReads.map((x) => ({ schema: 1, at: x.at, weeklyUsedPct: x.pct, resetAt: fileSnaps.at(-1).resetAt, note: 'з дашборда' }))].sort((a, b) => a.at.localeCompare(b.at));
const limit = snaps.at(-1);
let reset = Date.parse(limit.resetAt);
while (reset - 7 * DAY > +now) reset -= 7 * DAY;
while (reset <= +now) reset += 7 * DAY;
const lastReset = new Date(reset - 7 * DAY);
// The part of each session after the reset (a journal day starts at 00:00 UTC, the reset is at 02:00).
const since = sessions.filter((s) => s.end > lastReset).map((s) => {
  const f = s.start >= lastReset ? 1 : (s.end - lastReset) / Math.max(1, s.end - s.start);
  return { usd: s.usd == null ? null : s.usd * f, tok: s.tok == null ? null : s.tok * f };
});
const daily = [...days].map(([k, v]) => [k, Math.round(v.usd * 10) / 10, Math.round(v.tok) / 1000, v.gap]);
const last7 = daily.filter(([k]) => now - new Date(`${k}T00:00:00Z`) <= 7 * DAY && now - new Date(`${k}T00:00:00Z`) > 0);
const gapDays = daily.filter((d) => d[3]).map((d) => d[0]);
const cost = {
  usdTotal: sessions.reduce((a, s) => a + (s.usd ?? 0), 0), tokTotal: sessions.reduce((a, s) => a + (s.tok ?? 0), 0) / 1000,
  usdSinceReset: since.reduce((a, s) => a + (s.usd ?? 0), 0), tokSinceReset: since.reduce((a, s) => a + (s.tok ?? 0), 0) / 1000,
  lastReset: lastReset.toISOString(), nextReset: new Date(reset).toISOString(), limitPct: limit.weeklyUsedPct, limitAt: limit.date,
  // the lead's ledger and journal: an «other» session of today ends now and would hide how far the ledger lags
  recordedUntil: sessions.some((s) => !s.other) ? new Date(Math.max(...sessions.filter((s) => !s.other).map((s) => +s.end))).toISOString() : null,
  gapSessions: sessions.filter((s) => s.usd == null).length, gapFrom: gapDays[0] ?? null, gapTo: gapDays.at(-1) ?? null, first,
  usdPerDay7: last7.reduce((a, d) => a + d[1], 0) / Math.max(1, last7.length), daily,
  resets: daily.map((d) => d[0]).filter((k) => Math.round((Date.parse(`${k}T00:00:00Z`) - Date.parse(lastReset.toISOString().slice(0, 10))) / DAY) % 7 === 0),
};

// ---- actual SP of every merged PR, and where the money went ----
const lines = L.linesByPr(sh('git', ['log', 'HEAD', '--first-parent', '--numstat', '--format=@%s']), fileKind);
for (const p of merged) { p.lines = lines.get(p.number) ?? null; p.spFact = p.lines == null ? 0 : L.spOfLines(p.lines); p.cat = L.categoryOf(p, bugLike); }
const rowSp = new Map(waveRows.map((w) => [`${w.file} ${w.row}`, Number(w.sp) || 0]));
const pace = L.paceByMerge(merged, (k) => rowSp.get(rowAlias.get(k) ?? k) ?? 0, now);
const sp7 = pace.sp;
Object.assign(runway, { pace7: pace.sp, perDay: pace.perDay, days: pace.sp ? freeSp / pace.perDay : null, paceFrom: pace.from, paceMerged: pace.prs, paceCat: pace.byCat });
const prCost = new Map(prRecs.filter((r) => (r.tokens ?? []).every((t) => costOf(t) !== null)).map((r) => [r.pr, (r.tokens ?? []).reduce((a, t) => a + costOf(t), 0)]));
// the leading of threads: after the last lead-day record only measured leading counts, else «немає даних», not $0
const leadUntil = journal.filter((r) => r.kind === 'lead-day').map((r) => r.date).sort().at(-1) ?? '';
const threadUsd = new Map();
for (const r of journal.filter((x) => x.kind === 'thread-lead' && x.tokens.every((t) => costOf(t) !== null))) threadUsd.set(r.at.slice(0, 10), (threadUsd.get(r.at.slice(0, 10)) ?? 0) + r.tokens.reduce((a, t) => a + costOf(t), 0));
const known = sessions.filter((x) => x.leadShare != null && x.usd && !(leadUntil && !x.leadShare && x.end.toISOString().slice(0, 10) > leadUntil));
const avgLead = known.length ? known.reduce((a, x) => a + x.usd * x.leadShare, 0) / known.reduce((a, x) => a + x.usd, 0) : 0;
const recDay = cost.recordedUntil?.slice(0, 10) ?? '';
// days after the last #180 record are not «$0, agents idle»: their sessions are not written yet (2026-12-13)
const daysSplit = L.splitDays(days, merged, prCost, avgLead, { until: leadUntil, usd: threadUsd });
for (const d of daysSplit) if (recDay && d.day > recDay) Object.assign(d, { gap: true, unrec: true });
const split = L.explainSpikes(daysSplit);
for (const d of split) d.priced = !d.gap && d.day < recDay;
const weeks = [];
for (let t = +lastReset; t + 7 * DAY > Date.parse(first); t -= 7 * DAY) {
  const a = new Date(t).toISOString(), b = new Date(t + 7 * DAY).toISOString();
  const ps = merged.filter((p) => p.merged_at >= a && p.merged_at < b);
  const f = { dev: 0, req: 0, proc: 0, fix: 0 };
  for (const p of ps) f[p.cat] += p.spFact;
  const ds = split.filter((d) => `${d.day}T12:00:00Z` >= a && `${d.day}T12:00:00Z` < b), ok = ds.filter((d) => d.priced);
  const spOk = ok.reduce((x, d) => x + d.sp, 0);
  weeks.unshift({ start: a, end: b, current: b > now.toISOString(), prs: ps.length, spF: f, sp: f.dev + f.req + f.proc + f.fix, perSp: spOk ? ok.reduce((x, d) => x + d.total, 0) / spOk : null, partial: ok.length < ds.length });
}
const research = L.researchPrices(journal, split);
const { accuracy, estimates } = L.estimateAccuracy(prRecs, merged, weeks, now);
// ---- money without result: rework after review (fix + confirmation rounds), PRs closed unmerged, dearest SP ----
const waste = { ...L.reworkCost(prRecs, merged, prCost, costOf, now), unmerged };
const spend = { accuracy, weeks, spTotal: merged.reduce((a, p) => a + p.spFact, 0), noFiles: merged.filter((p) => p.lines == null).length, split, avgLead,
  cats: { ...Object.fromEntries(L.CATS.map((c) => [c, split.reduce((a, d) => a + d[c], 0)])), own: split.reduce((a, d) => a + (d.own ?? 0), 0) }, merged: merged.length,
  // the first lead day written with a step split: before it the lead's days are all «Ведучий»
  stepFrom: journal.filter((r) => r.kind === 'lead-day' && r.split && r.date > ledgerEnd).map((r) => r.date).sort()[0] ?? null };
// what the lead's «Ведучий» dollars went to: by the kind of the PR of each turn and by what woke him (owner, 2026-12-16)
const prKind = new Map([...[...closedPrs, ...openRaw].filter((p) => !p.merged_at).map((p) => [`#${p.number}`, L.categoryOf(p, bugLike)]), ...merged.map((p) => [`#${p.number}`, p.cat])]);
const leadDays = journal.filter((r) => r.kind === 'lead-day' && r.date > ledgerEnd);
let wakes = null;
if (!leadDays.some((r) => r.coord)) {
  try { wakes = L.parseWakes(ghAll('repos/{owner}/{repo}/issues/180/comments?per_page=100').map((c) => c.body ?? '')); } catch { wakes = null; }
}
spend.coord = L.leadCoord(leadDays, split, (k) => prKind.get(k) ?? null, wakes);
const spFact7 = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY).reduce((a, p) => a + p.spFact, 0);
const merged7 = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY).length;

// ---- releases by phase ----
const relFact = {};
for (const p of merged) { const k = rowKeyOf(p.body); const r = k ? waveRows.find((w) => `${w.file} ${w.row}` === k)?.rel ?? 'poc' : 'poc'; relFact[r] = (relFact[r] ?? 0) + p.spFact; }
const numOf = L.parseCount;
const sized = releases.filter((r) => r.key !== 'poc' && /^\d+$/.test(r.sp) && numOf(r.items));
const accRatio = sized.length ? sized.reduce((a, r) => a + Number(r.sp), 0) / sized.reduce((a, r) => a + numOf(r.items), 0) : null;
// loaded price of one estimated SP: the weekly price of actual SP (all merged PRs) × actual ÷ estimate
const priceSp = L.estSpPrice(spend.weeks, accuracy.est ? accuracy.fact / accuracy.est : null);
const priceEst = priceSp?.mid ?? null;
const conds = L.releaseConditions(releasesMd, KEYS);
for (const r of releases) {
  const rows = rowsOf(r.key), by = (ph) => rows.filter((w) => w.phase === ph);
  const c = hasCard(r.key) ? R(`docs/plans/release-${r.key}.md`) : '';
  const scen = (c.split('## Сценарії приймання')[1] ?? '').split('\n## ')[0].split('\n').filter((l) => /^\| \d+ \|/.test(l)).length;
  const waves = [...new Set(rows.map((w) => w.wave))].map((name) => { const ws = rows.filter((w) => w.wave === name); return { name, rows: ws.length, closed: ws.filter((w) => w.closed).length, sp: sum(ws), spClosed: sum(ws.filter((w) => w.closed)) }; });
  const cardPending = /чекає затвердження власника|власник ще не підтвердив/u.test(c);
  const prep = by('prep'), dev = by('dev');
  const done = r.status === 'done';
  r.qBlocking = questions.filter((q) => q.release === r.key && q.blocking).length;
  r.qAll = questions.filter((q) => q.release === r.key).length;
  r.phases = {
    prep: { card: !!c, cardPending, rows: prep.map(({ wave, row, title, sp, closed }) => ({ wave, row, title, sp, closed })),
      status: done || (c && !cardPending && prep.every((w) => w.closed)) ? 'done' : c || prep.length ? 'active' : 'todo' },
    dev: { waves, spPlan: sum(dev), spClosed: sum(dev.filter((w) => w.closed)), rows: dev.length, rowsClosed: dev.filter((w) => w.closed).length, spFact: relFact[r.key] ?? 0,
      status: done || (dev.length && dev.every((w) => w.closed)) ? 'done' : dev.some((w) => w.closed) ? 'active' : dev.length ? 'planned' : 'todo' },
    cond: { ...conds(r.key), exit: r.key === 'poc' ? actionsAll : [] },
    accept: { scen, rows: by('accept').map(({ wave, row, title, closed }) => ({ wave, row, title, closed })), tag: done },
  };
  const spN = L.parseSp(r.sp), itemsN = numOf(r.items);
  const spEst = r.key === 'poc' ? null : spN ?? (itemsN && accRatio ? Math.round((itemsN * accRatio) / 5) * 5 : null);
  // a release with wave rows is measured by its rows: their SP, and what is left of them (owner, 2026-12-12)
  const plan = dev.length ? sum(dev) : null;
  r.est = { items: r.items, sp: spEst, spFromItems: !spN && !!spEst, waves: r.waves, usd: spEst && priceEst ? Math.round((spEst * priceEst) / 10) * 10 : null,
    plan, planLeft: dev.length ? sum(dev.filter((w) => !w.closed)) : null, planUsd: plan && priceEst ? Math.round((plan * priceEst) / 10) * 10 : null };
  r.progress = r.key === current.key && current.spTotal ? current.spDone / current.spTotal : null;
}

// ---- the weekly limit and the forecast (owner, 2026-12-06: from the weekly limit, not from the pace) ----
const recTo = cost.recordedUntil ? Date.parse(cost.recordedUntil) : +now;
// a reading after the end of the #180 ledger would count only part of the money spent before it
// a holiday promotion counts its hours at `factor`; an off-schedule reset starts a new window (owner, 2026-12-22)
const periods = L.limitPeriods(JSON.parse(R('tools/progress-dashboard/limit-periods.json')));
const promos = periods.promotions;
const { start: winStart } = L.windowStart(+lastReset, +now, periods.resets);
const cap = L.limitCapacity(sessions, snaps.filter((x) => Date.parse(x.at) <= recTo), periods);
// the readings the capacity really stands on, and those an off-schedule reset leaves out (for the page's texts)
const capRead = L.capacityReadings(sessions, snaps.filter((x) => Date.parse(x.at) <= recTo), periods), capSkipped = L.capacityReadings(sessions, snaps, periods).skipped;
const usedRec = L.usdBetween(sessions, winStart, recTo, promos);
// this week's own pace (owner, 2026-12-12), not the 7-day calendar average that counted idle and unrecorded days as $0
const limPace = L.limitPace({ cap, pct: limit.weeklyUsedPct, readAt: limit.at, lastReset: winStart, usedRec, recTo,
  prevWeekUsd: L.usdBetween(sessions, winStart - 7 * DAY, winStart), promos });
const rate = limPace.perDay / DAY;
const usedEst = L.usedEstimate({ cap, pct: limit.weeklyUsedPct, readAt: limit.at, lastReset: winStart, usedRec, rate, now: +now, recTo, promos });
const exhaustAt = cap && usedEst < cap ? L.exhaustTime({ now: +now, left: cap - usedEst, rate, promos }) : cap ? +now : null;
const lo = priceSp?.lo ?? null, hi = priceSp?.hi ?? null;
const ahead = releases.filter((r) => r.status !== 'done' && r.key !== 'poc').map((r) => ({ key: r.key, n: r.n, name: r.name, status: r.status,
  ...L.forecastSp(r, current) }));
const fc = L.limitForecast(ahead, { cap, left: Math.max(0, (cap ?? 0) - usedEst), price: priceEst, lo, hi, nextReset: reset, now: +now, promos });
const weeksUse = spend.weeks.map((w) => { const u = split.filter((d) => `${d.day}T12:00:00Z` >= w.start && `${d.day}T12:00:00Z` < w.end).reduce((a, d) => a + d.total, 0);
  // `pct` counts the promotion hours at `factor`; a week with an off-schedule reset holds two windows and can pass 100 %
  const a = Date.parse(w.start), b = Date.parse(w.end), real = L.usdBetween(sessions, a, b), share = real ? L.usdBetween(sessions, a, b, promos) / real : 1;
  return { start: w.start, end: w.end, current: w.current, usd: u, pct: cap ? (u * share) / cap : null, partial: w.partial, sp: w.sp,
    promo: share < 1, extraReset: periods.resets.some((r) => r.at > a && r.at < b && r.at <= +now) }; });
const extraReset = periods.resets.filter((r) => r.at <= +now).at(-1) ?? null;
const limitBox = { cap, pctRec: cap ? usedRec / cap : null, pctEst: cap ? usedEst / cap : null, usedRec, usedEst, recordedUntil: cost.recordedUntil,
  usedRecReal: L.usdBetween(sessions, winStart, recTo), leftReal: cap ? Math.max(0, cap - usedEst) / (L.limitMs(+now, reset, promos) / (reset - +now)) : null,
  promo: L.promoBox({ sessions, promos, start: winStart, end: reset, now: +now, recTo }), lastPromoEnd: L.endedPromo(promos, +now), lastExtraReset: extraReset && new Date(extraReset.at).toISOString(),
  lastExtraResetManual: extraReset?.manual ?? false, lastExtraResetApprox: extraReset?.approx ?? false,
  snapshot: limit, snapshots: snaps.length, capSnapshots: capRead.values.length, capSkipped, snapshotInCapacity: L.capacityReadings(sessions, [{ ...limit, weeklyUsedPct: 100 }], periods).skipped === 0, weekSnapshots: snaps.filter((x) => Date.parse(x.at ?? `${x.date}T12:00:00Z`) >= winStart).length, exhaustAt: exhaustAt && new Date(exhaustAt).toISOString(), nextReset: new Date(reset).toISOString(),
  idleDays: exhaustAt && exhaustAt < reset ? (reset - exhaustAt) / DAY : 0, perDay: limPace.perDay, pace: { from: limPace.from, days: limPace.days, pct: limPace.pct ?? null },
  price: { mid: priceEst, lo, hi }, spPerWeek: cap && priceEst ? { mid: cap / priceEst, lo: cap / hi, hi: cap / lo } : null,
  forecast: fc.map((r) => ({ ...r, eta: r.eta && { early: new Date(r.eta.early).toISOString(), mid: new Date(r.eta.mid).toISOString(), late: new Date(r.eta.late).toISOString(), weeks: r.eta.weeks } })),
  weeks: weeksUse };

// ---- what an answer unblocks ----
const openPlan = waveRows.filter((r) => !r.closed && !r.file.startsWith('poc-'));
for (const q of questions) {
  q.impact = L.questionImpact(q, openPlan, releases);
  if (q.impact.release === current.key) q.impact.sp = current.spTotal - current.spDone; // what is left of the release in work
}
questions.sort((a, b) => (a.blocking === b.blocking ? 0 : a.blocking ? -1 : 1) || (a.impact.kind === 'rows' ? 0 : 1) - (b.impact.kind === 'rows' ? 0 : 1)
  || KEYS.indexOf(a.release) - KEYS.indexOf(b.release) || b.impact.sp - a.impact.sp || (b.days ?? 0) - (a.days ?? 0));

// ---- what each release cost so far ----
const relOfPr = (p) => { const k = rowKeyOf(p.body); return k ? waveRows.find((w) => `${w.file} ${w.row}` === k)?.rel ?? null : null; };
const relSpent = L.releaseSpend(split.filter((d) => d.priced), merged, relOfPr);
for (const r of releases) r.spent = relSpent[r.key] ? Math.round(relSpent[r.key]) : null;

// ---- since the owner's last visit: the page compares with what it saw then ----
const recent = merged.filter((p) => now - new Date(p.merged_at) <= 10 * DAY).map((p) => ({ n: p.number, t: p.title.slice(0, 90), at: p.merged_at, cat: p.cat, sp: p.spFact,
  row: L.planRowOf(p.body), rel: relOfPr(p) }));

// ---- quality ----
const recentRecs = prRecs.filter((r) => now - new Date(r.at) <= 14 * DAY && Number.isInteger(r.rounds));
const quality = {
  rounds: { n: recentRecs.length, one: recentRecs.filter((r) => r.rounds <= 1).length, two: recentRecs.filter((r) => r.rounds === 2).length, more: recentRecs.filter((r) => r.rounds > 2).length },
  bugsOpen: bugs.filter((b) => !b.closed).length,
  weeks: spend.weeks.map((w) => ({ start: w.start, current: w.current, opened: bugs.filter((b) => b.opened >= w.start && b.opened < w.end).length,
    closed: bugs.filter((b) => b.closed && b.closed >= w.start && b.closed < w.end).length, fixShare: w.sp ? w.spF.fix / w.sp : 0 })),
};
// ---- data quality ----
const lastWeek = sessions.filter((x) => now - x.start <= 7 * DAY);
const recent14 = merged.filter((p) => now - new Date(p.merged_at) <= 14 * DAY);
const dataq = { ledgerLagH: (+now - recTo) / 36e5, gaps7: lastWeek.filter((x) => !x.other && x.usd == null).length, sessions7: lastWeek.filter((x) => !x.other).length,
  other7: lastWeek.filter((x) => x.other).length, otherUsd7: lastWeek.filter((x) => x.other).reduce((a, x) => a + (x.usd ?? 0), 0),
  snapshotAgeD: (+now - Date.parse(limit.at)) / DAY, snapshots: snaps.length,
  kindExplicit: L.kindExplicit(recent14) };

// ---- focus: what only the owner can unblock, most urgent first ----
const LOG = 'docs/decisions/log';
const logs = readdirSync(LOG).filter((f) => f.endsWith('.md')).map((f) => ({ file: f, md: R(join(LOG, f)) }));
const logged = L.ownerLogAnswers(logs.filter((x) => x.md.includes('**Схвалено')));
const prsOf = (file) => [...new Set([...sh('git', ['log', '--format=%s', '--', file]).matchAll(/#\d+/gu), ...R(file).matchAll(/#\d+/gu)].map((m) => m[0]))];
const decAll = logs.flatMap((x) => L.unapprovedDecisions(x.md).map((d) => ({ ...d, file: x.file })));
const decisions = { total: decAll.length, since: decAll.map((d) => d.date).sort()[0] ?? null,
  files: logs.filter((x) => now - Date.parse(x.file.slice(0, 10)) <= 7 * DAY).map((x) => ({ file: x.file, date: x.file.slice(0, 10),
    title: (x.md.match(/^# (.+)$/mu)?.[1] ?? x.file).replace(/^Рішення \d{4}-\d{2}-\d{2}:\s*/u, ''), items: L.unapprovedDecisions(x.md).map((d) => ({ who: d.who, w: d.w, text: d.text.slice(0, 700) })) }))
    .filter((x) => x.items.length).sort((a, b) => b.date.localeCompare(a.date) || a.file.localeCompare(b.file)) };
const focus = [];
const qLinks = (qs) => qs.map((q) => q.id);
if (runway.ownerRows.length) {
  for (const file of [...new Set(runway.ownerRows.map((r) => r.file))]) {
    const rows = runway.ownerRows.filter((r) => r.file === file), sp = rows.reduce((a, r) => a + r.sp, 0);
    focus.push({ kind: 'wave', file, title: `Питання в плані ${file.replace(/\.md$/, '').replace('wave-', 'хвилі ')}`,
      note: `Від них залежать ${sp} SP: рядки ${rows.map((r) => r.row).join(', ')}. Саме вони визначають, коли агенти зупиняться.`,
      questions: L.waveQuestions(R(join('docs/plans', file))).map((q) => ({ ...q, logged: L.findLoggedAnswer(logged, { prs: prsOf(join('docs/plans', file)), title: q.title }) })), href: `https://github.com/${REPO}/blob/main/docs/plans/${file}` });
  }
}
const soonKeys = releases.filter((r) => ['active', 'closing', 'preparing'].includes(r.status)).slice(0, 3).map((r) => r.key);
const soon = questions.filter((q) => q.blocking && soonKeys.includes(q.release));
if (soon.length) focus.push({ kind: 'qs', title: `${soon.length} блокуючих питань найближчих релізів (${[...new Set(soon.map((q) => q.release))].join(', ')})`, qs: qLinks(soon),
  note: `Без відповіді пункти не входять у хвилю. Найдовше чекає ${Math.max(...soon.map((q) => q.days ?? 0))} дн.` });
for (const r of releases.filter((x) => x.phases.prep.cardPending)) {
  const file = `docs/plans/release-${r.key}.md`;
  focus.push({ kind: 'card', key: r.key, name: r.name, title: `Затвердити картку релізу «${r.name}»`, note: `Без неї не почнеться приймання і тег release-${r.key}.`,
    scenarios: existsSync(file) ? L.acceptanceScenarios(R(file)).length : 0, logged: logged.find((a) => /картк/u.test(a.title) && a.title.includes(r.name)) ?? null, href: `https://github.com/${REPO}/blob/main/${file}` });
}
const own = actions.filter((a) => a.owner);
// all six exit conditions with who is on them (owner, 2026-12-07: «а де пункти 1, 3? якщо вони виконані, я хочу це бачити»)
const pocScen = existsSync('docs/plans/release-poc.md') ? L.acceptanceScenarios(R('docs/plans/release-poc.md')) : [];
const { all: pocAll, title: pocTitle } = L.pocExit(releases.find((r) => r.key === 'poc')?.phases.dev, exitRows, actions, L.pocSent(answers, pocScen));
if (own.length && !pocTag) focus.push({ kind: 'poc', title: pocTitle,
  all: pocAll, items: own.map((a) => ({ cond: a.cond, what: a.what })),
  scenarios: pocScen,
  href: `https://github.com/${REPO}/blob/main/docs/plans/release-poc.md` });
const rest = questions.filter((q) => !soon.includes(q));
if (rest.length) focus.push({ kind: 'rest', title: `Ще ${rest.filter((q) => q.blocking).length} блокуючих питань пізніших релізів і ${rest.filter((q) => !q.blocking).length} уточнюючих`,
  note: 'Не горять: потрібні до старту чи випуску своїх релізів.' });

// ---- risks and cloud ----
const s2 = block('defects').filter((l) => /^\| S[12] \|/.test(l)).map(L.cells).map((c) => ({ sev: c[0], issue: c[1], days: Number(c[2]), title: c[3] }));
const risks = { defects: block('defects').find((l) => /^Відкритих:/u.test(l)) ?? '', s2, debt: block('tech-debt').find((l) => /^Відкрито:/u.test(l)) ?? '',
  debtDelta: block('tech-debt').find((l) => /^Зміна за тиждень/u.test(l)) ?? '', stale: openPrs.filter((p) => p.hours >= 12).sort((a, b) => b.hours - a.hours), openPrs: openPrs.length };
const cloudRel = releases.find((r) => r.key === 'cloud');
const cloud = cloudRel && { status: tags.has('release-cloud') ? 'deployed' : 'not-deployed', release: { n: cloudRel.n, name: cloudRel.name, scope: cloudRel.scope, items: cloudRel.items },
  infraReady: existsSync('infra/start/kms.tf'), qStart: questions.filter((q) => q.release === 'cloud' && q.type === 'Р').map((q) => q.id),
  qTag: questions.filter((q) => q.release === 'cloud' && q.type === 'В').map((q) => q.id) };

// ---- scope moved this week: requirement items per release now and 7 days ago (req-check on an old checkout);
// spPerItem (SP of the sized release cards ÷ their items) lets the page show it in SP (owner, 2026-12-07: «в СП, а не в пунктах») ----
const scope = (() => {
  const tmp = mkdtempSync(join(tmpdir(), 'dash-scope-')), old = sh('git', ['rev-list', '-1', `--before=${new Date(+now - 7 * DAY).toISOString()}`, 'HEAD']).trim();
  try {
    sh('git', ['worktree', 'add', '--detach', join(tmp, 'old'), old]);
    const cov = (root, out) => { execFileSync('node', ['tools/req-check/index.mjs', ...(root ? ['--root', root] : []), '--coverage-json', out], { stdio: 'ignore', maxBuffer: 256 << 20 }); return JSON.parse(R(out)); };
    const a = cov(join(tmp, 'old'), join(tmp, 'a.json')), b = cov(null, join(tmp, 'b.json'));
    const feats = (fa, fb) => { const m = new Map(fa.map((f) => [f.id, f.items.total])); return fb.map((f) => ({ id: f.id, title: f.title, was: m.get(f.id) ?? 0, now: f.items.total })).filter((f) => f.was !== f.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was)).slice(0, 8); };
    return { since: sh('git', ['log', '-1', '--format=%cI', old]).trim(), spPerItem: accRatio, releases: b.releases.map((r) => ({ release: r.release, was: a.releases.find((x) => x.release === r.release)?.items.total ?? 0, now: r.items.total })),
      poc: feats(a.features, b.features), next: a.next?.key === b.next?.key ? { name: b.next.slice, features: feats(a.next.features, b.next.features) } : null };
  } catch (e) { return { error: String(e.message).split('\n')[0] }; }
  finally { try { sh('git', ['worktree', 'remove', '--force', join(tmp, 'old')]); } catch { /* already gone */ } rmSync(tmp, { recursive: true, force: true }); }
})();
// ---- what is new in the product: screenshots committed in docs/validation/screenshots this week ----
// and in docs/design (the ui-base boards and sheets, from 2026-12-10); not the owner's own redesign notes (owner,
// 2026-12-10: «Що нового в продукті за тиждень виглядає не оновленим» — the new shots went to docs/design)
const shots = sh('git', ['log', `--since=${new Date(+now - 7 * DAY).toISOString()}`, '--diff-filter=AM', '--name-only', '--format=@%cI%x09%s', '--', 'docs/validation/screenshots', 'docs/design', ':(exclude)docs/design/redesign-notes'])
  .split('\n@').map((b) => b.replace(/^@/u, '').trim()).filter(Boolean).map((b) => { const [head, ...files] = b.split('\n').filter(Boolean); const [at, subject] = head.split('\t');
    return { at, subject, pr: subject.match(/\(#(\d+)\)\s*$/u)?.[1] ?? null, files: files.filter((f) => /\.(png|jpe?g|webp)$/iu.test(f) && existsSync(f)) }; }).filter((x) => x.files.length);
// ---- B2: the batch review sheet (the newest batch of design/canvas-proposals; --batch names another) ----
const batch = (() => {
  const dir = 'design/canvas-proposals';
  const reg = (n) => { try { return loadRegister({ root: '.', batch: n }); } catch { return null; } };
  const r = L.pickBatch(existsSync(dir) ? readdirSync(dir) : [], reg, args.batch ?? null);
  if (!r) return null;
  let shots = {};
  try { shots = JSON.parse(R(`${dir}/${r.batch}/register.json`)).items ?? {}; } catch { /* no state file: no snapshots */ }
  return L.batchSheet(r, shots, REPO);
})();
// ---- forecast history: one point a day, carried over from the previous state.json (--prev) ----
let prev = null;
try { prev = args.prev && existsSync(args.prev) ? JSON.parse(R(args.prev)) : null; } catch { /* a damaged published file: start the history again */ }
const today = now.toISOString().slice(0, 10);
const fcHistory = L.mergeFcHistory(prev?.fcHistory, KEYS, today, Object.fromEntries(limitBox.forecast.filter((r) => r.eta).map((r) => [r.key, r.eta.mid.slice(0, 10)])), 120,
  L.fcWhy(limitBox.forecast, limitBox.spPerWeek?.mid));
writeFileSync(args.out, `${JSON.stringify(L.publicState({ schema: 1, asOf: now.toISOString(), sha, repo: REPO, focus, runway, questions, actions, pocTag, current, releases,
  relPrice: { priceEst, factPrice: priceSp?.fact ?? null, weeks: priceSp?.weeks ?? 0, factVsEst: priceSp?.factVsEst ?? null, accRatio }, cost, risks,
  pace: { sp7, spFact7, merged7 }, cloud, spend, limit: limitBox, recent, quality, dataq, decisions, answers, shots, batch, fcHistory, stuck, waste, estimates, scope, main: mainState, chat, research }))}\n`);
console.log(`state.json: ${questions.length} questions, ${merged.length} merged PRs, ${sessions.length} sessions, current release ${current.key}`);
