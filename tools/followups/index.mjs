#!/usr/bin/env node
// Створено: 2026-12-10 · Оновлено: 2026-12-10
// `node tools/followups/index.mjs <PR> [--apply]` — the «Follow-ups» of a PR as issues (review 57, item 20): one
// «Доробки: <module>» issue per module (comment when open), money / data / security items each their own. Dry-run unless
// --apply. Needs `gh` (REST only). README.md.
import { run } from './lib.mjs';

process.exitCode = await run(process.argv.slice(2));
