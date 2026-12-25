#!/usr/bin/env bash
# Database copies of the «Старт» server (release cloud C6a; CICD-07@cloud FR 2, NFR-16@cloud FR 1, FR 2): WAL
# archiving with a segment closed at least every 5 minutes, a daily full copy, both encrypted by pgBackRest on the
# server before backup-upload sends them to the Madrid copy bucket; two latest full copies stay on the server.
# Run by the owner in their own SSH session, as root, after PostgreSQL 16 runs on the server:  sudo bash setup-backup.sh
# Behind a switch: WS_BACKUP_ENABLED=1 in /etc/willowsum/backup.env turns the copies on; any other value turns the
# timers off and changes nothing else. Idempotent: every step checks first. Needs no secret, no token and no cloud key:
# the passphrase is generated here, the bucket is reached with the server's own instance principal. Steps: README.md.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
env_file=/etc/willowsum/backup.env
base=/var/lib/willowsum/backup
cipher=/etc/pgbackrest/conf.d/willowsum-cipher.conf
pgconf=/etc/postgresql/16/main/conf.d/willowsum-archive.conf
timers="willowsum-backup-full.timer willowsum-backup-upload.timer willowsum-backup-files.timer willowsum-backup-health.timer willowsum-secrets-package.timer willowsum-secrets-package.path"
# rclone, the one upload tool with the OCI instance principal (no stored key). Pinned: version released at least 7
# days before it was locked, the sha256 of downloads.rclone.org/v1.76.1/SHA256SUMS, checked before it is installed.
rclone_version=v1.76.1
rclone_sha256=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698

