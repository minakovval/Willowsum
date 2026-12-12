// Створено: 2026-12-12
// Денний підсумок для власника (PRC-02; .claude/skills/pr-pipeline/SKILL.md «Мовчання в чаті», пункт e).
// Чисті функції: складання тексту з даних, без мережі. Мережа і файли — в index.mjs.
import { costOf } from "../token-report/records.mjs";

export const TARGET_ISSUE = 1669;
export const SESSIONS_ISSUE = 180;
export const TITLE = "Денний підсумок для власника";
export const PENDING_MARK = "варіант від агента, потребує погодження";
const RESOLVED = /знято|прибран|погоджено|погоджую|погодження не потрібне|не потрібне|прийнято|схвалено/;

export const marker = (date) => `<!-- daily-summary ${date} -->`;
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/** Doba UTC: [від, до). */
export function dayWindow(date) {
  const from = new Date(`${date}T00:00:00Z`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}

export const inDay = (iso, date) => typeof iso === "string" && iso.slice(0, 10) === date;

/** Рядок «немає даних: …». */
export const noData = (why) => `- немає даних: ${why}`;

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const number = (s) => {
  const n = Number(String(s).replace(/[\s ]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

/** Рядки таблиці «Сесії» з тіла #180: { session, period, usd }. */
export function parseSessions(body) {
  const lines = String(body ?? "").split("\n");
  const start = lines.findIndex((l) => /^## Сесії(\s|$)/.test(l));
  if (start < 0) return null;
  const rows = [];
  let head = null;
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6} /.test(l)) break;
    if (!l.trim().startsWith("|")) continue;
    const c = cells(l);
    if (!head) {
      head = c.findIndex((x) => x.startsWith("≈ USD"));
      continue;
    }
    if (/^:?-+:?$/.test(c[0]) || head < 0) continue;
    rows.push({ session: c[0], period: c[1] ?? "", usd: number(c[head]) });
  }
  return rows;
}

/** Рядки «Сесії», період яких починається з цієї дати (UTC). */
export const sessionsOfDay = (rows, date) => rows.filter((r) => r.period.startsWith(date));

/** ≈ USD доби за записами JSONL: lead-day цієї дати; запис PR — частка за токенами доби. null — записів немає. */
export function recordsCost(records, prices, date) {
  let total = 0;
  let found = 0;
  let unpriced = 0;
  const sum = (ts) => ts.map((t) => costOf(t, prices));
  const add = (costs, share = 1) => {
    found++;
    if (costs.some((x) => x === null)) return void unpriced++;
    total += costs.reduce((a, b) => a + b, 0) * share;
  };
  const volume = (d) => d.input + d.cacheWrite + d.cacheRead + d.output;
  for (const r of records) {
    if (r.kind === "lead-day" && r.date === date) add(sum(r.tokens));
    else if (r.kind === "owner-session" && r.date === date && Array.isArray(r.tokens)) add(sum(r.tokens));
    else if (r.kind === "pr" && Array.isArray(r.days)) {
      const day = r.days.find((d) => d.date === date);
      if (!day) continue;
      const all = r.days.reduce((a, d) => a + volume(d), 0);
      add(sum(r.tokens), all ? volume(day) / all : 1);
    }
  }
  return found ? { usd: total, records: found, unpriced } : null;
}

/** Тексти з позначкою «потребує погодження», яку ще не знято (рядки-історія зі словами «знято», «погоджено» не рахуються). */
export function pendingTexts(markdown) {
  return String(markdown ?? "").split("\n").map((t, i) => ({ line: i + 1, text: t })).filter(({ text }) => text.includes(PENDING_MARK) && !RESOLVED.test(text));
}

const fmtUsd = (n) => n.toFixed(1).replace(".", ",");
const link = (pr) => `[#${pr.number}](${pr.html_url ?? `https://github.com/minakovval/Willowsum/pull/${pr.number}`}) ${String(pr.title).replace(/\s+/g, " ")}`;

/**
 * Текст підсумку. Кожна група даних — { value } або { error: "причина" }; помилка дає рядок «немає даних: …».
 * data: { prs, webPaths (Map номер → шляхи), sessions (рядки #180), records, prices, pending }.
 */
export function compose(date, data) {
  const out = [marker(date), `## ${TITLE}: ${date}`, "", `Доба UTC ${date}.`, ""];
  out.push("### Злиті PR");
  if (data.prs.error) out.push(noData(`злиті PR: ${data.prs.error}`));
  else if (!data.prs.value.length) out.push("- Злитих PR за добу: 0.");
  else out.push(`- Злито PR: ${data.prs.value.length}.`, ...data.prs.value.map((p) => `  - ${link(p)}`));
  out.push("", "### Що власник може натиснути");
  if (data.prs.error) out.push(noData("без переліку злитих PR це неможливо визначити"));
  else if (!data.web || data.web.error) out.push(noData(`файли злитих PR: ${data.web?.error ?? "не прочитано"}`));
  else {
    out.push("- Надійного розділу «що натиснути» в тілах PR немає (шаблон не має такого поля), тому нижче — злиті PR, що змінили `apps/web`; екран і шлях дивіться в самому PR.");
    const web = data.prs.value.filter((p) => data.web.value.get(p.number));
    if (!web.length) out.push("- Злитих PR, що змінили `apps/web`, за добу немає.");
    else out.push(...web.map((p) => `  - ${link(p)}`));
  }
  out.push("", "### Приблизна вартість сесій");
  if (data.sessions.error) out.push(noData(`рядки «Сесії» #${SESSIONS_ISSUE}: ${data.sessions.error}`));
  else if (data.sessions.value === null) out.push(noData(`у тілі #${SESSIONS_ISSUE} немає таблиці «Сесії»`));
  else {
    const rows = sessionsOfDay(data.sessions.value, date);
    if (!rows.length) out.push(noData(`у «Сесіях» #${SESSIONS_ISSUE} немає рядка за ${date}`));
    else {
      const known = rows.filter((r) => r.usd !== null);
      out.push(`- За рядками «Сесії» #${SESSIONS_ISSUE}: ≈ ${fmtUsd(known.reduce((a, r) => a + r.usd, 0))} USD (${rows.map((r) => r.session).join(", ")}).`);
      if (known.length < rows.length) out.push(noData("у частині рядків «Сесії» немає ≈ USD"));
    }
  }
  if (data.records.error) out.push(noData(`записи docs/metrics/token-report.jsonl: ${data.records.error}`));
  else {
    const c = recordsCost(data.records.value, data.prices, date);
    if (!c) out.push(noData(`у docs/metrics/token-report.jsonl немає записів за ${date}`));
    else {
      out.push(`- За записами token-report (ціни ${data.prices.version}): ≈ ${fmtUsd(c.usd)} USD, записів: ${c.records}.`);
      if (c.unpriced) out.push(noData(`для ${c.unpriced} записів немає ціни моделі, їх не враховано`));
    }
  }
  out.push("", "### Тексти інтерфейсу, що чекають погодження");
  if (data.pending.error) out.push(noData(`docs/design/ARTIFACTS.md: ${data.pending.error}`));
  else if (!data.pending.value.length) out.push(`- Текстів із позначкою «${PENDING_MARK}» у docs/design/ARTIFACTS.md немає (власник, 2026-12-03: погодження не потрібне).`);
  else out.push(...data.pending.value.map((p) => `- docs/design/ARTIFACTS.md, рядок ${p.line}: ${p.text.replace(/^[>\s-]+/, "").slice(0, 200)}`));
  out.push("", "_Складено автоматично: tools/daily-summary, docs/ops/daily-summary.md._");
  return out.join("\n");
}

/** Коментар цієї дати серед коментарів завдання: оновити (id) чи додати. */
export function plan(comments, date) {
  const m = marker(date);
  const found = comments.find((c) => typeof c.body === "string" && c.body.includes(m));
  return found ? { action: "update", id: found.id } : { action: "create" };
}
