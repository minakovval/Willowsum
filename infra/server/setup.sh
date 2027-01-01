#!/usr/bin/env bash
# Server base of the «Старт» server (release cloud C3; NFR-01 FR1, CICD-07 FR1): Docker, automatic security updates,
# the reverse proxy with TLS and HSTS; since C5c part 2 also the fixed delivery script of ADR-0016, the fetcher of approved
# releases and its timer, and the limits of the Run Command user (step 4); since C5d the application network and the proxy route to the live API slot; since #2177 the
# path of the application containers to PostgreSQL 16 on this server (step 3b). Run by the owner in their own SSH session, as root:  sudo bash setup.sh
# Idempotent: every step checks first and changes only what differs; running it twice changes nothing the second time.
# Needs no secret and no token; it reads nothing from the cloud and does not touch the SSH settings or the cloud network.
# Its only firewall rules live in two files of their own: imds-guard (step 2c, the instance metadata closed to the Run
# Command user and to the proxy) and db-guard (step 3b, TCP 5432 only from the database network). Steps and rollback:
# docs/ops/server-base.md.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
target=/opt/willowsum/proxy
domain=app.mirasum.com

log() { printf '== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
# Wait for the apt lock (Ubuntu's apt-daily holds it after a boot) instead of failing at once.
apt-get() { command apt-get -o DPkg::Lock::Timeout=300 "$@"; }

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash setup.sh"
[ -r /etc/os-release ] && . /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || die "tested on Ubuntu 24.04 only (found: ${PRETTY_NAME:-unknown})"
for f in compose.yaml Caddyfile placeholder/index.html db-guard db-logins compose.app.yaml deploy watch imds-guard; do [ -f "$here/$f" ] || die "missing $here/$f: copy the whole infra/server folder"; done
for f in fetch-release willowsum-fetch-release.service willowsum-fetch-release.timer delivery.env.example; do [ -f "$here/$f" ] || die "missing $here/$f: copy the whole infra/server folder"; done
[ -f "$here/registry-login.sh" ] || die "missing $here/registry-login.sh: copy the whole infra/server folder"
for f in logs/journald-willowsum.conf logs/log-scan logs/willowsum-log-scan.service logs/willowsum-log-scan.timer backup/alert-send; do
  [ -f "$here/$f" ] || die "missing $here/$f: copy the whole infra/server folder"
done

export DEBIAN_FRONTEND=noninteractive

# 1. Docker Engine and the compose plugin from Docker's own apt repository (signed; the key is fetched over HTTPS once).
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  log "installing Docker"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  if [ ! -s /etc/apt/keyrings/docker.asc ]; then
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc.new
    # Docker's published release key (docs.docker.com, «Install using the apt repository»); anything else: stop.
    fpr="$(gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc.new 2>/dev/null | awk -F: '$1=="fpr"{print $10; exit}' || true)"
    [ "$fpr" = 9DC858229FC7DD38854AE2D88D81803C0EBFCD88 ] || { rm -f /etc/apt/keyrings/docker.asc.new; die "unexpected Docker apt key: ${fpr:-none}"; }
    install -m 0644 /etc/apt/keyrings/docker.asc.new /etc/apt/keyrings/docker.asc
    rm -f /etc/apt/keyrings/docker.asc.new
  fi
  arch="$(dpkg --print-architecture)"
  echo "deb [arch=${arch} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list.new
  if ! cmp -s /etc/apt/sources.list.d/docker.list.new /etc/apt/sources.list.d/docker.list 2>/dev/null; then
    mv /etc/apt/sources.list.d/docker.list.new /etc/apt/sources.list.d/docker.list
  else
    rm -f /etc/apt/sources.list.d/docker.list.new
  fi
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
else
  log "Docker already installed"
fi
systemctl enable --now docker >/dev/null
# The proxy's default route needs `gw_priority` (compose.yaml; imds-guard closes the metadata on that bridge, F6). An
# older Docker found on the server is not upgraded here: stop with the reason.
at_least() { [ -n "$1" ] && [ "$(printf '%s\n%s\n' "$2" "${1#v}" | sort -V | head -n1)" = "$2" ]; }
upgrade="upgrade from Docker's apt repository (apt-get update && apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin), then run setup.sh again"
engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
at_least "$engine" 28.0.0 || die "Docker Engine 28.0 or newer is needed (found: ${engine:-none}): $upgrade"
compose="$(docker compose version --short 2>/dev/null || true)"
at_least "$compose" 2.33.1 || die "Docker Compose 2.33.1 or newer is needed (found: ${compose:-none}): $upgrade"

# 2. Automatic security updates: Ubuntu security pocket only (the packages of Docker's repository are not touched, so
#    Docker and the proxy image change only when the owner decides). A reboot, when a kernel needs one, at 03:30.
log "automatic security updates"
apt-get install -y -qq unattended-upgrades >/dev/null
write_if_changed() { # write_if_changed <file> (content on stdin)
  local tmp; tmp="$(mktemp)"; cat >"$tmp"
  if cmp -s "$tmp" "$1" 2>/dev/null; then rm -f "$tmp"; else install -m 0644 "$tmp" "$1"; rm -f "$tmp"; fi
}
write_if_changed /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
write_if_changed /etc/apt/apt.conf.d/52willowsum-unattended-upgrades <<'CONF'
// Willowsum (infra/server/setup.sh): security updates only, reboot when needed.
#clear "Unattended-Upgrade::Allowed-Origins";
Unattended-Upgrade::Allowed-Origins {
	"${distro_id}:${distro_codename}-security";
	"${distro_id}ESMApps:${distro_codename}-apps-security";
	"${distro_id}ESM:${distro_codename}-infra-security";
};
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
CONF
systemctl enable --now apt-daily.timer apt-daily-upgrade.timer >/dev/null

# 2b. Logs of the host (C8a; CICD-07@cloud FR 7, FR 8): the containers write to journald (`journald` log driver), which keeps
#     30 days under a size cap; the weekly scan of the lines for personal data and its timer. Before the proxy (step 3), so
#     its first start already logs there. The effective setting is read back: a drop-in that does not apply fails the run.
log "host logs: 30 days, a size cap, weekly scan"
install -d -m 0755 /etc/systemd/journald.conf.d
if ! cmp -s "$here/logs/journald-willowsum.conf" /etc/systemd/journald.conf.d/willowsum.conf 2>/dev/null; then
  install -m 0644 "$here/logs/journald-willowsum.conf" /etc/systemd/journald.conf.d/willowsum.conf
  systemctl restart systemd-journald
fi
for k in MaxRetentionSec=30day MaxFileSec=1day; do
  systemd-analyze cat-config systemd/journald.conf 2>/dev/null | grep -qx "$k" \
    || die "journald does not keep the logs 30 days ($k): systemd-analyze cat-config systemd/journald.conf"
done
install -d -m 0755 /opt/willowsum
for p in logs/log-scan:log-scan backup/alert-send:alert-send; do # the letter is sent by the same alert-send as the backup alarm
  cmp -s "$here/${p%%:*}" "/opt/willowsum/${p##*:}" 2>/dev/null || install -o root -g root -m 0755 "$here/${p%%:*}" "/opt/willowsum/${p##*:}"
done
for f in willowsum-log-scan.service willowsum-log-scan.timer; do write_if_changed "/etc/systemd/system/$f" <"$here/logs/$f"; done
systemctl daemon-reload
systemctl enable --now willowsum-log-scan.timer >/dev/null 2>&1

# 2c. The metadata guard (ADR-0016 point 4, F6), before the proxy is started: no moment and no failed run without it.
log "instance metadata guard"
cmp -s "$here/imds-guard" /opt/willowsum/imds-guard 2>/dev/null || install -o root -g root -m 0755 "$here/imds-guard" /opt/willowsum/imds-guard
write_if_changed /etc/systemd/system/willowsum-imds-guard.service <<'CONF'
[Unit]
Description=Willowsum: the Run Command user and the proxy cannot reach the instance metadata (ADR-0016)
After=netfilter-persistent.service network-pre.target
Before=docker.service
PartOf=netfilter-persistent.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/willowsum/imds-guard

[Install]
WantedBy=multi-user.target
CONF
# Docker does not start without the guard: a failed guard must not leave the proxy with the metadata open (fail closed).
install -d -m 0755 /etc/systemd/system/docker.service.d
write_if_changed /etc/systemd/system/docker.service.d/willowsum-imds-guard.conf <<'CONF'
[Service]
ExecStartPre=/opt/willowsum/imds-guard
CONF
systemctl daemon-reload
systemctl enable willowsum-imds-guard.service >/dev/null 2>&1
# Applied on every run, with or without the Run Command user: the proxy's rule does not depend on it.
systemctl restart willowsum-imds-guard.service

# 3. The reverse proxy: files into /opt/willowsum/proxy, check the config, start or update the container.
log "reverse proxy files"
install -d -m 0755 /opt/willowsum /opt/willowsum/proxy /opt/willowsum/proxy/placeholder
for f in compose.yaml Caddyfile placeholder/index.html; do
  cmp -s "$here/$f" "$target/$f" 2>/dev/null || install -m 0644 "$here/$f" "$target/$f"
done
# The route (C5d, C5): /opt/willowsum/deploy writes upstream/active.caddy at each release, the live API slot and the web
# app served; until the first one the API answers 503 and the placeholder is shown. A route of this form is never
# overwritten here, so a re-run keeps the live release; the older one (the API slot alone) is rewritten, keeping its slot.
# site/ holds the web app the script copies out of the images (mounted read-only into the proxy).
install -d -m 0755 "$target/upstream" "$target/site"
route="$target/upstream/active.caddy"
if ! grep -q '^handle @app {$' "$route" 2>/dev/null; then
  slot="$(sed -n 's/^reverse_proxy api-\([ab]\):8080 {$/\1/p' "$route" 2>/dev/null | head -n1 || true)"
  api='respond "Not deployed" 503'
  [ -z "$slot" ] || api="$(printf 'reverse_proxy api-%s:8080 {\n\t\tlb_try_duration 10s\n\t}' "$slot")"
  printf '# Written by setup.sh; /opt/willowsum/deploy rewrites it at each release.\nhandle @app {\n\t%s\n}\nhandle {\n\timport placeholder\n}\n' "$api" >"$route"
  chmod 0644 "$route"
fi
# The application network, shared by the proxy and the application projects (neither removes it).
docker network inspect willowsum-app >/dev/null 2>&1 || docker network create willowsum-app >/dev/null
cd "$target"
docker compose config -q
image="$(docker compose config --images | head -n1)"
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
docker run --rm -v "$target/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$target/upstream:/etc/caddy/upstream:ro" "$image" \
  caddy validate --config /etc/caddy/Caddyfile >/dev/null
log "starting the proxy"
docker compose up -d --remove-orphans

# 3b. The application containers reach PostgreSQL 16 on this server (#2177, F11) over a bridge of their own with a fixed
#     subnet: internal (no route out; they go out over willowsum-app) and without the proxy, which is not attached to it.
log "database network"
db_net="$(docker network inspect -f '{{.Internal}} {{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{end}} {{index .Options "com.docker.network.bridge.name"}}' willowsum-db 2>/dev/null || true)"
if [ -z "$db_net" ]; then
  docker network create --internal --subnet 10.213.0.0/24 --gateway 10.213.0.1 -o com.docker.network.bridge.name=ws-db willowsum-db >/dev/null
elif [ "$db_net" != "true 10.213.0.0/24 10.213.0.1 ws-db" ]; then
  die "the network willowsum-db is not the one this script makes ($db_net): stop the application, docker network rm willowsum-db, run again"
fi

# The host firewall: TCP 5432 only from that bridge (and the server itself). Applied now and again at every boot.
for f in db-guard db-logins; do
  cmp -s "$here/$f" "/opt/willowsum/$f" 2>/dev/null || install -o root -g root -m 0755 "$here/$f" "/opt/willowsum/$f"
done
write_if_changed /etc/systemd/system/willowsum-db-guard.service <<'CONF'
[Unit]
Description=Willowsum: PostgreSQL is reachable only from the server itself and the application's database network
After=netfilter-persistent.service network-pre.target
PartOf=netfilter-persistent.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/willowsum/db-guard

[Install]
WantedBy=multi-user.target
CONF
systemctl daemon-reload
systemctl enable willowsum-db-guard.service >/dev/null 2>&1
systemctl restart willowsum-db-guard.service

pg=/etc/postgresql/16/main
if [ -f "$pg/pg_hba.conf" ]; then
  log "PostgreSQL: listen on the database network only, password rules for the application's roles"
  # PostgreSQL may start at boot before Docker has made the bridge: it must be able to bind the address anyway.
  write_if_changed /etc/sysctl.d/60-willowsum-db.conf <<'CONF'
net.ipv4.ip_nonlocal_bind = 1
CONF
  sysctl -q -p /etc/sysctl.d/60-willowsum-db.conf
  write_if_changed "$pg/conf.d/willowsum-app-network.conf" <<'CONF'
# Willowsum (infra/server/setup.sh, #2177): localhost and the application's database bridge, never a public address.
listen_addresses = 'localhost,10.213.0.1'
password_encryption = 'scram-sha-256'
CONF
  # Without TLS (hostssl) on purpose: the packets go from a container to this same server over an internal bridge and
  # never reach a network card (docs/ops/server-base.md). The roles are those of apps/api (module roles, the context
  # and probe roles, the one-run erasure roles) and the migration role ws_migrate; no superuser, no other database.
  write_if_changed "$pg/willowsum_hba.conf" <<'CONF'
# Willowsum (infra/server/setup.sh, #2177).
host  willowsum  ws_migrate,ws_context,ws_probe,/^ws_mod_,/^ws_era_  10.213.0.0/24  scram-sha-256
CONF
  grep -qxF 'include willowsum_hba.conf' "$pg/pg_hba.conf" || printf '\ninclude willowsum_hba.conf\n' >>"$pg/pg_hba.conf"
  # listen_addresses needs a restart, done only while it is not in effect; the pg_hba rules need only a reload.
  if [ "$(sudo -u postgres psql -XAtc 'show listen_addresses' 2>/dev/null || true)" = 'localhost,10.213.0.1' ] \
    && ss -ltnH 'sport = :5432' | awk '{print $4}' | grep -qxF 10.213.0.1:5432; then
    sudo -u postgres psql -XAtc 'select pg_reload_conf()' >/dev/null
  else
    log "restarting PostgreSQL"
    systemctl restart postgresql@16-main
  fi
  ss -ltnH 'sport = :5432' | awk '{print $4}' | grep -qxF 10.213.0.1:5432 \
    || die "PostgreSQL does not listen on 10.213.0.1:5432: journalctl -u postgresql@16-main; sudo -u postgres psql -c 'show listen_addresses'"
  # A later file or ALTER SYSTEM wins over ours and would open other addresses at the next restart: refuse it now.
  [ "$(sudo -u postgres psql -XAtc "select setting from pg_file_settings where name = 'listen_addresses' order by seqno desc limit 1" 2>/dev/null || true)" = 'localhost,10.213.0.1' ] \
    || die "another listen_addresses overrides conf.d/willowsum-app-network.conf: sudo -u postgres psql -c \"select * from pg_file_settings where name = 'listen_addresses'\"; remove it (ALTER SYSTEM RESET listen_addresses), run again"
  [ "$(sudo -u postgres psql -XAtc 'select count(*) from pg_hba_file_rules where error is not null')" = 0 ] \
    || die "pg_hba.conf has a line PostgreSQL cannot read: sudo -u postgres psql -c 'select * from pg_hba_file_rules where error is not null'"
  # The first matching line of pg_hba.conf wins and ours is included last: a wider line of the machine would undo it.
  [ "$(sudo -u postgres psql -XAtc "select count(*) from pg_hba_file_rules where type <> 'local' and (address not in ('127.0.0.1', '::1') or netmask !~ '^((255\.){3}255|ffff(:ffff){7})$') and file_name not like '%/willowsum_hba.conf'")" = 0 ] \
    || die "pg_hba.conf lets in more than localhost and the application's roles: sudo -u postgres psql -c 'select * from pg_hba_file_rules'"
else
  log "no PostgreSQL 16 cluster «main» yet: install postgresql-16, then run this script again (docs/ops/server-base.md)"
fi

# 4. Delivery (ADR-0016, variant (а)): the application project, the one delivery script and the fetcher that starts it.
#    The server looks into its delivery bucket itself (willowsum-fetch-release.timer, about every minute) and runs
#    only a release signed by the owner's run of delivery.yml. The Run Command user (ocarun) has no delivery rule any
#    more (the weekly restore drill is a timer, backup/setup-backup.sh), is not in the docker group (equal to root) and
#    cannot reach the instance metadata. The app is started only by the delivery script, never here.
log "delivery script and application project"
command -v jq >/dev/null 2>&1 || apt-get install -y -qq jq >/dev/null
install -d -m 0700 /opt/willowsum/app
cmp -s "$here/compose.app.yaml" /opt/willowsum/app/compose.yaml 2>/dev/null || install -m 0644 "$here/compose.app.yaml" /opt/willowsum/app/compose.yaml
# The registry login the delivery script sources (#2191), before the script itself.
cmp -s "$here/registry-login.sh" /opt/willowsum/registry-login.sh 2>/dev/null || install -o root -g root -m 0644 "$here/registry-login.sh" /opt/willowsum/registry-login.sh
for f in deploy watch imds-guard; do
  cmp -s "$here/$f" "/opt/willowsum/$f" 2>/dev/null || install -o root -g root -m 0755 "$here/$f" "/opt/willowsum/$f"
done
cmp -s "$here/fetch-release" /opt/willowsum/fetch-release 2>/dev/null || install -o root -g root -m 0755 "$here/fetch-release" /opt/willowsum/fetch-release
# The hook of deploy and watch: a closed event kind and the release tag to alert-send, never their free text (C8b).
[ -f "$here/alert-hook" ] || die "missing $here/alert-hook: copy the whole infra/server folder"
cmp -s "$here/alert-hook" /opt/willowsum/app/alert 2>/dev/null || install -o root -g root -m 0755 "$here/alert-hook" /opt/willowsum/app/alert
chown root:root /opt/willowsum
chmod 0755 /opt/willowsum
# The libraries that verify the request's signature, from the Ubuntu archive (no own cryptography).
python3 -c 'import jwt, cryptography' >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq python3-jwt python3-cryptography >/dev/null; }
# Where to look: written once from the example, then the owner's; empty namespace = delivery is off.
install -d -m 0755 /etc/willowsum
[ -f /etc/willowsum/delivery.env ] || install -o root -g root -m 0600 "$here/delivery.env.example" /etc/willowsum/delivery.env
[ -x /opt/willowsum/bin/rclone ] || log "no rclone yet: delivery starts after backup/setup-backup.sh has run"
for f in willowsum-fetch-release.service willowsum-fetch-release.timer; do write_if_changed "/etc/systemd/system/$f" <"$here/$f"; done
systemctl daemon-reload
systemctl enable --now willowsum-fetch-release.timer >/dev/null 2>&1
# The Run Command delivery and drill start of before (ADR-0016 variant (б)) are gone, their sudoers rules with them.
rm -f /etc/sudoers.d/willowsum-deploy
rm -f /etc/sudoers.d/willowsum-restore-drill
if id -u ocarun >/dev/null 2>&1; then
  if id -nG ocarun | tr ' ' '\n' | grep -qx docker; then log "removing ocarun from the docker group"; gpasswd -d ocarun docker >/dev/null; fi
  if sudo -l -U ocarun 2>/dev/null | grep -qE 'NOPASSWD: *ALL|\(ALL( : ALL)?\) *ALL'; then
    printf 'WARNING: another sudoers rule lets ocarun run everything. Not changed here: remove it by hand.\n' >&2
  fi
else
  log "no Run Command user (plugin off): nothing to restrict"
fi

# 5. Checks that only read: SSH stays key-only (set by the image; this script does not change it), proxy is up.
log "checks"
if [ "$(sshd -T 2>/dev/null | awk '$1=="passwordauthentication"{print $2}')" != no ]; then
  printf 'WARNING: SSH password login is not disabled. Not changed here: fix it by hand, in a second session kept open.\n' >&2
fi
# C14b: the other two ways a password or a root login would get in with port 22 open to the internet.
if [ "$(sshd -T 2>/dev/null | awk '$1=="kbdinteractiveauthentication"{print $2}')" != no ]; then
  printf 'WARNING: SSH keyboard-interactive login is not disabled. Not changed here: fix it by hand, in a second session kept open.\n' >&2
fi
case "$(sshd -T 2>/dev/null | awk '$1=="permitrootlogin"{print $2}')" in
  no | prohibit-password | without-password) ;;
  *) printf 'WARNING: SSH root login with a password is allowed. Not changed here: fix it by hand, in a second session kept open.\n' >&2 ;;
esac
timeout 20 sh -c 'until [ "$(docker inspect -f "{{.State.Running}}" willowsum-caddy 2>/dev/null)" = true ]; do sleep 1; done' \
  || die "the proxy container is not running: docker logs willowsum-caddy"
unattended-upgrade --dry-run >/dev/null 2>&1 || printf 'WARNING: unattended-upgrade dry run reported a problem; run it by hand to read it.\n' >&2
log "done. Certificates need the DNS record of ${domain} to point here; then: curl -sI https://${domain}/healthz"
