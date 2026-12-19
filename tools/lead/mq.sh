#!/bin/bash
# usage: mq.sh N [N...] — merge PRs one after another (mg.sh each), one result line per PR; logs in $LEAD_LOG_DIR/mg-N.log
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
mkdir -p "$LEAD_LOG_DIR"
for n in "$@"; do need_pr "$n"; done
for n in "$@"; do
  bash "$LEAD_DIR/mg.sh" "$n" > "$LEAD_LOG_DIR/mg-$n.log" 2>&1
  echo "== $n: $(tail -1 "$LEAD_LOG_DIR/mg-$n.log")"
done
