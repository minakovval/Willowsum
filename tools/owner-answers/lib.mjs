// Створено: 2026-12-10
// Owner answers not yet carried into the register docs/plans/owner-questions-later.md. Pure functions; index.mjs reads.
import { ownerIssues as dashboardOwnerIssues } from '../progress-dashboard/state-lib.mjs'; // the dashboard's detection: label + owner's marked issues

export const MARKER = '<!-- owner-key: ';
// --apply writes an answer only from an issue the owner opened himself: author login and no GitHub App. Agents act under the
// owner's login through the `claude` app (performed_via_github_app set), and a `owner-answer` label can be added by anyone
// with triage, so neither the label nor the login alone is proof (security review #1676).
export const OWNER_LOGIN = 'minakovval';
export const ownerAuthored = (i) => i?.user?.login === OWNER_LOGIN && i.performed_via_github_app == null;
export const STALE_H = 24;
const HOUR = 36e5;

// the same one-liner as keysOf in tools/progress-dashboard/state.mjs (a script with side effects, so not importable)
export const keysOf = (b) => (b ?? '').match(/<!-- owner-key: (.*?) -->/u)?.[1].split(' ') ?? [];

// register rows: { 'Q-034': { status } }, the status is the last cell
export function parseRegister(text) {
  const rows = {};
  for (const l of text.split('\n')) {
    const m = l.match(/^\| (Q-\d+) \|/u);
    if (m) rows[m[1]] = { status: l.replace(/\s*\|\s*$/u, '').split(/ \| /u).pop().trim() };
  }
  return rows;
}
const closedStatus = (s) => /^(відповідь|зняте|за замовчуванням)/u.test(s);

// One open issue -> { n, created, url?, kind: 'q'|'decall'|'other', key, letter, text, comment }
export function parseIssue(i) {
  const b = i.body ?? '';
  const key = keysOf(b)[0] ?? '';
  const q = key.match(/^q:(Q-\d+)$/u);
  const dc = key.match(/^decall:(\d{4}-\d\d-\d\d)$/u);
  const ask = key.match(/^ask:(.+)$/u); // the owner asks to clarify a question (dashboard «Потрібне уточнення»)
  const pick = b.match(/<!-- owner-answer Q-\d+ (\S+) -->/u)?.[1] ?? null;
  const ans = b.match(/\*\*Відповідь:\*\* ?([^\n]*)/u)?.[1].trim() ?? '';
  const com = (b.match(/\*\*Коментар:\*\* ?([\s\S]*?)(?:\n\n_Надіслано|$)/u)?.[1] ?? '').trim();
  const range = b.match(/<!-- owner-decision all (\d{4}-\d\d-\d\d) (\d{4}-\d\d-\d\d) ok -->/u);
  return {
    n: i.number, created: i.created_at, title: i.title, byOwner: ownerAuthored(i),
    kind: q ? 'q' : dc ? 'decall' : ask ? 'ask' : 'other', key: q?.[1] ?? dc?.[1] ?? ask?.[1] ?? key,
    letter: pick, text: ans.replace(/^[а-яіїєa-z]\)\s*/iu, ''), comment: /^[—-]?$/u.test(com) ? '' : com,
    from: range?.[1] ?? null, to: range?.[2] ?? null,
  };
}

