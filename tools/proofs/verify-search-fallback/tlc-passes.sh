# shellcheck shell=bash
# Sourced by both check.sh scripts, which set java, jar, tlc_heap and tlc_workers and then call
# tlc_init_tools. Keeps the log of each TLC run that did what it should, and gives it back when
# nothing TLC reads has changed since.
#
# TLC reads the model, its config and its own jar, and nothing of the code the model stands for.
# The key covers those three, the Java version and the command line, and the scratch folder holds
# only that model and config, so a model that starts to extend another one fails to parse until the
# key covers it too. Only a pass is kept: a failure always runs again, and a run deletes the pass it
# replaces. CI never reuses one. The daily Proofs run checks the models in verify-invariants/tla that
# way, but no workflow runs the ones in this folder. LCB_TLC_FRESH=1 runs any model afresh here.

tlc_passes=${LCB_VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback}/tlc-passes

# tlc_prune: delete cached passes unused for more than 30 days.
tlc_prune() {
  [ -z "${CI:-}" ] && [ -d "$tlc_passes" ] || return 0
  find "$tlc_passes" -maxdepth 1 -type f -mtime +30 -delete 2>/dev/null || true
}

# tlc_init_tools <java> <jar>: compute the tool digest once in the parent shell and prune stale passes.
tlc_init_tools() {
  local java_bin=$1 jar_file=$2
  tlc_tools=$({ "$java_bin" -version 2>&1 || true; sha256sum <"$jar_file"; })
  tlc_prune
}

# tlc_command <folder> <config> <model file>: sets tlc_cmd, for tlc_run and tlc_key alike.
# shellcheck disable=SC2154 # The caller sets java, jar, tlc_heap and tlc_workers.
tlc_command() {
  # TLC extracts standard modules by name. Keep parallel JVMs from sharing those files.
  tlc_cmd=("$java" "-Xmx$tlc_heap" -XX:+UseParallelGC "-Djava.io.tmpdir=$1" -cp "$jar"
    tlc2.TLC -workers "$tlc_workers" -cleanup -lncheck final -metadir "$1/states" -config "$2" "$3")
}

# tlc_key <folder> <config> <model file>: call before the run, on the files it will read.
tlc_key() {
  # The folder is new each time, so the command is hashed without it.
  tlc_command . "$2" "$3"
  { echo "$tlc_tools"; printf '%s\n' "${tlc_cmd[@]}"; (cd "$1" && sha256sum "$2" "$3"); } |
    sha256sum | cut -d' ' -f1
}

# tlc_run <key> <folder> <config> <model file> <log>: runs TLC. The pass kept for this key goes
# first, so one that LCB_TLC_FRESH=1 finds broken is never reused.
tlc_run() {
  [ -n "${CI:-}" ] || rm -f "$tlc_passes/$1.log"
  tlc_command "$2" "$3" "$4"
  (cd "$2" && "${tlc_cmd[@]}") >"$5" 2>&1 || true
}

# tlc_reuse <key> <log>: fails when there is no pass to reuse.
tlc_reuse() {
  [ -z "${CI:-}" ] && [ -z "${LCB_TLC_FRESH:-}" ] || return 1
  cp "$tlc_passes/$1.log" "$2" 2>/dev/null || return 1
  # Passes unused for 30 days are deleted.
  touch -c "$tlc_passes/$1.log" 2>/dev/null || true
}

# tlc_keep <key> <log>: call once the log shows the pass. Not being able to keep one is harmless.
tlc_keep() {
  [ -z "${CI:-}" ] || return 0
  local tmp=""
  {
    mkdir -p "$tlc_passes" &&
      tmp=$(mktemp "$tlc_passes/$1.tmp.XXXXXX") &&
      cp "$2" "$tmp" &&
      mv -f "$tmp" "$tlc_passes/$1.log"
  } 2>/dev/null || {
    [ -z "$tmp" ] || rm -f "$tmp" 2>/dev/null || true
  }
}

# tlc_publish <src> <dest>: atomically replace a shared log with a private run's output.
tlc_publish() {
  local tmp
  mkdir -p "$(dirname "$2")"
  tmp=$(mktemp "$2.tmp.XXXXXX")
  if cp "$1" "$tmp" && mv -f "$tmp" "$2"; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# tlc_ran <log>: when TLC made this log and how long it took, in its own words.
tlc_ran() { sed -n 's/^Finished in \(.*\) at (\(.*\))$/ran \2, took \1/p' "$1" | tail -1; }
