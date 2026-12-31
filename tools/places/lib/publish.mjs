// Створено: 2026-12-31
// `publish <dir>`: a built base as the release `places-<label>` of this repository, through `gh api` (REST). A draft
// until GitHub has every file with the size and digest of ours; run again, it continues the draft.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkDirectory, fileOf, sha256File } from './format.mjs';

const legal = (name) => fileURLToPath(new URL(`../../../docs/legal/${name}`, import.meta.url));
const run = promisify(execFile);
const ghApi = async (args) => (await run('gh', ['api', ...args], { maxBuffer: 1 << 26 })).stdout;
/**
 * A whole list, page by page: `gh api --paginate` can stop after the first page without saying so. `url` carries
 * `per_page=100`; `--jq '.[]'` prints one JSON object per line.
 */
async function list(gh, url, fields) {
  const all = [];
  for (let page = 1; ; page++) {
    const lines = (await gh([`${url}&page=${page}`, '--jq', `.[] | {${fields}}`])).split('\n').filter(Boolean);
    all.push(...lines.map((line) => JSON.parse(line)));
    if (lines.length < 100) return all;
  }
}

export async function publish(dir, { release, gh = ghApi, log = console.log }) {
  const problems = checkDirectory(dir);
  if (problems.length) throw new Error(problems.join('\n'));
  const index = path.join(dir, 'index.json');
  if (sha256File(index) !== release.indexSha256 || JSON.parse(fs.readFileSync(index, 'utf8')).label !== release.label)
    throw new Error('release.json does not pin this build: set its label and indexSha256, commit, then publish');
  const files = [
    // The names come from the country codes: what index.json calls a file could point outside the directory.
    ...Object.keys(JSON.parse(fs.readFileSync(index, 'utf8')).countries).map((cc) => [fileOf(cc), path.join(dir, fileOf(cc))]),
    ['index.json', index],
    ['NOTICE.txt', legal('places-base-NOTICE.txt')],
    ['LICENSE-Apache-2.0.txt', legal('Apache-2.0.txt')],
  ].map(([name, file]) => ({ name, file, size: fs.statSync(file).size, digest: `sha256:${sha256File(file)}` }));

  const api = `repos/${release.repository}/releases`;
  const tag = `places-${release.label}`;
  let found = (await list(gh, `${api}?per_page=100`, 'id,tag_name,draft')).find((r) => r.tag_name === tag);
  if (found && !found.draft) throw new Error(`${tag} is already published; a changed base needs a new label`);
  found ??= JSON.parse(
    await gh([
      ...['--method', 'POST', api, '-f', `tag_name=${tag}`, '-f', `name=${tag}`],
      ...['-f', 'body=Base of places for BUD-14 (tools/places). Sources and licences: NOTICE.txt.'],
      ...['-F', 'draft=true', '-f', 'make_latest=false'],
    ]),
  );

  const assetsUrl = `${api}/${found.id}/assets?per_page=100`;
  const same = (a, f) => a?.state === 'uploaded' && a.size === f.size && a.digest === f.digest;
  const there = new Map((await list(gh, assetsUrl, 'id,name,size,digest,state')).map((a) => [a.name, a]));
  for (const [i, f] of files.entries()) {
    const old = there.get(f.name);
    if (same(old, f)) continue;
    if (old) await gh(['--method', 'DELETE', `${api}/assets/${old.id}`]);
    log(`${i + 1}/${files.length} ${f.name}`);
    const url = `https://uploads.github.com/${api}/${found.id}/assets?name=${f.name}`;
    const sent = JSON.parse(
      await gh(['--method', 'POST', url, '-H', 'Content-Type: application/octet-stream', '--input', f.file]),
    );
    if (!same(sent, f)) throw new Error(`${f.name}: what GitHub received differs from the file; the release stays a draft`);
  }
  const all = await list(gh, assetsUrl, 'id,name,size,digest,state');
  if (all.length !== files.length || !files.every((f) => same(all.find((a) => a.name === f.name), f)))
    throw new Error(`${tag}: its files differ from the directory; the release stays a draft`);
  await gh(['--method', 'PATCH', `${api}/${found.id}`, '-F', 'draft=false', '-f', 'make_latest=false']);
  log(`published ${tag}: ${files.length} files`);
}
