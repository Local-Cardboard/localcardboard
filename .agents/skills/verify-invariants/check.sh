#!/usr/bin/env bash
# Runs the Z3 scripts, the TLA+ models with their mutants, and the Kani harnesses.
#
#   check.sh [--dry-run] [--shard=<number>/<count>] [filter]
#
# A check is named z3/<script>, tla/<config>, mutant/<config>/<mutant> or
# kani/<module>::<harness>. The filter is a plain substring of the name. --dry-run lists
# the matching names and runs nothing. --shard=1/2 takes every other check and --shard=2/2
# the rest. A config's mutants stay with it, as they need its own run too.
#
# Z3PY is a Python with z3-solver. JAVA and TLA_JAR default to the copies that
# verify-search-fallback/check.sh downloads. Logs go to LCB_VERIFY_LOGS. TLC_WORKERS and TLC_HEAP
# replace its limits of 8 workers and 4 GB (4g), for a model that needs more. A TLA+ check that
# passed before and hasn't changed since isn't run again (verify-search-fallback/tlc-passes.sh).
# LCB_TLC_FRESH=1 runs it anyway.
#
# Exit 0: every check did what it should. Exit 1: one didn't. Exit 2: nothing ran.
set -euo pipefail

usage="usage: check.sh [--dry-run] [--shard=<number>/<count>] [filter]"
dry=0
filter=""
shard=1 shards=1
for arg in "$@"; do
  case $arg in
    --dry-run) dry=1 ;;
    --shard=[1-9]*/[1-9]*)
      shard=${arg#--shard=}
      shards=${shard#*/}
      shard=${shard%/*}
      ;;
    -*) echo "$usage" >&2; exit 2 ;;
    *)
      [ -z "$filter" ] || { echo "$usage" >&2; exit 2; }
      filter=$arg
      ;;
  esac
done

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../../.." && pwd)
crate=$repo/apps/api/searchd

selected() { [[ $1 == *"$filter"* ]]; }
# Asked once for each check, in the same order every time, so each is in exactly one shard.
turns=0
in_shard() { ((turns++ % shards == shard - 1)); }

z3=()
for script in "$here"/smt/*.py; do
  name=z3/${script##*/}
  if in_shard && selected "$name"; then z3+=("$name"); fi
done

# A config belongs to the model whose name it starts with: ImportRunThree.cfg to ImportRun.tla.
model_for() {
  local model best=""
  for model in "$here"/tla/*.tla; do
    model=${model##*/}
    model=${model%.tla}
    if [[ $1 == "$model"* && ${#model} -gt ${#best} ]]; then best=$model; fi
  done
  echo "$best"
}

# Mutant rows: config, the property TLC must report broken, name, old text, new text.
rows=$(cat "$here"/tla/*.mutants.tsv | grep -v -e '^#' -e '^[[:space:]]*$')
configs=()   # configs to run unmodified, because they or one of their mutants are selected
tla_names=() # what was selected
mutants=()   # selected rows
for path in "$here"/tla/*.cfg; do
  in_shard || continue
  config=${path##*/}
  needed=0
  if selected "tla/$config"; then
    needed=1
    tla_names+=("tla/$config")
  fi
  while IFS= read -r row; do
    IFS=$'\t' read -r of _ mutant _ _ <<<"$row"
    [ "$of" = "$config" ] || continue
    if selected "mutant/$config/$mutant"; then
      needed=1
      mutants+=("$row")
      tla_names+=("mutant/$config/$mutant")
    fi
  done <<<"$rows"
  if [ "$needed" = 1 ]; then configs+=("$config"); fi
done
# A row naming no config would never run.
orphans=()
while IFS=$'\t' read -r of _ mutant _ _; do
  if [ ! -f "$here/tla/$of" ] && selected "mutant/$of/$mutant"; then
    orphans+=("mutant/$of/$mutant")
  fi
done <<<"$rows"

# The harness is the first fn after each #[kani::proof]. Its module follows from its file.
kani=()
while IFS= read -r name; do
  if in_shard && selected "$name"; then kani+=("$name"); fi
done < <(
  cd "$crate/src"
  grep -rl --include='*.rs' '#\[kani::proof\]' . | sort | while IFS= read -r file; do
    module=${file#./}
    module=${module%.rs}
    module=${module%/mod}
    module=${module//\//::}
    awk -v module="$module" '
      /^[[:space:]]*#\[kani::proof\]/ { harness = 1; next }
      harness && match($0, /fn [a-z0-9_]+/) {
        print "kani/" module "::" substr($0, RSTART + 3, RLENGTH - 3)
        harness = 0
      }
    ' "$file"
  done
)

total=$((${#z3[@]} + ${#tla_names[@]} + ${#orphans[@]} + ${#kani[@]}))
if [ "$total" = 0 ]; then
  echo "check.sh: no check matches \"$filter\"" >&2
  exit 2
fi
if [ "$dry" = 1 ]; then
  printf '%s\n' "${z3[@]}" "${tla_names[@]}" "${orphans[@]}" "${kani[@]}" | sed '/^$/d'
  echo "$total checks"
  exit 0
fi

missing() {
  echo "check.sh: $1" >&2
  exit 2
}
python=${Z3PY:-python3}
if [ ${#z3[@]} -gt 0 ]; then
  "$python" -c 'import z3' 2>/dev/null || missing "$python can't import z3. Set Z3PY."
  command -v node >/dev/null || missing "node is not on PATH"
  command -v bun >/dev/null || missing "bun is not on PATH"
fi
if [ ${#configs[@]} -gt 0 ]; then
  cache=${LCB_VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback}
  arch=x64
  [ "$(uname -m)" != aarch64 ] || arch=aarch64
  java=${JAVA:-$cache/jre-21.0.5_11-$arch/bin/java}
  jar=${TLA_JAR:-$cache/tla2tools-1.7.4.jar}
  [ -x "$java" ] && [ -f "$jar" ] ||
    missing "no Java or tla2tools.jar. Run verify-search-fallback/check.sh --install, or set JAVA and TLA_JAR."
  command -v python3 >/dev/null || missing "python3 is not on PATH"
fi
if [ ${#kani[@]} -gt 0 ]; then
  cargo kani --version >/dev/null 2>&1 || missing "cargo kani is not installed"
fi

# TLC spills its state queue to -metadir on disk; avoid RAM-backed /tmp tmpfs when /var/tmp is real disk.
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

logs=${LCB_VERIFY_LOGS:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-invariants}
mkdir -p "$logs"
work=$(mktemp -d "$(scratch_root)/verify-invariants.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
failed=()

log_for() { echo "$logs/${1//[^A-Za-z0-9._-]/_}.log"; }
pass() { echo "PASS  $1 (${2}s)"; }
fail() {
  failed+=("$1")
  echo "FAIL  $1: $2"
  # A CI runner's files are gone once its job ends.
  if [ -n "${CI:-}" ] && [[ $2 == *"see ${log:-}" ]]; then tail -n 300 "${3:-$log}"; fi
}

for name in "${z3[@]}"; do
  log=$(log_for "$name")
  args=()
  # schema.py also compares its comparator with the real one.
  [ "$name" != z3/schema.py ] || args=(--code)
  started=$SECONDS
  if (cd "$repo" && "$python" ".agents/skills/verify-invariants/smt/${name#z3/}" "${args[@]}") >"$log" 2>&1; then
    pass "$name" $((SECONDS - started))
  else
    fail "$name" "see $log"
  fi
done

# TLC takes a worker per CPU and Java a quarter of the memory unless told otherwise, so two runs at
# once could fill the dev machine. More than 8 workers saved almost no time. CI's runners have 4
# CPUs and 16 GB, so they get what they always did.
cpus=$(getconf _NPROCESSORS_ONLN)
tlc_workers=${TLC_WORKERS:-$((cpus < 8 ? cpus : 8))}
tlc_heap=${TLC_HEAP:-4g}

# shellcheck source=../verify-search-fallback/tlc-passes.sh
. "$here/../verify-search-fallback/tlc-passes.sh"
if [ ${#configs[@]} -gt 0 ]; then
  tlc_init_tools "$java" "$jar"
fi

# tlc <config> <out> [property old new]: checks a scratch copy (with old replaced by new in the
# model for a mutant), writing only to private <out>. Reuses a kept pass only when it proves
# what this check expects; otherwise runs TLC fresh. Leaves key and reused set for the caller.
tlc() {
  local config=$1 out=$2 model dir
  model=$(model_for "$config")
  dir=$(mktemp -d "$work/model.XXXXXX")
  cp "$here/tla/$model.tla" "$here/tla/$config" "$dir/"
  reused=0
  if [ $# = 5 ] && ! python3 -I -c '
import sys
path, old, new = sys.argv[1:]
text = open(path).read()
if text.count(old) != 1:
    sys.exit(f"{old!r} is in the model {text.count(old)} times, not once")
open(path, "w").write(text.replace(old, new))' "$dir/$model.tla" "$4" "$5" >"$out" 2>&1; then
    rm -rf "$dir"
    return 1
  fi
  key=$(tlc_key "$dir" "$config" "$model.tla")
  if tlc_reuse "$key" "$out"; then
    if [ $# = 2 ]; then
      if holds "$out"; then
        reused=1
        rm -rf "$dir"
        return 0
      fi
    elif broke "$out" "$3" "$here/tla/$config"; then
      reused=1
      rm -rf "$dir"
      return 0
    fi
  fi
  (cd "$dir" && "$java" "-Xmx$tlc_heap" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers "$tlc_workers" -cleanup \
    -metadir "$dir/states" -config "$config" "$model.tla") >"$out" 2>&1 || true
  rm -rf "$dir"
}
holds() { grep -q "Model checking completed. No error has been found." "$1"; }
# TLC names a broken invariant or action property, but not a broken liveness property.
broke() {
  grep -Eq "^Error: +(Invariant|Action property) $2 is violated" "$1" && return
  grep -qw "$2" <<<"$(sed -n '/^PROPERT/,$p' "$3")" && grep -q "Temporal properties were violated" "$1"
}

tlc_pass() {
  if [ "$reused" = 1 ]; then
    echo "PASS  $1 (unchanged since it $(tlc_ran "$2"))"
  else
    tlc_keep "$key" "$2"
    pass "$1" $((SECONDS - started))
  fi
}

for config in "${configs[@]}"; do
  log=$(log_for "tla/$config")
  out=$(mktemp "$work/tlc.XXXXXX")
  started=$SECONDS
  tlc "$config" "$out"
  if holds "$out"; then
    baseline=1
    tlc_pass "tla/$config" "$out"
    tlc_publish "$out" "$log"
  else
    baseline=0
    tlc_publish "$out" "$log"
    fail "tla/$config" "see $log" "$out"
  fi
  rm -f "$out"
  for row in "${mutants[@]}"; do
    IFS=$'\t' read -r of property mutant old new <<<"$row"
    [ "$of" = "$config" ] || continue
    name=mutant/$config/$mutant
    if [ "$baseline" = 0 ]; then
      fail "$name" "not run, as $config fails unmodified"
      continue
    fi
    log=$(log_for "$name")
    out=$(mktemp "$work/tlc.XXXXXX")
    started=$SECONDS
    if ! tlc "$config" "$out" "$property" "$old" "$new"; then
      tlc_publish "$out" "$log"
      fail "$name" "stale: $(tail -1 "$out")"
    elif broke "$out" "$property" "$here/tla/$config"; then
      tlc_pass "$name" "$out"
      tlc_publish "$out" "$log"
    else
      tlc_publish "$out" "$log"
      fail "$name" "TLC didn't report $property broken, see $log" "$out"
    fi
    rm -f "$out"
  done
done
for name in "${orphans[@]}"; do fail "$name" "no such config"; done

for name in "${kani[@]}"; do
  log=$(log_for "$name")
  started=$SECONDS
  if (cd "$crate" && cargo kani --lib -Z stubbing --exact --harness "${name#kani/}") >"$log" 2>&1 &&
    grep -q "VERIFICATION:- SUCCESSFUL" "$log"; then
    pass "$name" $((SECONDS - started))
  else
    fail "$name" "see $log"
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "${#failed[@]} of the checks failed:"
  printf '  %s\n' "${failed[@]}"
  exit 1
fi
echo "All checks passed."
