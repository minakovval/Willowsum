#!/usr/bin/env node
// Створено: 2026-12-12 · Оновлено: 2026-12-12
// PRC-02, automation 5: `node tools/pr-rules/merge-gate.mjs <PR> [--head <sha>]` — the `merge-gate` check of
// .github/workflows/merge-gate.yml (see tools/pr-rules/README.md). Needs `gh` with GH_TOKEN and GH_REPO.
import { ghApi } from './lib/merge-ready.mjs';
import { main } from './lib/merge-gate.mjs';

process.exitCode = await main(process.argv.slice(2), { gh: ghApi });
