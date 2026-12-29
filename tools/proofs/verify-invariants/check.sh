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
# replace its limits of 8 workers and 4 GB (4g), for a model that needs more. LCB_PROOF_JOBS,
# LCB_TLC_JOBS, and LCB_KANI_JOBS control Z3, TLA+ mutant, and Kani parallelism. A TLA+ check that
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
    [[ $row == "$config"$'\t'* ]] || continue
    IFS=$'\t' read -r _ _ mutant _ _ <<<"$row"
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
  grep -rlZ --include='*.rs' '#\[kani::proof\]' . | sort -z | xargs -0r awk '
    FNR == 1 {
      harness = 0
      module = substr(FILENAME, 3)
      sub(/\.rs$/, "", module)
      sub(/\/mod$/, "", module)
      gsub("/", "::", module)
    }
    /^[[:space:]]*#\[kani::proof\]/ { harness = 1; next }
    harness && match($0, /fn [a-z0-9_]+/) {
      print "kani/" module "::" substr($0, RSTART + 3, RLENGTH - 3)
      harness = 0
    }
  '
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
failed=()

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

throttle() {
  local max=$1
  while [ "$running" -ge "$max" ]; do
    reap_one
  done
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

log_for() { echo "$logs/${1//[^A-Za-z0-9._-]/_}.log"; }
pass() { echo "PASS  $1 (${2}s)"; }
fail() {
  failed+=("$1")
  echo "FAIL  $1: $2"
  # A CI runner's files are gone once its job ends.
  if [ -n "${CI:-}" ] && [[ $2 == *"see ${log:-}" ]]; then tail -n 300 "${3:-$log}"; fi
}

cpus=$(getconf _NPROCESSORS_ONLN)

if [ ${#z3[@]} -gt 0 ]; then
  proof_jobs=${LCB_PROOF_JOBS:-$((cpus < 8 ? cpus : 8))}
  [[ $proof_jobs =~ ^[1-9][0-9]*$ ]] || missing "LCB_PROOF_JOBS must be a positive integer"
  if [ "$proof_jobs" -le 1 ] || [ ${#z3[@]} -le 1 ]; then
    for name in "${z3[@]}"; do
      log=$(log_for "$name")
      started=$SECONDS
      if (cd "$repo" && "$python" "tools/proofs/verify-invariants/smt/${name#z3/}") >"$log" 2>&1; then
        pass "$name" $((SECONDS - started))
      else
        fail "$name" "see $log"
      fi
    done
  else
    z3_jobs=$proof_jobs
    [ "$z3_jobs" -le ${#z3[@]} ] || z3_jobs=${#z3[@]}
    idx_pids=()
    active_pids=()
    worker_rc=()
    running=0
    for idx in "${!z3[@]}"; do
      name=${z3[$idx]}
      log=$(log_for "$name")
      res=$work/z3-$idx.res
      throttle "$z3_jobs"
      set -m
      (
        started=$SECONDS
        if (cd "$repo" && "$python" "tools/proofs/verify-invariants/smt/${name#z3/}") >"$log" 2>&1; then
          printf 'pass\t%d\n' $((SECONDS - started)) >"$res.tmp"
        else
          printf 'fail\t%d\n' $((SECONDS - started)) >"$res.tmp"
        fi
        mv -f "$res.tmp" "$res"
      ) </dev/null &
      pid=$!
      set +m
      idx_pids[idx]=$pid
      active_pids["$pid"]=1
      running=$((running + 1))
    done
    wait_all
    for idx in "${!z3[@]}"; do
      name=${z3[$idx]}
      log=$(log_for "$name")
      res=$work/z3-$idx.res
      pid=${idx_pids[$idx]}
      wrc=${worker_rc["$pid"]:-0}
      status=fail elapsed=0
      if [ "$wrc" -eq 0 ] && [ -f "$res" ]; then IFS=$'\t' read -r status elapsed <"$res"; fi
      if [ "$status" = pass ]; then
        pass "$name" "$elapsed"
      else
        fail "$name" "see $log"
      fi
    done
  fi
fi

# TLC takes a worker per CPU and Java a quarter of the memory unless told otherwise, so two runs at
# once could fill the dev machine. More than 8 workers saved almost no time. CI's runners have 4
# CPUs and 16 GB, so they get what they always did.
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
    missing "TLC_WORKERS must be 'auto' or a positive integer"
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
  [[ $requested =~ ^[1-9][0-9]*$ ]] || missing "LCB_TLC_JOBS must be a positive integer"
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

# shellcheck source=../verify-search-fallback/tlc-passes.sh
. "$here/../verify-search-fallback/tlc-passes.sh"
if [ ${#configs[@]} -gt 0 ]; then
  tlc_init_tools "$java" "$jar"
fi
if [ ${#mutants[@]} -gt 0 ]; then
  configure_mutant_budget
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
  tlc_run "$key" "$dir" "$config" "$model.tla" "$out"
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

declare -A baseline_ok=()
for config in "${configs[@]}"; do
  log=$(log_for "tla/$config")
  out=$(mktemp "$work/tlc.XXXXXX")
  started=$SECONDS
  tlc "$config" "$out"
  if holds "$out"; then
    baseline_ok["$config"]=1
    tlc_pass "tla/$config" "$out"
    tlc_publish "$out" "$log"
  else
    baseline_ok["$config"]=0
    tlc_publish "$out" "$log"
    fail "tla/$config" "see $log" "$out"
  fi
  rm -f "$out"
done

if [ ${#mutants[@]} -gt 0 ]; then
  if [ "$mutant_jobs" -le 1 ] || [ ${#mutants[@]} -le 1 ]; then
    # Use the same worker/heap profile for single-mutant and parallel mutant runs so cache keys match.
    saved_workers=$tlc_workers
    saved_heap=$tlc_heap
    tlc_workers=$mutant_workers
    tlc_heap=$mutant_heap
    for row in "${mutants[@]}"; do
      IFS=$'\t' read -r config property mutant old new <<<"$row"
      name=mutant/$config/$mutant
      if [ "${baseline_ok["$config"]:-0}" != 1 ]; then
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
    tlc_workers=$saved_workers
    tlc_heap=$saved_heap
  else
    run_jobs=$mutant_jobs
    [ "$run_jobs" -le ${#mutants[@]} ] || run_jobs=${#mutants[@]}
    idx_pids=()
    active_pids=()
    worker_rc=()
    running=0
    for idx in "${!mutants[@]}"; do
      IFS=$'\t' read -r config property mutant old new <<<"${mutants[$idx]}"
      name=mutant/$config/$mutant
      [ "${baseline_ok["$config"]:-0}" = 1 ] || continue
      log=$(log_for "$name")
      res=$work/mutant-$idx.res
      out=$work/mutant-$idx.out
      throttle "$run_jobs"
      set -m
      (
        tlc_workers=$mutant_workers
        tlc_heap=$mutant_heap
        started=$SECONDS
        if ! tlc "$config" "$out" "$property" "$old" "$new"; then
          tlc_publish "$out" "$log"
          printf 'fail\t%s\n' "stale: $(tail -1 "$out")" >"$res.tmp"
        elif broke "$out" "$property" "$here/tla/$config"; then
          msg=$(tlc_pass "$name" "$out")
          tlc_publish "$out" "$log"
          printf 'pass\t%s\n' "$msg" >"$res.tmp"
        else
          tlc_publish "$out" "$log"
          printf 'fail\t%s\n' "TLC didn't report $property broken, see $log" >"$res.tmp"
        fi
        mv -f "$res.tmp" "$res"
      ) </dev/null &
      pid=$!
      set +m
      idx_pids[idx]=$pid
      active_pids["$pid"]=1
      running=$((running + 1))
    done
    wait_all
    for idx in "${!mutants[@]}"; do
      IFS=$'\t' read -r config property mutant old new <<<"${mutants[$idx]}"
      name=mutant/$config/$mutant
      if [ "${baseline_ok["$config"]:-0}" != 1 ]; then
        fail "$name" "not run, as $config fails unmodified"
        continue
      fi
      log=$(log_for "$name")
      res=$work/mutant-$idx.res
      out=$work/mutant-$idx.out
      pid=${idx_pids[$idx]}
      wrc=${worker_rc["$pid"]:-0}
      status=fail detail="worker exited with status $wrc"
      if [ "$wrc" -eq 0 ] && [ -f "$res" ]; then
        IFS=$'\t' read -r status detail <"$res"
      elif [ "$wrc" -eq 0 ]; then
        detail="see $log"
      fi
      if [ "$status" = pass ]; then
        echo "$detail"
      else
        fail "$name" "$detail" "$([ -f "$out" ] && echo "$out" || echo "$log")"
      fi
    done
  fi
fi
for name in "${orphans[@]}"; do fail "$name" "no such config"; done

if [ ${#kani[@]} -eq 1 ]; then
  name=${kani[0]}
  log=$(log_for "$name")
  out=$(mktemp "$work/kani.XXXXXX")
  started=$SECONDS
  if (cd "$crate" && cargo kani --lib -Z stubbing --exact --harness "${name#kani/}") >"$out" 2>&1 &&
    grep -q "VERIFICATION:- SUCCESSFUL" "$out"; then
    tlc_publish "$out" "$log"
    pass "$name" $((SECONDS - started))
  else
    tlc_publish "$out" "$log"
    fail "$name" "see $log" "$out"
  fi
  rm -f "$out"
elif [ ${#kani[@]} -gt 1 ]; then
  kani_jobs=${LCB_KANI_JOBS:-$((cpus < 4 ? cpus : 4))}
  [[ $kani_jobs =~ ^[1-9][0-9]*$ ]] || missing "LCB_KANI_JOBS must be a positive integer"
  kani_cmd=(cargo kani --lib -Z stubbing --exact)
  if [ "$kani_jobs" -gt 1 ]; then
    kani_help=$(cargo kani --help 2>&1 || true)
    if grep -q -- '--jobs' <<<"$kani_help"; then
      jobs_help=$(grep -A3 -- '--jobs' <<<"$kani_help" || true)
      if [[ $jobs_help == *unstable-options* ]]; then
        kani_cmd+=(-Z unstable-options)
      fi
      kani_cmd+=(--jobs "$kani_jobs" --output-format terse)
    fi
  fi
  for name in "${kani[@]}"; do
    kani_cmd+=(--harness "${name#kani/}")
  done
  log=$(log_for "kani_batch_${shard}_of_${shards}")
  out=$(mktemp "$work/kani.XXXXXX")
  started=$SECONDS
  if (cd "$crate" && "${kani_cmd[@]}") >"$out" 2>&1 &&
    grep -Eq "Complete - ${#kani[@]} successfully verified harnesses, 0 failures, ${#kani[@]} total\." "$out"; then
    tlc_publish "$out" "$log"
    elapsed=$((SECONDS - started))
    for name in "${kani[@]}"; do
      pass "$name" "$elapsed"
    done
  else
    tlc_publish "$out" "$log"
    fail "kani (${#kani[@]} harnesses)" "see $log" "$out"
  fi
  rm -f "$out"
fi

if [ ${#failed[@]} -gt 0 ]; then
  echo "${#failed[@]} of the checks failed:"
  printf '  %s\n' "${failed[@]}"
  exit 1
fi
echo "All checks passed."
