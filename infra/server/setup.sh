#!/usr/bin/env bash
# Server base of the «Старт» server (release cloud C3; NFR-01 FR1, CICD-07 FR1): Docker, automatic security updates,
# the reverse proxy with TLS and HSTS. Run by the owner in their own SSH session, as root:  sudo bash setup.sh
# Idempotent: every step checks first and changes only what differs; running it twice changes nothing the second time.
# Needs no secret and no token; it reads nothing from the cloud and does not touch the firewall, the SSH settings or the
# cloud network. Steps and rollback: docs/ops/server-base.md.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
target=/opt/willowsum/proxy
domain=willowsum.mina.yachts

log() { printf '== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash setup.sh"
[ -r /etc/os-release ] && . /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || die "tested on Ubuntu 24.04 only (found: ${PRETTY_NAME:-unknown})"
for f in compose.yaml Caddyfile placeholder/index.html; do [ -f "$here/$f" ] || die "missing $here/$f: copy the whole infra/server folder"; done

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

# 3. The reverse proxy: files into /opt/willowsum/proxy, check the config, start or update the container.
log "reverse proxy files"
install -d -m 0755 /opt/willowsum /opt/willowsum/proxy /opt/willowsum/proxy/placeholder
for f in compose.yaml Caddyfile placeholder/index.html; do
  cmp -s "$here/$f" "$target/$f" 2>/dev/null || install -m 0644 "$here/$f" "$target/$f"
done
cd "$target"
docker compose config -q
image="$(docker compose config --images | head -n1)"
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
docker run --rm -v "$target/Caddyfile:/etc/caddy/Caddyfile:ro" "$image" caddy validate --config /etc/caddy/Caddyfile >/dev/null
log "starting the proxy"
docker compose up -d --remove-orphans

# 4. Checks that only read: SSH stays key-only (set by the image; this script does not change it), proxy is up.
log "checks"
if [ "$(sshd -T 2>/dev/null | awk '$1=="passwordauthentication"{print $2}')" != no ]; then
  printf 'WARNING: SSH password login is not disabled. Not changed here: fix it by hand, in a second session kept open.\n' >&2
fi
timeout 20 sh -c 'until [ "$(docker inspect -f "{{.State.Running}}" willowsum-caddy 2>/dev/null)" = true ]; do sleep 1; done' \
  || die "the proxy container is not running: docker logs willowsum-caddy"
unattended-upgrade --dry-run >/dev/null 2>&1 || printf 'WARNING: unattended-upgrade dry run reported a problem; run it by hand to read it.\n' >&2
log "done. Certificates need the DNS record of ${domain} to point here; then: curl -sI https://${domain}/healthz"
