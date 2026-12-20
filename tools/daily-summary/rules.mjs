// Створено: 2026-12-20
// Розділ «Правила: що потребує дії» денного підсумку. Рішення власника 2026-12-20
// (docs/decisions/log/2026-12-20-owner-cheaper-rules.md): правила, які можна перевірити запитом до GitHub, перевіряє
// скрипт, а не сесія Claude; сесія береться лише за червоні рядки. Чисті функції, без мережі (дані — index.mjs).
import { unapprovedDecisions } from "../progress-dashboard/state-lib.mjs";
import { readWorkKind } from "../pr-rules/lib/work-kind.mjs";
import { dayWindow, inDay, noData, safe } from "./lib.mjs";

export const STATE_ISSUE = 179;
export const PROCESS_SHARE = 0.15; // token-economy.md, «Daily budget»
export const PROCESS_KIND = "накладні";
export const TOKEN_COMMENT = "Облік токенів PR";
export const DONE_PREFIX = "Що зроблено:";
export const IN_WORK = "## PR у роботі";
export const WEIGHTY = ["гроші", "дані"];
const DAY_MS = 86_400_000;

const issueLink = (i) => `[#${i.number}](${i.html_url ?? `https://github.com/minakovval/Willowsum/issues/${i.number}`}) ${safe(i.title)}`;

/** S8: частка PR «Вид роботи: накладні» серед злитих за добу; термінові (безпека, блокер) не відрізнити — рахуються всі. */
export function processShare(prs) {
  const process = prs.filter((p) => readWorkKind(p.body ?? "").value === PROCESS_KIND);
  return { process: process.length, all: prs.length, over: prs.length > 0 && process.length / prs.length > PROCESS_SHARE };
}

/** P12: issues (не PR), відкриті за добу без жодної мітки. */
export const unlabelledIssues = (issues, date) =>
  issues.filter((i) => !i.pull_request && inDay(i.created_at, date) && !(i.labels ?? []).length);

/** C1: коментар людини (не бота), що починається з «Що зроблено:» і має текст далі. Звіти workflow не рахуються. */
export const isDoneComment = (c) => c?.user?.type !== "Bot" && String(c?.body ?? "").trim().startsWith(DONE_PREFIX) && String(c.body).trim().length > DONE_PREFIX.length;

/**
 * C1: відкриті issues `main-check`, старші за добу на кінець дня, без жодного коментаря «Що зроблено:».
 * `doneLine` ставить index.mjs за коментарями issue: workflow (e2e-main, daily-main-check, completeness) самі коментують
 * відкрите issue, тож кількість коментарів нічого не каже.
 */
export function silentMainChecks(issues, date) {
  const limit = dayWindow(date).to.getTime() - DAY_MS;
  return issues.filter((i) => i.state === "open" && Date.parse(i.created_at) <= limit && !i.doneLine);
}

/** C2, C3: останній завершений запуск workflow червоний; скасований (cancel-in-progress evaluator) — не червоний. */
export const redRun = (run) => Boolean(run && run.conclusion && !["success", "skipped", "neutral", "cancelled"].includes(run.conclusion));

/** S1: #179 оновлено після останнього злиття доби. */
export function stateStale(prs, issue) {
  const last = prs.map((p) => p.merged_at).filter(Boolean).sort().at(-1);
  return Boolean(last && issue?.updated_at && issue.updated_at < last);
}

/** S3: злиті PR, де немає коментаря «Облік токенів PR #N». comments: Map номер → тіла коментарів. */
export const withoutTokenComment = (prs, comments) =>
  prs.filter((p) => !(comments.get(p.number) ?? []).some((b) => String(b).split("\n")[0].trim() === `${TOKEN_COMMENT} #${p.number}`));

