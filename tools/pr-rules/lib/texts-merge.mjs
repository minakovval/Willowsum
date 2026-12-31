// Створено: 2026-12-31 · Оновлено: 2026-12-31
// PRC-02 (owner 2026-12-31, «Лише правило, зараз»): the two text catalogues need no sync when git merges them without
// a conflict and the keys of the result match between the languages, do not repeat, and no key removed by one side is
// used by an added line of the other. No network: the caller reads the files. Every doubt is a refusal (a sync).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const TEXT_CATALOGUES = ['packages/i18n/src/messages/uk.ts', 'packages/i18n/src/messages/en.ts'];
const [UK, EN] = TEXT_CATALOGUES;

const STRING = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;
const OPEN = /^export const (?:uk|en)(?:: Messages)? = \{$/;
const CLOSE = /^\}(?: as const satisfies Record<string, string>)?;$/;
const ENTRY = new RegExp(String.raw`^  "([^"\\]+)":(?: ${STRING},)?$`);
const VALUE = new RegExp(String.raw`^    ${STRING},$`);

/**
 * The keys of a catalogue, in order, or `{ error }`. Only the shape the two files have is accepted: a header (comments,
 * `import type`), the object, one `  "key": "value",` per entry (the value may stand alone on the next line, indented by
 * four), `//` comments and blank lines. Any other line is an entry this parser cannot account for.
 */
export function parseCatalogue(source) {
  const keys = [];
  let state = 'header';
  let comment = false;
  let pending = false;
  for (const [i, line] of String(source).split('\n').entries()) {
    const bad = () => ({ error: `line ${i + 1} is not an accepted catalogue line` });
    if (pending) {
      if (!VALUE.test(line)) return bad();
      pending = false;
    } else if (state === 'header') {
      if (comment || line.startsWith('/*')) {
        const end = line.indexOf('*/');
        if (end !== -1 && end !== line.length - 2) return bad();
        comment = end === -1;
      } else if (OPEN.test(line)) state = 'body';
      else if (!(line === '' || line.startsWith('//') || /^import type \{[\w\s,]*\} from "[^"]+";$/.test(line))) return bad();
    } else if (state === 'body') {
      const m = ENTRY.exec(line);
      if (m) {
        keys.push(m[1]);
        pending = line.endsWith(':');
      } else if (CLOSE.test(line)) state = 'end';
      else if (!(line === '' || line.startsWith('  //'))) return bad();
    } else if (line !== '') return bad();
  }
  if (state !== 'end') return { error: 'the catalogue object is not closed' };
  return keys.length ? { keys } : { error: 'the catalogue is empty' };
}

/** `git merge-file -p main base head`: `{ text }`, `{ conflict }` or `{ error }`. */
function mergeFile({ base, main, head }, gitBin) {
  const dir = mkdtempSync(path.join(tmpdir(), 'texts-merge-'));
  try {
    const files = [['main', main], ['base', base], ['head', head]].map(([name, text]) => {
      const file = path.join(dir, name);
      writeFileSync(file, text);
      return file;
    });
    return { text: execFileSync(gitBin, ['merge-file', '-p', '--quiet', ...files], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }) };
  } catch (e) {
    // The exit status of `merge-file` is the number of conflicts (at most 127); anything else is a failure.
    return e.status >= 1 && e.status <= 127 ? { conflict: true } : { error: e.code ?? `exit ${e.status}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GENERATED = ['packages/api-contract/openapi.json', 'packages/api-contract/src/schema.ts'];
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|pdf|zip|gz|xlsx)$/i;

/** Why `key`, removed by one side, may still be needed by the files of the other side; '' when it is not. */
function needed(keys, files) {
  for (const f of files) {
    if (TEXT_CATALOGUES.includes(f.filename)) continue;
    if (typeof f.patch !== 'string') {
      if (GENERATED.includes(f.filename) || BINARY.test(f.filename)) continue;
      return `keys were removed and there is no patch to read for ${f.filename}`;
    }
    const added = f.patch.split('\n').filter((l) => l.startsWith('+')).join('\n');
    const key = keys.find((k) => added.includes(k));
    if (key) return `removed key ${key} is used by the other side in ${f.filename}`;
  }
  return '';
}

/**
 * `catalogues[path]` = `{ base, main, head }` file texts for both `TEXT_CATALOGUES`; `mainFiles` / `prFiles` = the
 * files each side changed since the merge base (`{ filename, patch }`). Returns `{ ok: true, keys }` or `{ ok: false, reason }`.
 */
export function textsMerge({ catalogues, mainFiles, prFiles }, { gitBin = 'git' } = {}) {
  const no = (reason) => ({ ok: false, reason });
  const merged = {};
  const removed = { main: new Set(), head: new Set() };
  for (const file of TEXT_CATALOGUES) {
    const name = path.basename(file);
    const v = catalogues[file];
    if (['base', 'main', 'head'].some((s) => typeof v?.[s] !== 'string')) return no(`a version of ${name} is missing`);
    const parsed = {};
    for (const side of ['base', 'main', 'head']) {
      parsed[side] = parseCatalogue(v[side]);
      if (parsed[side].error) return no(`${name} (${side}): ${parsed[side].error}`);
    }
    const m = mergeFile(v, gitBin);
    if (m.conflict) return no(`${name} has a merge conflict`);
    if (m.error) return no(`git merge-file failed (${m.error})`);
    const result = parseCatalogue(m.text);
    if (result.error) return no(`${name} (merged): ${result.error}`);
    const set = new Set(result.keys);
    if (set.size !== result.keys.length) return no(`${name} (merged): duplicated key ${result.keys.find((k, i) => result.keys.indexOf(k) !== i)}`);
    merged[file] = set;
    for (const side of ['main', 'head']) {
      const has = new Set(parsed[side].keys);
      for (const k of parsed.base.keys) if (!has.has(k)) removed[side].add(k);
    }
  }
  for (const [a, b, lang] of [[UK, EN, 'uk'], [EN, UK, 'en']]) {
    const only = [...merged[a]].find((k) => !merged[b].has(k));
    if (only) return no(`key only in ${lang} after the merge: ${only}`);
  }
  for (const [side, others] of [['main', prFiles], ['head', mainFiles]]) {
    const why = removed[side].size ? needed([...removed[side]], others) : '';
    if (why) return no(why);
  }
  return { ok: true, keys: merged[UK].size };
}
