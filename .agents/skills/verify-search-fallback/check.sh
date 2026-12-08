#!/usr/bin/env bash
# Model-checks how a search reaches the search daemon's snapshots. SKILL.md reads the result.
#
#   check.sh            check the model, and that the code it describes hasn't moved
#   check.sh --mutants  check that each break in mutants.tsv still makes TLC fail
#   check.sh --chart D  write the model, its configs and a view module to new folder D for /statechart
#
# Exit 0: every property holds and every code fact matches the code (or every mutant failed).
# Exit 1: TLC found a broken property or a deadlock (or a mutant passed).
# Exit 2: every property holds, but a code fact no longer matches the code.
# Exit 3: the check could not run.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
cache="${LCB_VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback}"
log="$cache/last-tlc.out"

# Pinned tools. v1.8.0 of tla2tools.jar is a rolling build, so this stays on v1.7.4.
TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
JRE_VERSION=21.0.5_11
JRE_TAG=jdk-21.0.5%2B11
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) JRE_ARCH=x64 JRE_SHA256=553dda64b3b1c3c16f8afe402377ffebe64fb4a1721a46ed426a91fd18185e62 ;;
  Linux-aarch64) JRE_ARCH=aarch64 JRE_SHA256=e4d02c33aeaf8e1148c1c505e129a709c5bc1889e855d4fb4f001b1780db42b4 ;;
  *) JRE_ARCH="" ;;
esac

