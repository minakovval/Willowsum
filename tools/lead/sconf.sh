#!/bin/bash
# usage: sconf.sh N — the lead's sync confirmation of PR N, only through merge-ready --sync-confirm (merge checklist,
# «The lead confirms a sync itself»; merge-sync-confirm.md): it checks every condition and posts nothing when one fails.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: sconf.sh N}; need_pr "$N"
need_wt
cd "$LEAD_WT" && timeout 300 node tools/pr-rules/merge-ready.mjs "$N" --sync-confirm
