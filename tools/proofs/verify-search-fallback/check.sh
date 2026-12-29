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

parse_heap_mb() {
  local raw=$1 num unit
  if [[ $raw =~ ^([1-9][0-9]*)([gGmMkK]?)$ ]]; then
    num=${BASH_REMATCH[1]}
    unit=${BASH_REMATCH[2]}
    case "$unit" in
      g | G) echo $((num * 1024)) ;;
      m | M) echo "$num" ;;
      k | K) echo $((num / 1024)) ;;
      "") echo $((num / 1048576)) ;;
    esac
    return 0
  fi
  return 1
}

configure_mutant_budget() {
  local worker_budget heap_mb max_jobs_by_heap max_jobs requested
  if [ "$tlc_workers" = auto ]; then
    worker_budget=$cpus
  elif [[ $tlc_workers =~ ^[1-9][0-9]*$ ]]; then
    worker_budget=$tlc_workers
  else
    echo "check.sh: TLC_WORKERS must be 'auto' or a positive integer" >&2
    exit 3
  fi

  if heap_mb=$(parse_heap_mb "$tlc_heap") && [ "$heap_mb" -ge 256 ]; then
    max_jobs_by_heap=$((heap_mb / 256))
  else
    heap_mb=0
    max_jobs_by_heap=1
  fi
  max_jobs=$worker_budget
  [ "$max_jobs" -le "$max_jobs_by_heap" ] || max_jobs=$max_jobs_by_heap
  [ "$max_jobs" -ge 1 ] || max_jobs=1

  requested=${LCB_TLC_JOBS:-$((max_jobs < 4 ? max_jobs : 4))}
  if ! [[ $requested =~ ^[1-9][0-9]*$ ]]; then
    echo "check.sh: LCB_TLC_JOBS must be a positive integer" >&2
    exit 3
  fi
  mutant_jobs=$requested
  [ "$mutant_jobs" -le "$max_jobs" ] || mutant_jobs=$max_jobs
  [ "$mutant_jobs" -ge 1 ] || mutant_jobs=1

  if [ "$mutant_jobs" -le 1 ]; then
    mutant_workers=$tlc_workers
    mutant_heap=$tlc_heap
  else
    mutant_workers=$((worker_budget / mutant_jobs))
    [ "$mutant_workers" -ge 1 ] || mutant_workers=1
    mutant_heap="$((heap_mb / mutant_jobs))m"
  fi
}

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
declare -A active_pids=()
declare -A worker_rc=()
kill_pgroup() {
  local pgid=$1 i=0
  kill -0 -- "-$pgid" 2>/dev/null || return 0
  kill -TERM -- "-$pgid" 2>/dev/null || true
  while kill -0 -- "-$pgid" 2>/dev/null && [ "$i" -lt 40 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  if kill -0 -- "-$pgid" 2>/dev/null; then
    kill -KILL -- "-$pgid" 2>/dev/null || true
    i=0
    while kill -0 -- "-$pgid" 2>/dev/null && [ "$i" -lt 40 ]; do
      sleep 0.05
      i=$((i + 1))
    done
  fi
}
# shellcheck disable=SC2329 # Invoked via EXIT trap.
cleanup() {
  local pid
  for pid in "${!active_pids[@]}"; do
    kill -TERM -- "-$pid" 2>/dev/null || true
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${!active_pids[@]}"; do
    kill_pgroup "$pid"
  done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

running=0
reap_one() {
  local done_pid="" rc=0
  if ((BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1))); then
    wait -n -p done_pid 2>/dev/null || rc=$?
    if [ -n "$done_pid" ]; then
      worker_rc["$done_pid"]=$rc
      kill_pgroup "$done_pid"
      unset "active_pids[$done_pid]"
    elif [ "$rc" -eq 127 ]; then
      running=0
      return 0
    fi
  else
    wait -n 2>/dev/null || true
    local p
    for p in "${!active_pids[@]}"; do
      if ! kill -0 "$p" 2>/dev/null; then
        rc=0
        wait "$p" 2>/dev/null || rc=$?
        worker_rc["$p"]=$rc
        kill_pgroup "$p"
        unset "active_pids[$p]"
      fi
    done
  fi
  running=$((running - 1))
}

wait_all() {
  local pid rc
  while [ "$running" -gt 0 ]; do
    reap_one
  done
  for pid in "${!active_pids[@]}"; do
    rc=0
    wait "$pid" 2>/dev/null || rc=$?
    worker_rc["$pid"]=$rc
    kill_pgroup "$pid"
    unset "active_pids[$pid]"
  done
}

install_tools
[ "${1:-}" != "--install" ] || exit 0
tlc_init_tools "$java" "$jar"

if [ "${1:-}" = "--mutants" ]; then
  configure_mutant_budget

  # Validate mutants.tsv and prepare all mutant scratch directories in one Node invocation.
  manifest="$work/mutants.manifest"
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const [here, work, manifest] = process.argv.slice(1);
    const modelFor = (cfg) => (cfg.startsWith("Publication") ? "Publication.tla" : "SearchSnapshots.tla");
    const lines = fs.readFileSync(path.join(here, "mutants.tsv"), "utf8").split(/\r?\n/);
    const out = [];
    let idx = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || line.startsWith("#")) continue;
      idx++;
      const fields = line.split("\t");
      const [name = "", expected = "", old = "", replacement = "", config = ""] = fields;
      if (fields.length !== 5 || !name.trim() || !expected.trim() || !old || !config.trim()) {
        out.push([idx, "MALFORMED", `line ${i + 1}`, "", "", "", ""].join("\t"));
        continue;
      }
      const configPath = path.join(here, config);
      if (
        config.includes("/") ||
        config.includes("\\") ||
        config === "." ||
        config === ".." ||
        !fs.existsSync(configPath) ||
        !fs.statSync(configPath).isFile()
      ) {
        out.push([idx, "NO_CONFIG", name, expected, config, "", ""].join("\t"));
        continue;
      }
      const model = modelFor(config);
      const text = fs.readFileSync(path.join(here, model), "utf8");
      if (text.split(old).length !== 2) {
        out.push([idx, "STALE", name, expected, config, model, old].join("\t"));
        continue;
      }
      const dir = path.join(work, `mutant-${idx}`);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, model), text.replace(old, () => replacement));
      fs.copyFileSync(configPath, path.join(dir, config));
      out.push([idx, "OK", name, expected, config, model, dir].join("\t"));
    }
    fs.writeFileSync(manifest, out.join("\n") + (out.length ? "\n" : ""));
  ' "$here" "$work" "$manifest"

  if [ ! -s "$manifest" ]; then
    echo "check.sh: no mutants found in $here/mutants.tsv" >&2
    exit 1
  fi

  mapfile -t configs < <(awk -F'\t' '$2 == "OK" { print $5 }' "$manifest" | sort -u)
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

  declare -A idx_pids=()
  active_pids=()
  worker_rc=()
  running=0
  while IFS=$'\t' read -r idx kind name expected config model dir_or_old; do
    [ "$kind" = "OK" ] || continue
    res="$work/mutant-$idx.res"
    while [ "$running" -ge "$mutant_jobs" ]; do
      reap_one
    done
    set -m
    (
      tlc_workers=$mutant_workers
      tlc_heap=$mutant_heap
      started=$SECONDS
      key=$(tlc_key "$dir_or_old" "$config" "$model")
      if tlc_reuse "$key" "$dir_or_old/tlc.out" && caught "$expected" "$dir_or_old/tlc.out"; then
        printf '0\t  caught  %s: %s broke under %s (unchanged since it %s)\n' \
          "$name" "$expected" "$config" "$(tlc_ran "$dir_or_old/tlc.out")" >"$res.tmp"
      else
        tlc_run "$key" "$dir_or_old" "$config" "$model" "$dir_or_old/tlc.out"
        if caught "$expected" "$dir_or_old/tlc.out"; then
          tlc_keep "$key" "$dir_or_old/tlc.out"
          printf '0\t  caught  %s: %s broke under %s (%ds)\n' \
            "$name" "$expected" "$config" $((SECONDS - started)) >"$res.tmp"
        else
          printf '1\t  MISSED  %s: expected %s to break under %s, got: %s\n' \
            "$name" "$expected" "$config" "$(first_result "$dir_or_old/tlc.out")" >"$res.tmp"
        fi
      fi
      mv -f "$res.tmp" "$res"
    ) </dev/null &
    pid=$!
    set +m
    idx_pids["$idx"]=$pid
    active_pids["$pid"]=1
    running=$((running + 1))
  done <"$manifest"
  wait_all

  missed=0
  while IFS=$'\t' read -r idx kind name expected config model dir_or_old; do
    case "$kind" in
      MALFORMED)
        echo "  STALE   $name: malformed row in mutants.tsv"
        missed=1
        ;;
      NO_CONFIG)
        echo "  STALE   $name: names no config in this folder"
        missed=1
        ;;
      STALE)
        echo "  STALE   $name: $model doesn't hold \"$dir_or_old\" exactly once"
        missed=1
        ;;
      OK)
        res="$work/mutant-$idx.res"
        pid=${idx_pids["$idx"]}
        wrc=${worker_rc["$pid"]:-0}
        code=1 msg="  MISSED  $name: worker exited with status $wrc"
        if [ "$wrc" -eq 0 ] && [ -f "$res" ]; then
          IFS=$'\t' read -r code msg <"$res"
        elif [ "$wrc" -eq 0 ]; then
          msg="  MISSED  $name: worker produced no result"
        fi
        printf '%s\n' "$msg"
        [ "$code" = 0 ] || missed=1
        ;;
    esac
  done <"$manifest"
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
