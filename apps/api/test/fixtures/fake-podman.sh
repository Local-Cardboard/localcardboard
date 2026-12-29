#!/usr/bin/env bash
set -euo pipefail
S=$FAKE_PODMAN
matches() {
  local dir=$1 filter
  shift
  for filter; do grep -qxF -- "$filter" "$dir/labels" || return 1; done
}
list() {
  local kind=$1 dir filters=()
  shift
  for arg; do [[ $arg != label=* ]] || filters+=("${arg#label=}"); done
  for dir in "$S/$kind"/*/; do
    [ -d "$dir" ] && matches "$dir" "${filters[@]}" && basename "$dir"
  done
  return 0
}
names() { for arg; do [[ $arg == -* || $arg =~ ^[0-9]+$ ]] || echo "$arg"; done; }
case "$1 ${2-}" in
"container exists") [ -d "$S/containers/$3" ] ;;
"network exists") [ -d "$S/networks/$3" ] ;;
"network create")
  mkdir "$S/networks/$5"
  echo "$4" >"$S/networks/$5/labels"
  ;;
"network ls") list networks "$@" ;;
"network rm") names "${@:3}" | while read -r name; do rm -r "$S/networks/$name"; done ;;
"ps -aq") list containers "$@" ;;
"rm -f") names "${@:3}" | while read -r name; do rm -r "$S/containers/$name"; done ;;
"image inspect")
  shift 2
  while [[ $1 == -* ]]; do
    case $1 in -f | --format) shift ;; esac
    shift
  done
  key=${1//[^A-Za-z0-9._-]/_}
  [ -f "$S/images/$key" ] || { echo "Error: no such image $1" >&2; exit 125; }
  cat "$S/images/$key"
  ;;
build*)
  shift
  tag="" label=""
  while [ $# -gt 0 ]; do
    case $1 in
    -t) tag=$2; shift ;;
    --label) label=${2#*=}; shift ;;
    esac
    shift
  done
  mkdir -p "$S/images"
  echo build >>"$S/builds"
  id="built-here-$(wc -l <"$S/builds")"
  if [ -n "$tag" ]; then
    key=${tag//[^A-Za-z0-9._-]/_}
    printf '%s %s\n' "$id" "$label" >"$S/images/$key"
  fi
  echo "$id"
  ;;
run*)
  shift
  name="helper-$$" labels=() network="" checkout="" detach=""
  while [[ $1 == -* ]]; do
    case $1 in
    -d) detach=1 ;;
    --name) name=$2; shift ;;
    --label) labels+=("$2"); shift ;;
    --network) network=$2; shift ;;
    -v) [[ $2 != *:/checkout:* ]] || checkout=${2%%:/checkout:*}; shift ;;
    -e | -w | --hostname) shift ;;
    esac
    shift
  done
  case $network in
  container:*) [ -d "$S/containers/${network#container:}" ] ;;
  *) [ -d "$S/networks/$network" ] ;;
  esac || { echo "Error: no network $network" >&2; exit 125; }
  mkdir "$S/containers/$name" || { echo "Error: the name $name is in use" >&2; exit 125; }
  mkdir "$S/containers/$name/root"
  for label in "${labels[@]}"; do echo "$label"; done >"$S/containers/$name/labels"
  ln -s "$checkout" "$S/containers/$name/root/checkout"
  [ -n "$detach" ] || [ -n "${FAKE_PODMAN_HELPER_STAYS:-}" ] || rm -r "$S/containers/$name"
  ;;
exec*)
  shift
  [ "$1" != -i ] || shift
  box=$1
  shift
  [ -d "$S/containers/$box" ] || { echo "Error: no container $box" >&2; exit 125; }
  case "$*" in
  "systemctl is-system-running") echo running ;;
  "systemctl --failed --no-legend") ;;
  "systemctl --version") echo "systemd 259" ;;
  "sh -c "*) echo "Ubuntu 26.04 LTS" ;;
  "bash -c "*) cd "$S/containers/$box/root" && bash -c "$3" ;;
  esac
  ;;
inspect*)
  case $3 in
  *HostConfig*) echo "8589934592 8589934592 4000000000 /../../..$S/cgroup" ;;
  *) echo 10.89.0.2 ;;
  esac
  ;;
*)
  echo "fake podman does not know: $*" >&2
  exit 125
  ;;
esac
