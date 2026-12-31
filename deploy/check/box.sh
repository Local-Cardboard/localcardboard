#!/usr/bin/env bash
# A rehearsal box: a throwaway Ubuntu 26.04 server on this machine, made on demand.
# It is a rootless podman container with systemd as PID 1, capped at 4 CPUs and 8 GiB
# with no swap, the size of the planned server.
set -euo pipefail

ROOT=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
FOLDER=$(printf %s "${ROOT##*/}" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C tr -c '[:lower:][:digit:]' _)
NAME="${FOLDER:0:24}-$(printf %s "$ROOT" | sha256sum | cut -c1-16)"
BOX="lcb-box-$NAME"
NET="$BOX-net"
LABEL="lcb.box=$BOX"
HELPER=lcb.box.helper=yes
IMAGE_TAG=localhost/lcb-box:26.04
IMAGE_HASH_LABEL=lcb.containerfile.sha256
NODE_IMAGE=docker.io/library/node:26
CPUS=4
MEMORY=8g
MEMORY_BYTES=8589934592
EVIDENCE="${LCB_BOX_HOME:-$HOME/lcb-box}/$NAME/evidence"
REPORT=

usage() {
  cat <<EOF
Usage: deploy/check/box.sh <command>

  up                         make the box and wait until systemd says running
  exec <command...>          run a command line in the box with bash, and exit with its code
  put <file> <path in box>   copy one file into the box
  get <path in box> <file>   copy one file out of the box
  reboot                     restart the box and wait until systemd says running
  probe [NAME=value...] <script> [args...]
                             run a Node script beside the box, on its 127.0.0.1, with no cap
  outside <command...>       run a command line from another machine on the box's network,
                             which finds the box at \$BOX_ADDRESS
  down                       remove the containers and the network this script started

Box: $BOX. Evidence: $EVIDENCE.
EOF
}

say() {
  printf '%s\n' "$*"
  [ -z "$REPORT" ] || printf '%s\n' "$*" >>"$REPORT"
}
die() {
  say "box.sh: $*" >&2
  exit 1
}
need_podman() {
  command -v podman >/dev/null || die "podman is missing: install it with sudo agent-pkg-install podman"
}
need_box() {
  need_podman
  podman container exists "$BOX" && return
  die "box $BOX is not up: run deploy/check/box.sh up"
}
seconds_since() { awk -v from="$1" -v to="$EPOCHREALTIME" 'BEGIN { printf "%.1f", to - from }'; }

# Each up and reboot keeps its report as a numbered evidence file with a stamp.
start_report() {
  mkdir -p "$EVIDENCE"
  local last
  last=$(find "$EVIDENCE" -maxdepth 1 -type f -printf '%f\n' | sed -n 's/^\([0-9]\+\)-.*/\1/p' | sort -n | tail -1)
  REPORT=$(printf '%s/%02d-%s.txt' "$EVIDENCE" "$((10#${last:-0} + 1))" "$1")
  printf 'box: %s  commit: %s  at: %s\n' \
    "$BOX" "$(git -C "$ROOT" rev-parse --short HEAD)" "$(date '+%Y-%m-%d %H:%M:%S %Z')" >"$REPORT"
}

# The 60 s limit counts from here, so a slow first image build does not use it up.
wait_running() {
  local from=$1 waited=$EPOCHREALTIME state
  while :; do
    state=$(podman exec "$BOX" systemctl is-system-running 2>/dev/null) || true
    case $state in
      running) break ;;
      degraded)
        podman exec "$BOX" systemctl --failed --no-legend >&2 || true
        die "the box booted degraded: the units above failed"
        ;;
    esac
    [ "$(seconds_since "$waited" | cut -d. -f1)" -lt 60 ] ||
      die "the box is not running after 60 s: systemd says ${state:-nothing}"
    sleep 0.2
  done
  say "systemd: running $(seconds_since "$from") s after start"
  say "failed units: $(podman exec "$BOX" systemctl --failed --no-legend | wc -l)"
}

# Reads the cap from the host, not from inside: inside, the box sees the host's CPUs and
# memory. Rootless podman applies the cap only when the user's slice has the cpu and
# memory controllers, so a miss shows here and nowhere else.
check_cap() {
  local memory swap cpus cgroup dir
  read -r memory swap cpus cgroup < <(podman inspect -f \
    '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.NanoCpus}} {{.State.CgroupPath}}' "$BOX")
  dir="/sys/fs/cgroup$cgroup"
  local max swap_max cpu_max
  max=$(cat "$dir/memory.max")
  swap_max=$(cat "$dir/memory.swap.max")
  cpu_max=$(cat "$dir/cpu.max")
  say "podman: memory $memory, memory plus swap $swap, CPUs $((cpus / 1000000000))"
  say "cgroup $dir: memory.max $max, memory.swap.max $swap_max, cpu.max $cpu_max"
  [ "$memory" = "$MEMORY_BYTES" ] && [ "$swap" = "$MEMORY_BYTES" ] && [ "$cpus" = "${CPUS}000000000" ] &&
    [ "$max" = "$MEMORY_BYTES" ] && [ "$swap_max" = 0 ] && [ "$cpu_max" = "${CPUS}00000 100000" ] ||
    die "the box is not capped at $CPUS CPUs and $MEMORY with no swap: see the lines above"
}