// issues: open owner-answer issues (as ownerIssues returns them); register: parseRegister; logText: text of docs/decisions/log
export function classify(issues, register, logText, now) {
  const parsed = issues.map(parseIssue);
  const out = { propose: [], manual: [], superseded: [], done: [] };
  const age = (p) => Math.floor((now - new Date(p.created)) / HOUR);
  const byQ = new Map();
  for (const p of parsed.filter((x) => x.kind === 'q')) byQ.set(p.key, [...(byQ.get(p.key) ?? []), p]);
  for (const [q, list] of byQ) {
    list.sort((a, b) => a.n - b.n);
    const latest = list.at(-1);
    for (const p of list.slice(0, -1)) out.superseded.push({ ...p, hours: age(p), by: latest.n });
    const row = register[q];
    const rec = { ...latest, hours: Math.max(...list.map(age)) }; // the oldest unprocessed answer of the question
    if (row && closedStatus(row.status)) out.done.push({ ...rec, why: 'row already answered' });
    else if (!row) out.manual.push({ ...rec, why: 'no register row' });
    else if (!latest.letter || !latest.text) out.manual.push({ ...rec, why: 'not a simple pick' });
    else if (latest.comment) out.manual.push({ ...rec, why: 'has an owner comment' });
    else if (list.some((p) => p.comment)) out.manual.push({ ...rec, why: 'a superseded answer has a comment' });
    else out.propose.push(rec);
  }
  for (const p of parsed.filter((x) => x.kind === 'decall')) {
    if (new RegExp(`#${p.n}(?!\\d)`, 'u').test(logText)) out.done.push({ ...p, hours: age(p), why: 'in the decision log' });
    else out.manual.push({ ...p, hours: age(p), why: 'decision-log entry (day range)' });
  }
  for (const p of parsed.filter((x) => x.kind === 'ask')) out.manual.push({ ...p, hours: age(p), why: 'clarification asked' });
  for (const p of parsed.filter((x) => x.kind === 'other')) out.manual.push({ ...p, hours: age(p), why: 'unknown key' });
  return out;
}

export const date = (iso) => iso.slice(0, 10);
export function proposedEdit(r) {
  return `${r.key}: відкрите → відповідь (${date(r.created)}, «${r.letter}»): ${r.text} (#${r.n})`;
}

// --apply: carries the SIMPLE picks (classify().propose) into the register text. Only a row whose status cell is exactly
// «відкрите» is edited (other open-status texts, a `|` in the option text, a duplicate row go to `skipped`); a second run
// finds the row answered, so nothing proposed and nothing changes (idempotent). Never touches own / ask / comment / decall.
export function applyEdits(registerText, propose) {
  const lines = registerText.split('\n');
  const applied = [];
  const skipped = [];
  for (const r of propose) {
    const at = lines.flatMap((l, i) => (l.startsWith(`| ${r.key} |`) ? [i] : []));
    const line = at.length === 1 ? lines[at[0]] : '';
    const m = line.match(/^(.*\| )відкрите( \|\s*)$/u);
    if (!r.byOwner) { skipped.push({ ...r, why: 'issue not opened by the owner' }); continue; }
    if (!/^[а-яіїєґa-z]$/u.test(r.letter ?? '')) { skipped.push({ ...r, why: 'pick is not one letter' }); continue; }
    if (!m) { skipped.push({ ...r, why: at.length === 1 ? 'status is not exactly «відкрите»' : 'register row not unique' }); continue; }
    if (/[|\n\r]/u.test(r.text)) { skipped.push({ ...r, why: 'option text has a table separator' }); continue; }
    lines[at[0]] = `${m[1]}відповідь (${date(r.created)}, «${r.letter}»): ${r.text} (#${r.n})${m[2]}`;
    applied.push(r);
  }
  return { text: lines.join('\n'), applied, skipped };
}

// The PR body: question ids and issue links only, no issue text (owner-answers-pr.yml). Ends with the lead's closing note.
export function prBody(applied, repo, day) {
  return [
    '## Requirement', '',
    `Автоматичний перенос простих відповідей власника в реєстр [owner-questions-later.md](docs/plans/owner-questions-later.md) (${day}); PRC-02. Генерується \`tools/owner-answers/index.mjs --apply\`, текст питань і відповідей з issues тут не копіюється: лише посилання.`, '',
    // АН-2, АН-3 (tools/pr-rules/lib/direction-line.mjs): the description check needs both lines on every PR since 2026-12-19
    'Напрям: Планування', 'Рядок плану: поза планом', '',
    '## Owner decision', '',
    'Рішення власника (2026-12-12): схвалено — «роби всі автоматизації».', '',
    'Відповіді (issues закриває ведучий після злиття; PR їх не закриває):', '',
    ...applied.map((r) => `- ${r.key}, «${r.letter}»: ${link(repo, r.n)}`), '',
    '## Acceptance criteria covered', '', 'n/a: правка реєстру відповідей, не вимога продукту.', '',
    '## Size estimate (SP)', '', 'SP: 1 (P10 1 · P50 4 · P90 12 рядків)', '', 'Вид роботи: накладні', '',
    '## How it was tested', '', '- [x] Правку реєстру зробив скрипт із тестами (`node --test tools/owner-answers`); зміст перевіряє ведучий', '',
    '## Sensitive areas touched', '', '- [ ] Лише документ (реєстр питань), без коду', '',
    '## Open questions for the product owner', '', 'Немає.',
  ].join('\n');
}
const link = (repo, n) => `https://github.com/${repo}/issues/${n}`;

