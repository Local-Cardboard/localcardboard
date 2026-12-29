#!/usr/bin/env bash
# Model-checks how a search reaches the search daemon's snapshots.
#
#   check.sh            check both models under CONFIGS and compare their facts with the code
#   check.sh --facts    compare code facts only, without Java, TLC or downloads
#   check.sh --mutants  check that each config mutants.tsv names passes, then that each break
#                       in mutants.tsv makes TLC fail under its config
#   check.sh --install  download Java and TLC, and check nothing
#
# A model that passed before and hasn't changed since isn't run again (tlc-passes.sh). Set
# LCB_TLC_FRESH=1 to run it anyway. The code facts are always compared.
#
# Exit 0: every property holds and every code fact matches the code (or every mutant failed).
# Exit 1: TLC found a broken property or a deadlock (or a config failed unmutated, or a mutant passed).
# Exit 2: every property holds, but a code fact no longer matches the code.
# Exit 3: the check could not run.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
cache="${LCB_VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback}"
# shellcheck source=tlc-passes.sh
. "$here/tlc-passes.sh"
CONFIGS=(SearchSnapshots.cfg Paths.cfg Mint.cfg Publication.cfg)

# v1.8.0 of tla2tools.jar is a rolling build, so this stays on v1.7.4.
TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
JRE_VERSION=21.0.5_11
JRE_TAG=jdk-21.0.5%2B11
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) JRE_ARCH=x64 JRE_SHA256=553dda64b3b1c3c16f8afe402377ffebe64fb4a1721a46ed426a91fd18185e62 ;;
  Linux-aarch64) JRE_ARCH=aarch64 JRE_SHA256=e4d02c33aeaf8e1148c1c505e129a709c5bc1889e855d4fb4f001b1780db42b4 ;;
  *) JRE_ARCH="" ;;
esac

fetch() {
  local url=$1 sha=$2 dest=$3
  curl -fsSL --retry 3 -o "$dest.part" "$url"
  if ! echo "$sha  $dest.part" | sha256sum -c --quiet - >/dev/null 2>&1; then
    rm -f "$dest.part"
    echo "check.sh: $url doesn't match its pinned checksum" >&2
    exit 3
  fi
  mv "$dest.part" "$dest"
}

install_tools() {
  mkdir -p "$cache"
  if [ -n "${JAVA:-}" ]; then
    java="$JAVA"
  elif [ -n "$JRE_ARCH" ]; then
    local jre="$cache/jre-$JRE_VERSION-$JRE_ARCH"
    if [ ! -x "$jre/bin/java" ]; then
      echo "Installing Temurin JRE $JRE_VERSION into $jre"
      local name="OpenJDK21U-jre_${JRE_ARCH}_linux_hotspot_${JRE_VERSION}.tar.gz"
      fetch "https://github.com/adoptium/temurin21-binaries/releases/download/$JRE_TAG/$name" \
        "$JRE_SHA256" "$cache/$name"
      rm -rf "$jre.part" && mkdir "$jre.part"
      tar -xzf "$cache/$name" -C "$jre.part" --strip-components=1
      mv "$jre.part" "$jre" && rm -f "$cache/$name"
    fi
    java="$jre/bin/java"
  else
    echo "check.sh: no pinned Java for $(uname -s) $(uname -m). Set JAVA to a Java 11+ binary." >&2
    exit 3
  fi
  jar="$cache/tla2tools-$TLA_VERSION.jar"
  if [ ! -f "$jar" ]; then
    echo "Installing tla2tools.jar $TLA_VERSION into $jar"
    fetch "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar" \
      "$TLA_SHA256" "$jar"
  fi
}

model_for() {
  case "$1" in
    Publication*.cfg) echo Publication.tla ;;
    *) echo SearchSnapshots.tla ;;
  esac
}

# TLC takes a worker per CPU and Java a quarter of the memory unless told otherwise, so two runs at
# once could fill the dev machine. More than 8 workers saved almost no time.
cpus=$(getconf _NPROCESSORS_ONLN)
tlc_workers=${TLC_WORKERS:-$((cpus < 8 ? cpus : 8))}
tlc_heap=${TLC_HEAP:-4g}

scratch_root() {
  if [ -n "${TMPDIR:-}" ]; then
    echo "$TMPDIR"
  elif [ -d /var/tmp ] && [ -w /var/tmp ] &&
    [ "$(stat -f -c %T /tmp 2>/dev/null || true)" = tmpfs ] &&
    [ "$(stat -f -c %T /var/tmp 2>/dev/null || true)" != tmpfs ]; then
    echo /var/tmp
  else
    echo /tmp
  fi
}

