# Sourced by both check.sh scripts, which set java and jar. Keeps the log of each TLC run that
# did what it should, and gives it back when nothing TLC reads has changed since.
#
# TLC reads the model, its config and its own jar, and nothing of the code the model stands for.
# The key covers those three and the Java version, and the scratch folder holds only that model and
# config, so a model that starts to extend another one fails to parse until the key covers it too.
# Only a pass is kept: a failure always runs again. CI never reuses one, so the daily Proofs run
# checks every model afresh. LCB_TLC_FRESH=1 does the same here.

tlc_passes=${LCB_VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback}/tlc-passes

# tlc_key <folder> <config> <model file>: call before the run, on the files it will read.
tlc_key() {
  : "${tlc_tools:=$("$java" -version 2>&1; sha256sum <"$jar")}"
  { echo "$tlc_tools"; echo "$2 $3"; (cd "$1" && sha256sum "$2" "$3"); } | sha256sum | cut -d' ' -f1
}

# tlc_reuse <key> <log>: fails when there is no pass to reuse.
tlc_reuse() {
  [ -z "${CI:-}" ] && [ -z "${LCB_TLC_FRESH:-}" ] || return 1
  cp "$tlc_passes/$1.log" "$2" 2>/dev/null || return 1
  # Passes unused for 30 days are deleted.
  touch "$tlc_passes/$1.log" 2>/dev/null || true
}

# tlc_keep <key> <log>: call once the log shows the pass. Not being able to keep one is harmless.
tlc_keep() {
  [ -z "${CI:-}" ] || return 0
  { mkdir -p "$tlc_passes" && cp "$2" "$tlc_passes/$1.$$" && mv "$tlc_passes/$1.$$" "$tlc_passes/$1.log" &&
    find "$tlc_passes" -type f -mtime +30 -delete; } 2>/dev/null || true
}

# tlc_ran <log>: when TLC made this log and how long it took, in its own words.
tlc_ran() { sed -n 's/^Finished in \(.*\) at (\(.*\))$/ran \2, took \1/p' "$1" | tail -1; }
