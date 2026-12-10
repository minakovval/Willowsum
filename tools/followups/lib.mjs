// Створено: 2026-12-10 · Оновлено: 2026-12-10
// Follow-ups of a PR → issues (review 57, item 20): one «Доробки: <module>» issue per module (a comment when it is
// already open), money / data / security items each in their own issue. REST only, through `gh api`; `gh` is injected so
// the tests feed canned answers. Writes only with --apply.
import { ghApi } from '../pr-rules/lib/merge-ready.mjs';

const NONE = /^(none|n\/a|—|-|немає|нема)\.?$/i;
const L = '(?<![\\p{L}\\p{N}])';
const RISK = [
  ['security', new RegExp(`${L}(security|secrets?|auth\\p{L}*|encrypt\\p{L}*|безпек\\p{L}*|секрет\\p{L}*|пароль|паролі|шифр\\p{L}*)`, 'iu')],
  ['money', new RegExp(`${L}(money|currency|payments?|balance|грош\\p{L}*|платіж\\p{L}*|валют\\p{L}*|баланс\\p{L}*)`, 'iu')],
  ['data', new RegExp(`${L}(data|дан(і|их|им|ими)|дані)(?![\\p{L}\\p{N}])`, 'iu')],
];

const clean = (s) => s.replace(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '').trim();

/** The items of the «Follow-ups» section: bullets under the heading, or «Follow-ups: a; b.» on one line. */
export function parseFollowUps(body) {
  const lines = String(body ?? '').split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s*Follow-ups\s*$/i.test(l.trim()) || /^Follow-ups:/i.test(l.trim()));
  if (at < 0) return [];
  const inline = /^Follow-ups:\s*(.*)$/i.exec(lines[at].trim());
  const rest = [];
  for (const l of lines.slice(at + 1)) {
    if (/^#{1,6}\s/.test(l)) break;
    if (inline && !l.trim() && !rest.length && !inline[1]) continue;
    if (inline && !l.trim()) break;
    rest.push(l);
  }
  let items;
  if (inline && inline[1] && !rest.length) items = inline[1].split(';').map((s) => s.trim().replace(/\.$/, ''));
  else items = [...(inline?.[1] ? [inline[1]] : []), ...rest].map(clean);
  return items.filter((s) => s && !NONE.test(s));
}

/** `security` / `money` / `data` when the item is about it, else null. */
export function classify(item) {
  return RISK.find(([, re]) => re.test(item))?.[0] ?? null;
}

const TOP = /^(tools|apps|packages|docs)\/([^/]+)/;
/** The module of an item: its «path:» prefix, else the most frequent `<top>/<name>` of the PR's files. */
export function moduleOf(item, files) {
  const prefix = /^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*):\s/.exec(item);
  if (prefix) return prefix[1];
  const own = TOP.exec(item);
  if (own) return `${own[1]}/${own[2]}`;
  const count = new Map();
  for (const f of files) {
    const m = TOP.exec(f);
    if (m) count.set(`${m[1]}/${m[2]}`, (count.get(`${m[1]}/${m[2]}`) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'інше';
}

const marker = (pr) => `<!-- followups:PR-${pr} -->`;

/**
 * The writes to make: [{ kind: 'create', title, body } | { kind: 'comment', issue, body }]. `existing`: open follow-up
 * issues [{ number, title, body, comments: [text] }]. Nothing is planned for a PR the issue already records (marker).
 */
export function plan({ pr, items, files, existing }) {
  const actions = [];
  const groups = new Map();
  for (const item of items) {
    const risk = classify(item);
    if (risk) {
      const title = `Доробка (${risk}): ${item}`.slice(0, 120);
      if (!existing.some((e) => e.title === title)) actions.push({ kind: 'create', title, body: `${marker(pr)}\n${item}\n\nPR #${pr}` });
      continue;
    }
    const title = `Доробки: ${moduleOf(item, files)}`;
    if (!groups.has(title)) {
      groups.set(title, []);
      actions.push({ kind: 'group', title });
    }
    groups.get(title).push(item);
  }
  return actions.flatMap((a) => {
    if (a.kind !== 'group') return [a];
    const text = `${marker(pr)}\nPR #${pr}:\n${groups.get(a.title).map((i) => `- ${i}`).join('\n')}`;
    const found = existing.find((e) => e.title === a.title);
    if (!found) return [{ kind: 'create', title: a.title, body: text }];
    if ([found.body, ...(found.comments ?? [])].some((t) => String(t ?? '').includes(marker(pr)))) return [];
    return [{ kind: 'comment', issue: found.number, body: text }];
  });
}

const USAGE = 'usage: node tools/followups/index.mjs <PR> [--apply]   (dry-run unless --apply)';
const json = async (gh, args) => JSON.parse(await gh(args));
const paged = async (gh, path) => JSON.parse(await gh([path, '--paginate', '--slurp'])).flat();

/** CLI body. Exit 0 done (or dry-run), 1 a GitHub call failed, 2 usage. */
export async function run(argv, { gh = ghApi, out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  const apply = argv.includes('--apply');
  const nums = argv.filter((a) => a !== '--apply');
  if (nums.length !== 1 || !/^#?\d+$/.test(nums[0])) {
    err(USAGE);
    return 2;
  }
  const pr = Number(nums[0].replace('#', ''));
  try {
    const items = parseFollowUps((await json(gh, [`repos/{owner}/{repo}/pulls/${pr}`])).body);
    if (!items.length) {
      out(`PR #${pr}: no follow-ups`);
      return 0;
    }
    const files = (await paged(gh, `repos/{owner}/{repo}/pulls/${pr}/files?per_page=100`)).map((f) => f.filename);
    const open = (await paged(gh, 'repos/{owner}/{repo}/issues?state=open&labels=follow-up&per_page=100')).filter((i) => !i.pull_request);
    const existing = await Promise.all(
      open.map(async (i) => ({
        number: i.number,
        title: i.title,
        body: i.body ?? '',
        comments: i.title.startsWith('Доробки: ') ? (await paged(gh, `repos/{owner}/{repo}/issues/${i.number}/comments?per_page=100`)).map((c) => c.body) : [],
      })),
    );
    const actions = plan({ pr, items, files, existing });
    out(`PR #${pr}: ${items.length} follow-up(s), ${actions.length} write(s)${apply ? '' : ' (dry-run; --apply writes)'}`);
    let failed = false;
    for (const a of actions) {
      out(a.kind === 'create' ? `create «${a.title}»` : `comment on #${a.issue}`);
      if (!apply) continue;
      try {
        const args =
          a.kind === 'create'
            ? ['repos/{owner}/{repo}/issues', '-X', 'POST', '-f', `title=${a.title}`, '-f', `body=${a.body}`, '-f', 'labels[]=follow-up']
            : [`repos/{owner}/{repo}/issues/${a.issue}/comments`, '-X', 'POST', '-f', `body=${a.body}`];
        await gh(args);
      } catch (e) {
        failed = true;
        err(`write failed (${a.kind === 'create' ? a.title : `#${a.issue}`}): ${e.message}`);
      }
    }
    return failed ? 1 : 0;
  } catch (e) {
    err(`error: ${e.message}`);
    return 1;
  }
}