/** S1: номери #N розділу «PR у роботі» тіла #179, яких немає серед відкритих PR (злиті чи закриті). */
export function staleInWork(body, openNumbers) {
  const text = String(body ?? "");
  const at = text.indexOf(IN_WORK);
  if (at < 0) return [];
  const rest = text.slice(at + IN_WORK.length);
  const end = rest.search(/^## /mu);
  const nums = [...new Set([...(end < 0 ? rest : rest.slice(0, end)).matchAll(/^\s*[-*]\s*#(\d+)/gmu)].map((m) => Number(m[1])))];
  const open = new Set(openNumbers);
  return nums.filter((n) => !open.has(n));
}

/**
 * Рішення ведучого (чи іншого агента) без схвалення власника з вагою «гроші» чи «дані», ухвалені цієї доби: їх
 * перелічують власнику в наступному повідомленні (pr-pipeline §2). logs: [{ file, md }] із docs/decisions/log.
 */
export const weightyDecisions = (logs, date) =>
  logs.flatMap((x) => unapprovedDecisions(x.md).filter((d) => d.date === date && WEIGHTY.includes(d.w)).map((d) => ({ ...d, file: x.file })));

/**
 * Рядки розділу. data: { prs, issues, mainCheck, runs: { e2e, evaluator }, state, openPrs, tokenComments, decisions }; кожне — { value } або
 * { error }. Порожній список проблем дає один рядок «усе виконано».
 */
export function ruleLines(date, data) {
  const out = ["", "### Правила: що потребує дії", "- Перевіряє скрипт; сесія Claude береться лише за рядки нижче (реєстр правил, рішення власника 2026-12-20)."];
  const found = [];
  const gap = (why) => found.push(noData(why));
  if (data.prs.error) gap(`злиті PR: ${data.prs.error}`);
  else {
    const s = processShare(data.prs.value);
    if (s.over) found.push(`- S8: процесних PR («Вид роботи: ${PROCESS_KIND}») ${s.process} з ${s.all}, більше ${PROCESS_SHARE * 100} %: нові процесні PR чекають до завтра або тижневого пакета.`);
  }
  if (data.issues.error) gap(`нові issues: ${data.issues.error}`);
  else {
    const bare = unlabelledIssues(data.issues.value, date);
    if (bare.length) found.push(`- P12: ${bare.length} нових issues без мітки (доробка → мітка \`follow-up\`): ${bare.map((i) => `#${i.number}`).join(", ")}.`);
  }
  if (data.mainCheck.error) gap(`issues main-check: ${data.mainCheck.error}`);
  else for (const i of silentMainChecks(data.mainCheck.value, date)) found.push(`- C1: порушення без відповіді «Що зроблено» понад добу: ${issueLink(i)}`);
  for (const [key, id, name] of [["e2e", "C2", "e2e-main"], ["evaluator", "C3", "evaluator"]]) {
    const r = data.runs[key];
    if (r.error) gap(`${name}: ${r.error}`);
    else if (redRun(r.value)) found.push(`- ${id}: останній запуск ${name} червоний (${safe(r.value.conclusion)}): ${r.value.html_url ?? ""}`.trimEnd());
  }
  if (data.state.error) gap(`#${STATE_ISSUE}: ${data.state.error}`);
  else {
    if (!data.prs.error && stateStale(data.prs.value, data.state.value)) found.push(`- S1: #${STATE_ISSUE} не оновлено після останнього злиття доби.`);
    if (data.openPrs?.error) gap(`відкриті PR: ${data.openPrs.error}`);
    else if (data.openPrs) {
      const gone = staleInWork(data.state.value.body, data.openPrs.value);
      if (gone.length) found.push(`- S1: у #${STATE_ISSUE} «PR у роботі» вже злиті чи закриті ${gone.map((n) => `#${n}`).join(", ")}: переписати розділ за відкритими PR.`);
    }
  }
  if (data.tokenComments.error) gap(`коментарі «${TOKEN_COMMENT}»: ${data.tokenComments.error}`);
  else if (!data.prs.error) {
    const miss = withoutTokenComment(data.prs.value, data.tokenComments.value);
    if (miss.length) found.push(`- S3: без коментаря «${TOKEN_COMMENT}» ${miss.length} з ${data.prs.value.length} злитих PR: ${miss.map((p) => `#${p.number}`).join(", ")}.`);
  }
  if (data.decisions?.error) gap(`журнал рішень: ${data.decisions.error}`);
  else {
    const byFile = new Map();
    for (const d of data.decisions?.value ?? []) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
    for (const [file, ds] of byFile) {
      const ws = [...new Set(ds.map((d) => `«${d.w}»`))].join(", ");
      found.push(`- O1: ${safe(file)}: рішень без схвалення з вагою ${ws}: ${ds.length}; перелічити власнику в наступному повідомленні; перше: ${safe(ds[0].text.slice(0, 160))}`);
    }
  }
  out.push(...(found.length ? found : ["- Усі перевірені правила виконано."]));
  return out;
}