export function render(c, repo, { check = false } = {}) {
  const L = [];
  const pending = [...c.propose, ...c.manual];
  const stale = pending.filter((r) => r.hours > STALE_H);
  if (!check && c.propose.length) {
    L.push(`Запропоновані правки реєстру (${c.propose.length}):`);
    for (const r of c.propose) L.push(`  ${proposedEdit(r)} ${link(repo, r.n)} (${r.hours} год)`);
  }
  if (!check && c.superseded.length) {
    L.push(`Повторні відповіді (береться остання; закрити після перенесення):`);
    for (const r of c.superseded) L.push(`  #${r.n} ${r.key} замінено #${r.by} ${link(repo, r.n)}`);
  }
  if (c.manual.length) {
    const oldest = Math.max(...c.manual.map((r) => r.hours));
    L.push(`не перенесено ${c.manual.length} відповідей, найстаріша ${(oldest / 24).toFixed(1)} днів:`);
    if (!check) for (const r of c.manual) L.push(`  #${r.n} ${r.key}${r.from ? ` (${r.from} – ${r.to})` : ''}: ${r.why} ${link(repo, r.n)}`);
  }
  if (!pending.length) L.push('Усі відповіді власника перенесено.');
  if (stale.length) L.push(`ПРОСТРОЧЕНО (> ${STALE_H} год без перенесення): ${stale.map((r) => `#${r.n}`).join(', ')}`);
  return { text: L.join('\n'), code: stale.length ? 1 : 0 };
}

// The marker counts only at the start of a line: an issue that quotes it inside code or text is not an owner answer.
export const ownerIssues = (labelled, ownRecent, marker) =>
  dashboardOwnerIssues(labelled, ownRecent.filter((x) => (x.body ?? '').replace(/^```[\s\S]*?^```/gmu, '').split('\n').some((l) => l.startsWith(marker))), marker);

// An answer the owner gave the lead in chat, marked at once (owner, 2026-12-10: «ведучий може робити помітку одразу як
// отримає відповідь, а потім вже по процесу»): the same issue the dashboard sends, so the page, `classify` and the
// lead's list read it as an answer; its register row follows by the usual process. A pick with its text is a
// simple pick (a proposed register edit); a bare mark, or one with a comment, goes to the lead by hand.
export function chatMark(q, { pick = null, text = '', comment = '', day, title = '' } = {}) {
  pick = pick ? pick.toLowerCase() : null; // the page and parseIssue use lower-case letters
  if (!/^Q-\d+$/u.test(q)) throw new Error(`not a question id: ${q}`);
  if (!/^\d{4}-\d\d-\d\d$/u.test(day ?? '')) throw new Error('day must be YYYY-MM-DD');
  if (pick && !/^[а-яіїє]$/iu.test(pick)) throw new Error(`pick must be one letter: ${pick}`);
  if (pick && !text.trim()) throw new Error('a pick needs its option text (--text)');
  const one = (s) => s.replace(/\s+/gu, ' ').trim(); // one line: the body is markdown, the title is plain
  return {
    title: `Відповідь ${q} (у чаті з ведучим)${pick ? `: ${pick}` : ''}${title ? ` — ${one(title).slice(0, 80)}` : ''}`,
    labels: ['owner-answer'],
    body: [`${MARKER}q:${q} -->`, ...(pick ? [`<!-- owner-answer ${q} ${pick} -->`] : []), `**Питання ${q}**`, '',
      `**Відповідь:** ${pick ? `${pick}) ${one(text)}` : 'дано в чаті з ведучим'}`, '',
      ...(one(comment) ? [`**Коментар:** ${one(comment)}`, ''] : []),
      `_Надіслано ведучим: відповідь власника в чаті, ${day}; панель більше не питає. Реєстр — за процесом._`].join('\n'),
  };
}
