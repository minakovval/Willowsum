#!/bin/bash
# usage: syncgo.sh N — sync branch with main via API, lead-confirm sync, wait CI, merge
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: syncgo.sh N}
P=repos/$GH_REPO/pulls/$N
[ "$(gh api "$P" --jq .state)" = open ] || { echo "$N not open"; exit 0; }
O=$(gh api "$P" --jq .head.sha)
SEC=$(gh api "$P" --jq '[.labels[].name]|index("sensitive")')
gh api -X PUT "$P/update-branch" -f expected_head_sha="$O" --jq .message || { echo "SYNC FAIL $N"; exit 1; }
S=$O
for i in $(seq 1 40); do S=$(gh api "$P" --jq .head.sha); [ "$S" != "$O" ] && break; sleep 15; done
[ "$S" = "$O" ] && { echo "NO NEW HEAD $N"; exit 1; }
echo "$N $O -> $S sec=$SEC"
if [ -n "$SEC" ] && [ "$SEC" != null ]; then bash "$LEAD_DIR/sconf.sh" "$N" "$O" "$S" sec; else bash "$LEAD_DIR/sconf.sh" "$N" "$O" "$S"; fi || exit 1
bash "$LEAD_DIR/go2.sh" "$N" "$S"