log() { printf '== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash setup-backup.sh"
[ -r /etc/os-release ] && . /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || die "tested on Ubuntu 24.04 only (found: ${PRETTY_NAME:-unknown})"
for f in pgbackrest.conf postgresql-archive.conf backup-upload backup.env.example \
  willowsum-backup-full.service willowsum-backup-full.timer willowsum-backup-upload.service willowsum-backup-upload.timer \
  files-sync files-restore secrets-package restore-drill restore-drill-inside drill-image-pull backup-health alert-send willowsum-backup-health.service willowsum-backup-health.timer willowsum-backup-files.service willowsum-backup-files.timer \
  willowsum-secrets-package.service willowsum-secrets-package.timer willowsum-secrets-package.path; do
  [ -f "$here/$f" ] || die "missing $here/$f: copy the whole infra/server/backup folder"
done
[ -f "$here/../registry-login.sh" ] || die "missing $here/../registry-login.sh: copy the whole infra/server folder"

# 0. The switch. Without the file: write the example (copies off) and stop.
if [ ! -f "$env_file" ]; then
  install -d -m 0755 /etc/willowsum
  install -m 0644 "$here/backup.env.example" "$env_file"
  log "wrote $env_file with copies off: fill in WS_BACKUP_NAMESPACE, set WS_BACKUP_ENABLED=1, run again"
  exit 0
fi
if [ "$(sed -n 's/^WS_BACKUP_ENABLED=\(.*\)$/\1/p' "$env_file" | tail -n1)" != 1 ]; then
  for t in $timers; do
    if systemctl is-enabled --quiet "$t" 2>/dev/null; then systemctl disable --now "$t" >/dev/null; log "stopped $t"; fi
  done
  log "copies are off (WS_BACKUP_ENABLED is not 1 in $env_file); nothing else changed"
  exit 0
fi

command -v pg_lsclusters >/dev/null 2>&1 && pg_lsclusters -h 2>/dev/null | awk '$1==16 && $2=="main"' | grep -q . \
  || die "no PostgreSQL 16 cluster «main» on this server yet: copies are set up after the database"

export DEBIAN_FRONTEND=noninteractive
write_if_changed() { # write_if_changed <file> <mode> <owner:group> (content on stdin)
  local tmp; tmp="$(mktemp)"; cat >"$tmp"
  if cmp -s "$tmp" "$1" 2>/dev/null; then rm -f "$tmp"; else install -m "$2" -o "${3%:*}" -g "${3#*:}" "$tmp" "$1"; rm -f "$tmp"; fi
}

# 1. pgBackRest from the Ubuntu archive (signed by apt) and rclone, pinned by its sha256.
command -v pgbackrest >/dev/null 2>&1 || { log "installing pgBackRest"; apt-get update -qq; apt-get install -y -qq pgbackrest unzip age >/dev/null; }
command -v age >/dev/null 2>&1 || apt-get install -y -qq age >/dev/null
command -v unzip >/dev/null 2>&1 || apt-get install -y -qq unzip >/dev/null
if [ "$(/opt/willowsum/bin/rclone version 2>/dev/null | awk 'NR==1{print $2}')" != "$rclone_version" ]; then
  [ "$(dpkg --print-architecture)" = arm64 ] || die "the pinned rclone is for arm64 (the «Старт» server)"
  log "installing rclone $rclone_version"
  tmp="$(mktemp -d)"
  curl -fsSL "https://downloads.rclone.org/$rclone_version/rclone-$rclone_version-linux-arm64.zip" -o "$tmp/rclone.zip"
  echo "$rclone_sha256  $tmp/rclone.zip" | sha256sum -c --quiet - || { rm -rf "$tmp"; die "rclone download does not match the pinned sha256"; }
  unzip -q "$tmp/rclone.zip" -d "$tmp"
  install -d -m 0755 /opt/willowsum/bin
  install -o root -g root -m 0755 "$tmp/rclone-$rclone_version-linux-arm64/rclone" /opt/willowsum/bin/rclone
  rm -rf "$tmp"
fi

# 2. Folders, configuration and the passphrase. The passphrase is made here once and never printed; the owner copies
#    it into the password manager (README.md): without it no copy can be read.
log "pgBackRest configuration"
install -d -m 0750 -o postgres -g postgres "$base" "$base/repo" "$base/upload" "$base/lock" /var/log/pgbackrest
install -d -m 0755 /etc/pgbackrest /etc/pgbackrest/conf.d
write_if_changed /etc/pgbackrest/pgbackrest.conf 0644 root:root <"$here/pgbackrest.conf"
if [ ! -s "$cipher" ]; then
  log "generating the copy passphrase in $cipher"
  { printf '[global]\nrepo1-cipher-pass='; openssl rand -base64 48 | tr -d '\n'; printf '\n'; } | write_if_changed "$cipher" 0640 root:postgres
  printf 'NOTE: copy the passphrase into the password manager now: sudo cat %s (README.md, step 3).\n' "$cipher" >&2
fi
cmp -s "$here/backup-upload" /opt/willowsum/backup-upload 2>/dev/null || install -o root -g root -m 0755 "$here/backup-upload" /opt/willowsum/backup-upload
for p in files-sync files-restore secrets-package; do
  cmp -s "$here/$p" "/opt/willowsum/$p" 2>/dev/null || install -o root -g root -m 0755 "$here/$p" "/opt/willowsum/$p"
done
for p in backup-health alert-send; do # C6c: the age check and the letter
  cmp -s "$here/$p" "/opt/willowsum/$p" 2>/dev/null || install -o root -g root -m 0755 "$here/$p" "/opt/willowsum/$p"
done
# The registry login drill-image-pull sources (#2191), one folder up; setup.sh installs the same file.
cmp -s "$here/../registry-login.sh" /opt/willowsum/registry-login.sh 2>/dev/null || install -o root -g root -m 0644 "$here/../registry-login.sh" /opt/willowsum/registry-login.sh
for p in restore-drill restore-drill-inside drill-image-pull; do
  cmp -s "$here/$p" "/opt/willowsum/$p" 2>/dev/null || install -o root -g root -m 0755 "$here/$p" "/opt/willowsum/$p"
done

# The weekly restore drill (C7a): the Run Command user (ocarun) of the drill workflow may run this one script with no
# arguments, nothing else added to what infra/server/setup.sh gives it.
drill_sudoers="$(mktemp)"
printf '# Willowsum (setup-backup.sh, C7a): the weekly restore drill, no arguments.\nocarun ALL=(root) NOPASSWD: /opt/willowsum/restore-drill ""\n' >"$drill_sudoers"
visudo -cqf "$drill_sudoers" || { rm -f "$drill_sudoers"; die "the sudoers rule does not parse"; }
if cmp -s "$drill_sudoers" /etc/sudoers.d/willowsum-restore-drill 2>/dev/null; then rm -f "$drill_sudoers"; else install -m 0440 "$drill_sudoers" /etc/sudoers.d/willowsum-restore-drill; rm -f "$drill_sudoers"; fi

# 3. WAL archiving. archive_mode needs a restart, which the owner does at a quiet moment; until then: stop here.
write_if_changed "$pgconf" 0644 postgres:postgres <"$here/postgresql-archive.conf"
if [ "$(sudo -u postgres psql -XAtc 'show archive_mode')" != on ] || [ "$(sudo -u postgres psql -XAtc 'show archive_timeout')" != 5min ]; then
  sudo -u postgres psql -XAtc 'select pg_reload_conf()' >/dev/null
  log "restart PostgreSQL at a quiet moment (systemctl restart postgresql@16-main), then run this script again"
  exit 0
fi

# 4. The stanza and a check that a WAL segment reaches the repository, then the timers.
log "stanza and check"
sudo -u postgres pgbackrest --stanza=willowsum stanza-create >/dev/null
sudo -u postgres pgbackrest --stanza=willowsum check
for f in willowsum-backup-full.service willowsum-backup-full.timer willowsum-backup-upload.service willowsum-backup-upload.timer \
  willowsum-backup-files.service willowsum-backup-files.timer willowsum-backup-health.service willowsum-backup-health.timer willowsum-secrets-package.service willowsum-secrets-package.timer \
  willowsum-secrets-package.path; do
  write_if_changed "/etc/systemd/system/$f" 0644 root:root <"$here/$f"
done
systemctl daemon-reload
# The secrets package needs the owner's PUBLIC key (secrets-recipient.pub); until it is there only that part waits.
for t in $timers; do
  case "$t" in willowsum-secrets-package.*) [ -s /etc/willowsum/secrets-recipient.pub ] || { log "no owner public key in /etc/willowsum/secrets-recipient.pub: the secrets package waits (docs/ops/recovery-kit.md)"; continue; } ;; esac
  systemctl enable --now "$t" >/dev/null
done
if ! sudo -u postgres pgbackrest --stanza=willowsum info --output=json | grep -q '"type":"full"'; then
  log "first full copy (this can take a while)"
  systemctl start willowsum-backup-full.service
fi
systemctl list-timers --no-pager $timers
log "done. Last upload: $(cat "$base/upload/last-success" 2>/dev/null || echo 'not yet')"