# scratch_copy <config>: only what tlc_key covers.
scratch_copy() {
  local dir
  dir=$(mktemp -d "$work/model.XXXXXX")
  cp "$here/$(model_for "$1")" "$here/$1" "$dir/"
  echo "$dir"
}

passed() { grep -q "Model checking completed. No error has been found." "$1"; }
caught() { grep -q "^Error: Invariant $1 is violated" "$2"; }
first_result() { grep -E '^Error: |No error has been found' "$1" | head -1 || true; }

facts="$here/code-facts.tsv"
drift=0
check_facts() {
  local part file snippet
  if ! awk -F '\t' '
    /^#/ || /^[[:space:]]*$/ { next }
    NF != 3 || $1 !~ /[^[:space:]]/ || $2 !~ /[^[:space:]]/ || $3 !~ /[^[:space:]]/ { bad=1 }
    index($2, "/") == 1 || index("/" $2 "/", "/../") { bad=1 }
    { rows++ }
    END { exit bad || !rows }
  ' "$facts"; then
    echo "Missing or malformed code facts in $facts" >&2
    exit 3
  fi
  squash() { tr -s '[:space:]' ' '; }
  while IFS=$'\t' read -r part file snippet || [[ -n $part ]]; do
    [[ -n $part && $part != \#* ]] || continue
    if [ ! -f "$repo/$file" ] || ! squash <"$repo/$file" | grep -F -- "$(printf '%s' "$snippet" | squash)" >/dev/null; then
      [ "$drift" = 1 ] || echo "Code facts that no longer match the code:"
      echo "  $part: $file no longer has: $snippet"
      drift=1
    fi
  done <"$facts"
  [ "$drift" = 1 ] || echo "Code facts: all match the code."
}
if [[ ${1:-} == --facts ]]; then
  check_facts
  if (( drift )); then exit 2; fi
  exit 0
fi

work=$(mktemp -d "$(scratch_root)/verify-search-fallback.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
install_tools
[ "${1:-}" != "--install" ] || exit 0
tlc_init_tools "$java" "$jar"

if [ "${1:-}" = "--mutants" ]; then
  mapfile -t configs < <(awk -F'\t' '!/^#/ && NF >= 5 { print $5 }' "$here/mutants.tsv" | sort -u)
  for config in "${configs[@]}"; do
    dir=$(scratch_copy "$config")
    started=$SECONDS
    key=$(tlc_key "$dir" "$config" "$(model_for "$config")")
    if tlc_reuse "$key" "$dir/tlc.out" && passed "$dir/tlc.out"; then
      echo "  passes  $config with no mutant (unchanged since it $(tlc_ran "$dir/tlc.out"))"
      continue
    fi
    tlc_run "$key" "$dir" "$config" "$(model_for "$config")" "$dir/tlc.out"
    if ! passed "$dir/tlc.out"; then
      echo "  BROKEN  $config fails with no mutant, so its mutants prove nothing: $(first_result "$dir/tlc.out")"
      exit 1
    fi
    tlc_keep "$key" "$dir/tlc.out"
    echo "  passes  $config with no mutant ($((SECONDS - started))s)"
  done
  missed=0
  while IFS=$'\t' read -r name expected old new config; do
    [ -z "$name" ] || [ "${name:0:1}" = "#" ] && continue
    if [ ! -f "$here/${config:-none}" ]; then
      echo "  STALE   $name: names no config in this folder"
      missed=1
      continue
    fi
    dir=$(scratch_copy "$config")
    model=$(model_for "$config")
    if ! node -e '
      const fs = require("node:fs");
      const [file, old, replacement] = process.argv.slice(1);
      const text = fs.readFileSync(file, "utf8");
      if (text.split(old).length !== 2) process.exit(1);
      fs.writeFileSync(file, text.replace(old, () => replacement));
    ' "$dir/$model" "$old" "$new"; then
      echo "  STALE   $name: $model doesn't hold \"$old\" exactly once"
      missed=1
      continue
    fi
    started=$SECONDS
    key=$(tlc_key "$dir" "$config" "$model")
    if tlc_reuse "$key" "$dir/tlc.out" && caught "$expected" "$dir/tlc.out"; then
      echo "  caught  $name: $expected broke under $config (unchanged since it $(tlc_ran "$dir/tlc.out"))"
      continue
    fi
    tlc_run "$key" "$dir" "$config" "$model" "$dir/tlc.out"
    if caught "$expected" "$dir/tlc.out"; then
      tlc_keep "$key" "$dir/tlc.out"
      echo "  caught  $name: $expected broke under $config ($((SECONDS - started))s)"
    else
      echo "  MISSED  $name: expected $expected to break under $config, got: $(first_result "$dir/tlc.out")"
      missed=1
    fi
  done <"$here/mutants.tsv"
  exit "$missed"
fi

check_facts

mapfile -t covered < <(grep -v '^#' "$facts" | cut -f2 | sort -u)
# Use the reviewed revision when it survived a merge, otherwise the commit that recorded it.
sync=$(git -C "$here" log -1 --format=%H -G '^reviewed[[:space:]]' -- review.tsv)
if [[ -f $here/review.tsv ]]; then
  reviewed=$(awk -F '\t' '$1 == "reviewed" { print $2 }' "$here/review.tsv")
  if [[ $reviewed =~ ^[0-9a-f]{40}$ ]] && git -C "$repo" merge-base --is-ancestor "$reviewed" HEAD 2>/dev/null; then
    sync=$reviewed
  fi
fi
if [ "$(git -C "$repo" rev-parse --is-shallow-repository)" = true ] &&
  { [ -z "$sync" ] || ! git -C "$repo" rev-parse -q --verify "$sync^" >/dev/null; }; then
  echo "Sync commit: unknown, because this clone is shallow. Run git fetch --unshallow to see changes since it."
elif [ -z "$sync" ]; then
  echo "Sync commit: none, because there is no recorded review."
else
  since=$(git -C "$repo" log --oneline "$sync..HEAD" -- "${covered[@]}")
  if [ -z "$since" ]; then
    echo "Sync commit: ${sync:0:12}. No commit since changed a covered file."
  else
    echo "Sync commit: ${sync:0:12}. Commits since that changed covered files:"
    awk '{ print "  " $0 }' <<<"$since"
  fi
fi
uncommitted=$(git -C "$repo" status --porcelain -- "${covered[@]}")
if [ -n "$uncommitted" ]; then
  echo "Uncommitted changes to covered files:"
  awk '{ print "  " $0 }' <<<"$uncommitted"
fi

for config in "${CONFIGS[@]}"; do
  log="$cache/last-tlc-${config%.cfg}.out"
  echo "Running TLC $TLA_VERSION on $(model_for "$config") with $config (full output: $log)"
  dir=$(scratch_copy "$config")
  out="$dir/tlc.out"
  key=$(tlc_key "$dir" "$config" "$(model_for "$config")")
  if tlc_reuse "$key" "$out" && passed "$out"; then
    took="without a run, as the model, config and TLC are unchanged since it $(tlc_ran "$out")"
  else
    started=$SECONDS
    tlc_run "$key" "$dir" "$config" "$(model_for "$config")" "$out"
    seconds=$((SECONDS - started))
    took="in ${seconds}s"
    if passed "$out"; then tlc_keep "$key" "$out"; fi
  fi
  tlc_publish "$out" "$log"

  if passed "$out"; then
    counts=$(grep -E "distinct states found" "$out" | tail -1 || true)
    depth=$(grep -E "depth of the complete state graph" "$out" | sed 's/.* is \([0-9]*\).*/\1/' || true)
    echo "PASS $took: every invariant holds. $counts Depth $depth."
    continue
  fi

  broken=$(grep -E "^Error: (Invariant .* is violated|Deadlock reached)" "$out" | head -1 || true)
  if [ -n "$broken" ]; then
    echo "FAIL in ${seconds}s: ${broken#Error: }"
    echo "Shortest path to it, one step per line:"
    grep -E "^State [0-9]+: " "$out" |
      sed -E 's/^State ([0-9]+): <([A-Za-z0-9_]+).*/  \1. \2/; s/^State ([0-9]+): .*/  \1. (start)/'
    echo "Each step's values are in $log."
    exit 1
  fi

  echo "check.sh: TLC stopped without a result. The end of $log:" >&2
  tail -20 "$out" >&2
  exit 3
done

if [ "$drift" = 1 ]; then
  echo "But the code facts above no longer match the code, so these passes may describe old code."
  exit 2
fi
exit 0