# Reuse the tagged image when Containerfile has no COPY/ADD context dependencies and its hash
# matches the image label, skipping a redundant podman build round-trip on every `up`.
ensure_image() {
  local containerfile="$ROOT/deploy/check/Containerfile"
  if [ -f "$containerfile" ] && ! grep -Eiq '^[[:space:]]*(COPY|ADD)[[:space:]]' "$containerfile"; then
    local want current id hash
    want=$(sha256sum "$containerfile" | cut -d' ' -f1)
    if current=$(podman image inspect -f \
      "{{.Id}} {{if .Config.Labels}}{{index .Config.Labels \"$IMAGE_HASH_LABEL\"}}{{end}}" \
      "$IMAGE_TAG" 2>/dev/null); then
      read -r id hash <<<"$current"
      if [ -n "$id" ] && [ "$hash" = "$want" ]; then
        printf '%s\n' "$id"
        return 0
      fi
    fi
    podman build -q -t "$IMAGE_TAG" --label "$IMAGE_HASH_LABEL=$want" "$ROOT/deploy/check"
    return
  fi
  podman build -q -t "$IMAGE_TAG" "$ROOT/deploy/check"
}

up() {
  need_podman
  ! podman container exists "$BOX" || die "box $BOX is already up: run deploy/check/box.sh down first"
  start_report up
  local from=$EPOCHREALTIME image_id
  image_id=$(ensure_image)
  podman network exists "$NET" || podman network create --label "$LABEL" "$NET" >/dev/null
  # The checkout is a throwaway overlay (:O): the box may write to it, and the writes stay
  # out of the checkout and go at the next reboot or down.
  podman run -d --name "$BOX" --label "$LABEL" --hostname box --network "$NET" \
    --systemd=always --cpus="$CPUS" --memory="$MEMORY" --memory-swap="$MEMORY" \
    --cap-add=NET_ADMIN -v "$ROOT:/checkout:O" "$image_id" >/dev/null
  wait_running "$from"
  say "system: $(podman exec "$BOX" sh -c '. /etc/os-release && echo "$PRETTY_NAME"'), $(podman exec "$BOX" systemctl --version | head -1)"
  check_cap
  say "evidence: $REPORT"
}

reboot() {
  need_box
  start_report reboot
  local from=$EPOCHREALTIME
  podman restart "$BOX" >/dev/null
  wait_running "$from"
  say "evidence: $REPORT"
}

in_box() {
  need_box
  [ $# -gt 0 ] || die "exec needs a command"
  podman exec -i "$BOX" bash -c "$*"
}

put() {
  need_box
  [ $# = 2 ] && [ -f "$1" ] || die "put needs a file on this machine and a path in the box"
  podman cp "$1" "$BOX:$2"
}

get() {
  need_box
  [ $# = 2 ] || die "get needs a path in the box and a file on this machine"
  podman cp "$BOX:$1" "$2"
}

# A load probe runs here, not in the box, so it takes none of the site's CPUs. It shares
# the box's network, so 127.0.0.1 is the box. It sees the checkout read-only, from its root.
probe() {
  need_box
  local settings=()
  while [ $# -gt 0 ] && [[ $1 =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
    settings+=(-e "$1")
    shift
  done
  [ $# -gt 0 ] && [ -f "$1" ] || die "probe needs a Node script"
  local script
  script=$(realpath "$1")
  shift
  podman run --rm -i --label "$LABEL" --label "$HELPER" --network "container:$BOX" \
    -v "$ROOT:/checkout:ro" -v "$script:/probe/${script##*/}:ro" -w /checkout \
    "${settings[@]}" "$NODE_IMAGE" node "/probe/${script##*/}" "$@"
}

# Another machine: a second container on the box's network, the way the outside reaches
# the server. It sees the checkout read-only, from its root.
outside() {
  need_box
  [ $# -gt 0 ] || die "outside needs a command"
  local address
  address=$(podman inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$BOX")
  podman run --rm -i --label "$LABEL" --label "$HELPER" --network "$NET" -e BOX_ADDRESS="$address" \
    -v "$ROOT:/checkout:ro" -w /checkout "$NODE_IMAGE" bash -c "$*"
}

# Removes only what carries this box's label: the box, any probe or outside container
# still running, and the box's network.
down() {
  need_podman
  # A probe shares the box's network, so it goes first. It is throwaway, so it gets no grace.
  podman ps -aq --filter "label=$LABEL" --filter "label=$HELPER" | xargs -r podman rm -f -t 0 >/dev/null
  podman ps -aq --filter "label=$LABEL" | xargs -r podman rm -f -t 10 >/dev/null
  podman network ls -q --filter "label=$LABEL" | xargs -r podman network rm >/dev/null
  [ -z "$(podman ps -aq --filter "label=$LABEL")" ] && [ -z "$(podman network ls -q --filter "label=$LABEL")" ] ||
    die "something of $BOX is left: see podman ps -a and podman network ls"
  say "box $BOX is down: no container or network left"
}

command=${1:-help}
[ $# = 0 ] || shift
case $command in
  up) up ;;
  exec) in_box "$@" ;;
  put) put "$@" ;;
  get) get "$@" ;;
  reboot) reboot ;;
  probe) probe "$@" ;;
  outside) outside "$@" ;;
  down) down ;;
  help | -h | --help) usage ;;
  *)
    usage >&2
    exit 1
    ;;
esac
