#!/bin/bash
# usage: mg.sh N — merge PR N; sync first if behind main, else go2 on the current head
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: mg.sh N}; need_pr "$N"
read M B H < <(gh api "repos/$GH_REPO/pulls/$N" --jq '"\(.merged) \(.base.ref) \(.head.sha)"')
[ "$M" = true ] && { echo "$N already merged"; exit 0; }
BEHIND=$(gh api "repos/$GH_REPO/compare/main...$H" --jq .behind_by)
NS=0
if [ "$BEHIND" != 0 ]; then
  need_wt
  (cd "$LEAD_REPO_ROOT" && timeout 240 git fetch -q origin main) ; (cd "$LEAD_WT" && git checkout -q --detach origin/main && timeout 300 node tools/pr-rules/merge-ready.mjs "$N" 2>&1 | grep -q "no sync needed") && NS=1
fi
if [ "$BEHIND" = 0 ] || [ "$NS" = 1 ]; then echo "no sync needed (behind $BEHIND)"; bash "$LEAD_DIR/go2.sh" "$N" "$H"; else bash "$LEAD_DIR/syncgo.sh" "$N"; fi
