// Writes the generated files, or lists the stale ones. A PNG needs a browser to draw, so its check compares the hashes
// recorded in brand/generated.lock.json: of the SVG it was drawn from and of the PNG bytes.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadSource } from './source.mjs';
import { PNG_TARGETS, TEXT_TARGETS } from './targets.mjs';

export const LOCK = 'brand/generated.lock.json';
const hash = (data) => createHash('sha256').update(data).digest('hex');

/**
 * `check: true` changes nothing. `skip` leaves targets out (by path). `render(svg, size)` draws a PNG and is called only
 * for a PNG that is stale. Returns the stale files (written ones when not checking).
 */
export async function generate(root, { check = false, skip = () => false, render } = {}) {
  const source = loadSource(root);
  const at = (file) => path.join(root, file);
  const read = (file, encoding) => (existsSync(at(file)) ? readFileSync(at(file), encoding) : undefined);
  const write = (file, data) => {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), data);
  };
  const stale = [];
  for (const target of TEXT_TARGETS.filter((t) => !skip(t.path))) {
    const current = read(target.path, 'utf8');
    const next = target.build(source, current);
    if (current === next) continue;
    stale.push(target.path);
    if (!check) write(target.path, next);
  }
  const lockText = read(LOCK, 'utf8');
  const lock = lockText ? JSON.parse(lockText) : {};
  const nextLock = { ...lock };
  for (const target of PNG_TARGETS.filter((t) => !skip(t.path))) {
    const drawing = target.build(source);
    const input = hash(`${target.size}\n${drawing}`);
    const current = read(target.path);
    if (current && lock[target.path]?.input === input && lock[target.path]?.output === hash(current)) continue;
    stale.push(target.path);
    if (check) continue;
    const png = await render(drawing, target.size);
    write(target.path, png);
    nextLock[target.path] = { input, output: hash(png) };
  }
  if (!check) {
    const text = `${JSON.stringify(nextLock, null, 2)}\n`;
    if (text !== lockText) write(LOCK, text);
  }
  return stale;
}