fetch() { # url sha256 destination
  curl -fsSL --retry 3 -o "$3.part" "$1"
  if ! echo "$2  $3.part" | sha256sum -c --quiet - >/dev/null 2>&1; then
    rm -f "$3.part"
    echo "check.sh: $1 doesn't match its pinned checksum" >&2
    exit 3
  fi
  mv "$3.part" "$3"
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

# Runs TLC on the model in folder $1, writing its output to $2.
tlc() {
  (cd "$1" && "$java" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto \
    -metadir "$1/states" -config SearchSnapshots.cfg SearchSnapshots.tla) >"$2" 2>&1 || true
}

scratch_copy() {
  local dir
  dir=$(mktemp -d "$work/model.XXXXXX")
  cp "$here/SearchSnapshots.tla" "$here/SearchSnapshots.cfg" "$dir/"
  echo "$dir"
}

work=$(mktemp -d "${TMPDIR:-/tmp}/verify-search-fallback.XXXXXX")
trap 'rm -rf "$work"' EXIT
install_tools

if [ "${1:-}" = "--chart" ]; then
  out="${2:?check.sh --chart needs a new folder outside the repo}"
  mkdir "$out"
  cp "$here/SearchSnapshots.tla" "$here/SearchSnapshots.cfg" "$here/Chart.cfg" "$out/"
  # A view module for /statechart. It lives here, not as a file in the repo, so Knip
  # doesn't report an unused .mjs.
  cat >"$out/view.mjs" <<'EOF'
const search = (v, s) => {
  const pc = v.pc[s];
  const tables = v.tables[s];
  if (pc === "idle") return "Not searching";
  if (pc === "needTables" || pc === "waitTables") return "Reading the tables";
  if (pc === "compiled" || pc === "waitReply") {
    return tables.cid === v.current.cid
      ? "Searching, tables match the daemon"
      : "Searching, tables older than the daemon";
  }
  if (pc === "answered") return "The daemon answered";
  if (pc === "postgres") return "Postgres answered";
  return "Timed out";
};

const snapshot = (v) => {
  if (!v.up) return "Daemon stopped";
  if (v.disk.cid !== v.current.cid) return "New file written, daemon on the old one";
  return v.current.cid === 1 ? "Daemon on the first snapshot" : "Daemon on a newer snapshot";
};

export const title = "A search while the snapshot is rewritten";

export const state = (v) => {
  const searches = Object.keys(v.pc).sort();
  const regions = searches.map((s) => [searches.length > 1 ? `Search ${s}` : "Search", search(v, s)]);
  return { ...Object.fromEntries(regions), Snapshot: snapshot(v) };
};

const labels = {
  ClockTicks: "the clock moves on",
  ClockStepsBack: "the clock steps back",
  TakesLock: "a writer takes the snapshot lock",
  WritesSnapshot: "a writer renames a new snapshot over the file",
  ReleasesLock: "the writer releases the lock",
  AsksReload: "the writer asks the daemon to reload",
  ReloadOpens: "the daemon opens the file at the path",
  ReloadStores: "the daemon swaps to the file it opened",
  DaemonStops: "the daemon stops",
  DaemonStarts: "the daemon starts on the file",
  SearchStarts: "a player searches",
  ReadsTables: "the client asks for the tables",
  TablesArrive: "the tables arrive",
  GetsTables: "the client compiles the search",
  SendsCall: "the client sends a call",
  GetsOkReply: "the daemon answers the call",
  GetsStaleReply: "the daemon refuses: stale generation",
  TablesFail: "the tables read fails",
  FallsBack: "the daemon is busy or slow",
  TimesOut: "the search runs out of time",
  SocketCloses: "the socket closes",
  Finished: "nothing is left to do",
};

export const step = (action) => labels[action];
EOF
  echo "Wrote SearchSnapshots.tla, SearchSnapshots.cfg, Chart.cfg and view.mjs to $out"
  echo "Java: $java"
  echo "tla2tools.jar: $jar"
  exit 0
fi

if [ "${1:-}" = "--mutants" ]; then
  missed=0
  while IFS=$'\t' read -r name expected old new; do
    [ -z "$name" ] || [ "${name:0:1}" = "#" ] && continue
    dir=$(scratch_copy)
    if ! node -e '
      const fs = require("node:fs");
      const [file, old, replacement] = process.argv.slice(1);
      const text = fs.readFileSync(file, "utf8");
      if (text.split(old).length !== 2) process.exit(1);
      fs.writeFileSync(file, text.replace(old, () => replacement));
    ' "$dir/SearchSnapshots.tla" "$old" "$new"; then
      echo "  STALE   $name: SearchSnapshots.tla doesn't hold \"$old\" exactly once"
      missed=1
      continue
    fi
    tlc "$dir" "$dir/tlc.out"
    if grep -q "^Error: Invariant $expected is violated" "$dir/tlc.out"; then
      echo "  caught  $name: $expected broke"
    else
      echo "  MISSED  $name: expected $expected to break, got: $(grep -E '^Error: |No error has been found' "$dir/tlc.out" | head -1)"
      missed=1
    fi
  done <"$here/mutants.tsv"
  exit "$missed"
fi

# Code facts: each line of code the model depends on must still be in its file.
facts="$here/code-facts.tsv"
squash() { tr -s '[:space:]' ' '; }
drift=0
while IFS=$'\t' read -r part file snippet; do
  [ -z "$part" ] || [ "${part:0:1}" = "#" ] && continue
  if [ ! -f "$repo/$file" ] || ! squash <"$repo/$file" | grep -qF -- "$(printf '%s' "$snippet" | squash)"; then
    [ "$drift" = 1 ] || echo "Code facts that no longer match the code:"
    echo "  $part: $file no longer has: $snippet"
    drift=1
  fi
done <"$facts"
[ "$drift" = 1 ] || echo "Code facts: all match the code."

# Commits since the sync commit that touched the files the model describes.
sync=$(sed -n 's/^- Sync commit: `\([0-9a-f]\{40\}\)`.*/\1/p' "$here/SKILL.md")
mapfile -t covered < <(grep -v '^#' "$facts" | cut -f2 | sort -u)
if [ -z "$sync" ] || ! git -C "$repo" cat-file -e "$sync^{commit}" 2>/dev/null; then
  echo "Sync commit: not found in this clone, so changes since it are unknown."
else
  since=$(git -C "$repo" log --oneline "$sync..HEAD" -- "${covered[@]}")
  uncommitted=$(git -C "$repo" status --porcelain -- "${covered[@]}")
  if [ -z "$since$uncommitted" ]; then
    echo "Sync commit: no change to the covered files since ${sync:0:12}."
  else
    echo "Covered files changed since the sync commit ${sync:0:12}:"
    [ -z "$since" ] || printf '  %s\n' "$since"
    [ -z "$uncommitted" ] || printf '  uncommitted: %s\n' "$uncommitted"
  fi
fi

echo "Running TLC $TLA_VERSION on SearchSnapshots.tla (full output: $log)"
started=$SECONDS
tlc "$(scratch_copy)" "$log"
seconds=$((SECONDS - started))

if grep -q "Model checking completed. No error has been found." "$log"; then
  counts=$(grep -E "distinct states found" "$log" | tail -1)
  depth=$(grep -E "depth of the complete state graph" "$log" | sed 's/.* is \([0-9]*\).*/\1/')
  echo "PASS in ${seconds}s: every invariant holds. $counts Depth $depth."
  if [ "$drift" = 1 ]; then
    echo "But the code facts above no longer match the code, so this pass may describe old code."
    exit 2
  fi
  exit 0
fi

broken=$(grep -E "^Error: (Invariant .* is violated|Deadlock reached)" "$log" | head -1)
if [ -n "$broken" ]; then
  echo "FAIL in ${seconds}s: ${broken#Error: }"
  echo "Shortest path to it, one step per line:"
  grep -E "^State [0-9]+: " "$log" |
    sed -E 's/^State ([0-9]+): <([A-Za-z0-9_]+).*/  \1. \2/; s/^State ([0-9]+): .*/  \1. (start)/'
  echo "Each step's values are in $log."
  exit 1
fi

echo "check.sh: TLC stopped without a result. The end of $log:" >&2
tail -20 "$log" >&2
exit 3
