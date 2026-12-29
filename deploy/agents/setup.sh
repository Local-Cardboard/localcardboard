#!/usr/bin/env bash
# Sets up a fresh Ubuntu 26.04 server for running many agents at once.
#
#   deploy/agents/setup.sh        (as root, safe to run again)
#
# It holds no secrets and signs in to nothing.
set -euo pipefail

AGENT=${LCB_AGENT_USER:-agent}
NODE_MAJOR=26
BUN_VERSION=1.5.0
RUST_VERSION=1.100.1
# The dev machine follows nightly too, and T3 Code wants linked machines on close versions.
T3_CHANNEL=${LCB_T3_CHANNEL:-nightly}
# Estimated for 32 CPUs and 64 GB.
HEAVY_SLOTS=${LCB_HEAVY_SLOTS:-2}
TEST_RUNS=${LCB_TEST_RUNS:-4}

[ "$(id -u)" = 0 ] || { echo "setup.sh: run this as root" >&2; exit 2; }
# shellcheck source=/dev/null
. /etc/os-release
[ "$ID $VERSION_ID" = "ubuntu 26.04" ] || { echo "setup.sh: this needs Ubuntu 26.04, not $PRETTY_NAME" >&2; exit 2; }
# Runs a script from standard input as the agents' account.
as_agent() { sudo -iu "$AGENT" XDG_RUNTIME_DIR="/run/user/$(id -u "$AGENT")" bash -euo pipefail -s -- "$@"; }
step() { printf '\n== %s\n' "$*"; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

step "Packages"
# Postgres takes its text encoding from the locale it is installed under.
export DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
apt-get update -q
apt-get install -yq --no-install-recommends \
  build-essential ca-certificates curl dbus-user-session gh git iproute2 jq libatomic1 libpam-systemd \
  openssh-server pkg-config \
  needrestart postgresql-18 postgresql-18-postgis-3 procps ripgrep rsync shellcheck sudo ufw \
  unattended-upgrades unzip util-linux xz-utils

step "Security updates"
# Updates still install by themselves, but restarting Postgres would end the test runs going.
# needrestart restarts it after a library update, and its own packages stop it to upgrade.
install -d /etc/needrestart/conf.d
# shellcheck disable=SC2016  # Perl's variable, not the shell's
echo '$nrconf{override_rc}{qr(^postgresql)} = 0;' >/etc/needrestart/conf.d/60-localcardboard.conf
echo 'Unattended-Upgrade::Package-Blacklist { "^postgresql-"; };' >/etc/apt/apt.conf.d/60localcardboard

step "The $AGENT account"
id "$AGENT" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$AGENT"
home=$(getent passwd "$AGENT" | cut -d: -f6)
# The keys Vultr gave root also open this account.
if [ -s /root/.ssh/authorized_keys ] && [ ! -e "$home/.ssh/authorized_keys" ]; then
  install -d -m 700 -o "$AGENT" -g "$AGENT" "$home/.ssh"
  install -m 600 -o "$AGENT" -g "$AGENT" /root/.ssh/authorized_keys "$home/.ssh/authorized_keys"
fi
# Keys only, once there is a key to get in with.
if [ -s "$home/.ssh/authorized_keys" ]; then
  echo 'PasswordAuthentication no' >/etc/ssh/sshd_config.d/00-localcardboard.conf
  systemctl reload-or-restart ssh
fi
# User services keep running after the last SSH session ends.
loginctl enable-linger "$AGENT"

step "Node $NODE_MAJOR, Bun $BUN_VERSION and the agents"
if [[ $(node --version 2>/dev/null || :) != "v$NODE_MAJOR."* ]]; then
  case $(uname -m) in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "setup.sh: no Node for $(uname -m)" >&2; exit 2 ;; esac
  from=https://nodejs.org/dist/latest-v$NODE_MAJOR.x
  curl -fsSL "$from/SHASUMS256.txt" -o "$work/sums"
  file=$(awk '{print $2}' "$work/sums" | grep -- "-linux-$arch.tar.xz\$")
  curl -fsSL "$from/$file" -o "$work/$file"
  (cd "$work" && grep " $file\$" sums | sha256sum -c -)
  tar -xJf "$work/$file" -C /usr/local --strip-components=1 --no-same-owner --exclude='*.md' --exclude=LICENSE
fi
npm install -g --no-fund --no-audit "bun@$BUN_VERSION"
npm install -g --no-fund --no-audit @openai/codex
# Claude Code updates itself, so it belongs to the account that runs it.
as_agent <<'SH'
[ -x ~/.local/bin/claude ] || curl -fsSL https://claude.ai/install.sh | bash
SH

step "Rust $RUST_VERSION"
as_agent "$RUST_VERSION" <<'SH'
[ -x ~/.cargo/bin/rustup ] || curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
~/.cargo/bin/rustup toolchain install "$1" --profile minimal --component clippy --component rustfmt --no-self-update
~/.cargo/bin/rustup default "$1"
SH

# On the PATH of commands sent over SSH too, which read no login profile.
for tool in cargo cargo-clippy cargo-fmt clippy-driver rustc rustfmt rustup; do ln -sfn "$home/.cargo/bin/$tool" "/usr/local/bin/$tool"; done
ln -sfn "$home/.local/bin/claude" /usr/local/bin/claude

step "Postgres"
# Every database here is a copy, so Postgres doesn't wait for the disk. Each wait is slow on a
# network disk, and with many test runs going it timed tests out. A crash can damage the
# databases. Use disposable copies only.
cat >/etc/postgresql/18/main/conf.d/localcardboard-agents.conf <<'CONF'
max_connections = 300
shared_buffers = 8GB
maintenance_work_mem = 256MB
max_wal_size = 8GB
synchronous_commit = off
fsync = off
full_page_writes = off
CONF
# Ask for less on a small server, such as the cheap one used to try this out.
if [ "$(awk '/MemTotal/ {print int($2 / 1048576)}' /proc/meminfo)" -lt 32 ]; then
  sed -i 's/^shared_buffers.*/shared_buffers = 512MB/' /etc/postgresql/18/main/conf.d/localcardboard-agents.conf
fi
systemctl enable -q postgresql
systemctl restart postgresql
as_postgres() { (cd / && sudo -u postgres "$@"); }
[ "$(as_postgres psql -XAtqc "SHOW server_encoding")" = UTF8 ] || { echo "setup.sh: Postgres must use UTF8. Use a fresh disposable cluster with --locale C.UTF-8 --encoding UTF8" >&2; exit 1; }
# A superuser, as migrations add extensions and one daemon test needs it (LCB-485).
[ "$(as_postgres psql -XAtqc "SELECT 1 FROM pg_roles WHERE rolname = '$AGENT'")" = 1 ] ||
  as_postgres createuser --superuser "$AGENT"

step "Limits for every session"
sed -i '/^LCB_HEAVY_SLOTS=/d; /^LCB_TEST_RUNS=/d' /etc/environment
printf 'LCB_HEAVY_SLOTS=%s\nLCB_TEST_RUNS=%s\n' "$HEAVY_SLOTS" "$TEST_RUNS" >>/etc/environment
# User services don't read /etc/environment.
install -d /etc/environment.d
printf 'LCB_HEAVY_SLOTS=%s\nLCB_TEST_RUNS=%s\n' "$HEAVY_SLOTS" "$TEST_RUNS" >/etc/environment.d/60-localcardboard.conf
printf 'fs.inotify.max_user_watches = 1048576\nfs.inotify.max_user_instances = 8192\n' >/etc/sysctl.d/60-localcardboard.conf
sysctl -q -p /etc/sysctl.d/60-localcardboard.conf || echo "setup.sh: could not raise the file watch limits" >&2

step "T3 Code"
# After the limits, as the service and every agent it starts take them from the user manager.
# It answers on this machine only. `t3 pair --tailscale` publishes it to the tailnet.
systemctl start "user@$(id -u "$AGENT").service"
as_agent "$T3_CHANNEL" <<'SH'
systemctl --user daemon-reload
[ -x ~/.local/bin/t3 ] || curl -fsSL https://t3.codes/install.sh | T3CODE_CHANNEL=$1 sh
install -d -m 700 ~/.t3
touch ~/.t3/service.env
chmod 600 ~/.t3/service.env
sed -i '/^T3CODE_HOST=/d; /^T3CODE_PORT=/d; /^T3CODE_LAN=/d' ~/.t3/service.env
printf 'T3CODE_HOST=127.0.0.1\nT3CODE_PORT=3773\n' >>~/.t3/service.env
# Installing again could restart it and stop running agents.
systemctl --user is-active -q t3code.service || ~/.local/bin/t3 service install
SH
ln -sfn "$home/.local/bin/t3" /usr/local/bin/t3

step "Tailscale and the firewall"
command -v tailscale >/dev/null || { curl -fsSL https://tailscale.com/install.sh -o "$work/tailscale.sh" && sh "$work/tailscale.sh"; }
ufw default deny incoming >/dev/null
ufw allow OpenSSH >/dev/null
ufw allow in on tailscale0 >/dev/null
ufw --force enable

step "Done"
as_agent <<'SH'
for tool in node bun cargo claude codex t3 gh psql; do printf '%-7s %s\n' "$tool" "$("$tool" --version | head -1)"; done
psql -XAtc "SELECT 'Postgres answers as ' || current_user" postgres
SH
echo "Limits: $TEST_RUNS test runs and $HEAVY_SLOTS heavy commands at a time"
# A running T3 Code keeps the limits it started with, and restarting it stops its agents.
as_agent "LCB_HEAVY_SLOTS=$HEAVY_SLOTS" "LCB_TEST_RUNS=$TEST_RUNS" <<'SH'
pid=$(systemctl --user show -P MainPID t3code.service)
for limit in "$@"; do
  grep -qzxF -- "$limit" "/proc/$pid/environ" && continue
  echo "T3 Code is still using its old limits. Once its agents are done, run this as $USER: t3 service restart"
  break
done
SH
