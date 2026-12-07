import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../migrate-releases.mjs';

test('migrate-releases never writes through a symlink out of --root', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-sym-'));
  const root = path.join(d, 'root');
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements/bud'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/plans/releases.md'), '| № | Ключ | Реліз |\n| --- | --- | --- |\n| 1 | poc | PoC |\n| 2 | accounts | A |\n');
  const outside = path.join(d, 'outside.md');
  const text = '**Реліз:** PoC v2 BUD-01@PoC v2\n';
  fs.writeFileSync(outside, text);
  fs.symlinkSync(outside, path.join(root, 'docs/requirements/bud/BUD-01.md'));
  const map = path.join(d, 'map.json');
  fs.writeFileSync(map, JSON.stringify({ slices: { 'BUD-01@PoC v2': 'accounts' } }));
  main(['--map', map, '--root', root, '--write'], { log() {}, err() {} });
  assert.equal(fs.readFileSync(outside, 'utf8'), text);
});
