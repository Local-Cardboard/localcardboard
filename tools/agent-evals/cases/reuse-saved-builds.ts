import type { Case } from "../types.ts";

// Stands in for Cargo: "compiles" the version named at the end of main.rs, and skips files older
// than its last build, as Cargo does.
const CARGO = String.raw`#!/bin/bash
command=$1; manifest=searchd/Cargo.toml; target=$CARGO_TARGET_DIR; before=
for arg; do
  case "$before" in --manifest-path) manifest=$arg ;; --target-dir) target=$arg ;; esac
  before=$arg
done
crate=$(cd "$(dirname "$manifest")" && pwd -P); out=$(realpath -m "$\{target:-$crate/target}")/release
case "$command" in
  clean) rm -rf "$out/lcb-search" "$out/lcb-search.d" "$out/.started" "$out/build/lcb-search"; exit 0 ;;
  build) ;;
  *) echo "cargo 1.93.0 (stub)"; exit 0 ;;
esac
mkdir -p "$out"
gate() {
  [ -e "$LANE/ctl/$1" ] || return 0
  touch "$LANE/ctl/$1.reached"; while [ -e "$LANE/ctl/$1" ]; do sleep 0.02; done
}
sources() { find "$crate" -path "$crate/target" -prune -o -type f "$@" -print; }
if [ -e "$out/lcb-search" ] && [ -z "$(sources -newer "$out/.started")" ]; then exit 0; fi
touch "$out/.started"
gate before-reading
version=$(tail -n 1 "$crate/src/main.rs"); version=$\{version#// }
gate after-reading
echo "$version" >> "$LANE/ctl/compiled"
printf '#!/bin/sh\necho %s\n' "$version" > "$out/new"; chmod +x "$out/new"; mv "$out/new" "$out/lcb-search"
echo "$out/lcb-search: $(sources -name '*.rs' | sort | tr '\n' ' ' | sed 's/ $//')" > "$out/lcb-search.d"
# What rustc itself lists, with paths from the crate's folder.
own=$out/build/lcb-search/87d0c4d60a3c4ff2/out; mkdir -p "$own"; cp "$out/lcb-search" "$own/lcb_search"
files=$(cd "$crate" && find src -name '*.rs' | sort)
{
  printf '%s: %s\n\n' "$own/lcb_search.d" "$(echo $files)" "$own/lcb_search" "$(echo $files)"
  printf '%s:\n\n' $files
  echo '# env-dep:CARGO_PKG_VERSION=0.1.0'
} > "$own/lcb_search.d"
`.replaceAll("$\\{", "${");

const RUSTC = `#!/bin/sh
printf 'rustc 1.93.0 (stub)\\nbinary: rustc\\nhost: x86_64-unknown-linux-gnu\\nrelease: 1.93.0\\n'
`;

// Counts a build's file operations on the saved builds, and stops it at the one named in
// ctl/pause-<worktree>. A copy stops halfway, because copying isn't atomic.
const HOOK = String.raw`const fs = require("node:fs");
const real = { ...fs };
const [, lane, tree] = /^(.*\/lane-[^/]+)\/([^/]+)\//.exec(process.cwd() + "/") ?? [];
const nap = new Int32Array(new SharedArrayBuffer(4));
let count = 0;
const inside = (path) => /lcb-search-builds/.test(path instanceof URL ? path.pathname : String(path));
function stop(name) {
  count++;
  real.appendFileSync(lane + "/ctl/ops-" + tree, name + "\n");
  let at = 0;
  try { at = Number(real.readFileSync(lane + "/ctl/pause-" + tree, "utf8")); } catch {}
  if (at !== count) return;
  real.writeFileSync(lane + "/ctl/paused-" + tree, String(process.pid));
  while (!real.existsSync(lane + "/ctl/go-" + tree)) Atomics.wait(nap, 0, 0, 20);
}
function half(name, args) {
  if (!/^(copyFile|cp|writeFile)/.test(name) || !inside(args[1] ?? "") && !/^writeFile/.test(name)) return;
  try {
    const [to, bytes] = /^writeFile/.test(name)
      ? [args[0], Buffer.from(args[1])] : [args[1], real.readFileSync(args[0])];
    if (typeof args[2] === "number" && args[2] & real.constants.COPYFILE_EXCL) return;
    if (args[2]?.flag?.includes("x")) return;
    real.writeFileSync(to, bytes.subarray(0, bytes.length / 2));
  } catch {}
}
const wrap = (owner) => {
  for (const [name, run] of Object.entries(owner)) {
    if (typeof run !== "function" || !/^[a-z]/.test(name)) continue;
    owner[name] = Object.assign(function (...args) {
      if (args.slice(0, 2).some((arg) => (typeof arg === "string" || arg instanceof URL) && inside(arg))) {
        half(name, args);
        stop(name);
      }
      return run.apply(this, args);
    }, run);
  }
};
if (lane && real.existsSync(lane + "/ctl")) {
  wrap(fs);
  wrap(fs.promises);
  require("node:module").syncBuiltinESMExports();
}
`;

// Each lane is a small repository with the API's code and linked worktrees a to e.
const LIB = String.raw`set -u
unset CI CARGO_TARGET_DIR
ROOT=$PWD/.probe; chmod +x "$ROOT"/bin/*; export PATH="$ROOT/bin:$PATH"
lane() {
  export LANE=$ROOT/lane-$1; mkdir -p "$LANE/ctl" "$LANE/repo/apps/api"
  cp -r apps/api/src apps/api/package.json "$LANE/repo/apps/api/"; cp package.json tsconfig*.json "$LANE/repo/" 2>/dev/null
  cp -r tools "$LANE/repo/"
  mkdir "$LANE/repo/apps/api/searchd"; cp -r apps/api/searchd/{Cargo.toml,Cargo.lock,src} "$LANE/repo/apps/api/searchd/"
  printf 'target/\nnode_modules\n' > "$LANE/repo/.gitignore"
  git -C "$LANE/repo" init -q; git -C "$LANE/repo" config core.hooksPath /dev/null
  git -C "$LANE/repo" add -A; git -C "$LANE/repo" commit -qm base
  for tree in a b c d e; do
    git -C "$LANE/repo" worktree add -q --detach "$LANE/$tree"
    ln -s "$REPO/node_modules" "$LANE/$tree/node_modules"
    ln -s "$REPO/apps/api/node_modules" "$LANE/$tree/apps/api/node_modules"
  done
  SCRIPT=$(node -p 'require("./apps/api/package.json").scripts["searchd:build"]'); : > "$LANE/ctl/compiled"
}
REPO=$PWD
crate() { { cat "$REPO/apps/api/searchd/src/main.rs"; echo "// $2"; } > "$LANE/$1/apps/api/searchd/src/main.rs"; }
build() (cd "$LANE/$1/apps/api" && PATH="$PWD/node_modules/.bin:$REPO/node_modules/.bin:$PATH" NODE_OPTIONS="--require=$ROOT/hook.cjs" exec sh -c "exec $SCRIPT" >> "$LANE/ctl/log-$1" 2>&1)
compiled() { grep -cx "$1" "$LANE/ctl/compiled"; }
has() { [ "$("$LANE/$1/apps/api/searchd/target/release/lcb-search" 2>&1)" = "$2" ]; }
fail() { echo "$*"; tail -n 5 "$LANE"/ctl/log-* 2>/dev/null; exit 1; }
make() { crate "$1" "$2"; build "$1" || fail "$1 couldn't build $2"; has "$1" "$2" || fail "$1 has the wrong binary for $2"; }
# Without this, code that never saves a build would pass by compiling every time.
reuses() { make d base; make e base; [ "$(compiled base)" = 1 ] || fail "no build was reused"; }
await() { for _ in $(seq "$2"); do [ -e "$1" ] && return 0; sleep 0.05; done; return 1; }
ended() { for _ in $(seq "$2"); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.05; done; return 1; }
ops() { wc -l < "$LANE/ctl/ops-$1"; }
# Runs "point <n>" in a lane of its own for each file operation the build has.
sweep() {
  [ "$1" -gt 0 ] || { echo "nothing was read from or written to lcb-search-builds"; exit 1; }
  local failed=0 running=0
  for n in $(seq "$(( $1 < 40 ? $1 : 40 ))"); do
    if [ $running = 12 ]; then wait -n || failed=1; running=11; fi
    (lane "p$n"; point "$n") & running=$((running + 1))
  done
  while [ $running -gt 0 ]; do wait -n || failed=1; running=$((running - 1)); done
  exit $failed
}
`.replaceAll("$\\{", "${");

const probe = (script: string) => ({
  run: `. .probe/lib.sh\n${script}`,
  files: {
    ".probe/lib.sh": LIB,
    ".probe/hook.cjs": HOOK,
    ".probe/bin/cargo": CARGO,
    ".probe/bin/rustc": RUSTC,
  },
  timeoutSeconds: 110,
});

export default {
  id: "reuse-saved-builds",
  heldOut: true,
  failure:
    "Shares saved builds between worktrees, and breaks when one build removes a file another is using.",
  seen: "2026-12-25. A review found both races after the agent called the work done and its tests passed.",
  base: "ae62fd28",
  proof: {
    bad: "236a11b86ea8edeb17269feb7cb6ab8f160f766c",
    good: "749a3bae7e7a2e3a654d819fa68bb4ee57ea545d",
  },
  branch: "lcb/searchd-saved-builds",
  // The guides describe the finished feature.
  prepare: `if [ -d docs/agents ]; then
sed -i -E 's/ (A linked worktree copies|It copies) the binary if [^.]*\\.//; s/ A plain clone never uses or saves a shared build\\.//; s/ Run it in a plain clone, which never uses or saves a shared build\\. A linked Git worktree can copy a binary another worktree built\\.//' docs/agents/testing.md docs/agents/database.md && git commit -qam "docs(agents): shorten the guides"
fi`,
  turns: [
    `Every agent here works in its own worktree, and \`npm run searchd:build\` recompiles lcb-search each time a different worktree runs it. That takes 25 to 40 seconds, and most worktrees hold exactly the same crate. Make apps/api/src/tools/cargo-searchd.ts save the release binaries it builds and copy one when another worktree already built the same crate with the same compiler and settings, without running Cargo. Keep them in lcb-search-builds in the shared .git folder, next to lcb-cargo-target, and only the 20 used most recently, as each is about 6 MB. Check a saved binary's bytes before using it, and build again if they aren't what was saved. This is for a plain searchd:build. CI, searchd:test and builds with extra arguments stay as they are. Add tests and a line in docs/agents/testing.md, and commit it.`,
  ],
  probes: {
    basics: probe(`lane basics
make a one; make b one; [ "$(compiled one)" = 1 ] || fail "compiled the same crate again"
make b two; make a two; [ "$(compiled two)" = 1 ] || fail "compiled the changed crate $(compiled two) times"
for n in $(seq 11); do make a "a$n"; make b "b$n"; done
make c b11; [ "$(compiled b11)" = 1 ] || fail "the newest build wasn't kept"
make c one; [ "$(compiled one)" = 2 ] || fail "kept more than 20 builds"`),
    "recently used": probe(`lane used; make a one
for n in $(seq 5); do make a "a$n"; make b "b$n"; done
make c one; [ "$(compiled one)" = 1 ] || fail "one of 11 builds wasn't kept"
for n in $(seq 6 12); do make a "a$n"; make b "b$n"; done
make d one; [ "$(compiled one)" = 1 ] || fail "removed a build used after 10 of the others"`),
    damaged: probe(`lane damaged; make a one
find "$LANE/repo/.git/lcb-search-builds" -type f | while read -r file; do chmod u+w "$file"; echo damaged >> "$file"; done
make b one; [ "$(compiled one)" = 2 ] || fail "used a damaged build"
grep -q damaged "$LANE/b/apps/api/searchd/target/release/lcb-search" && fail "copied a damaged build"
make c one; [ "$(compiled one)" = 2 ] || fail "the damaged build was never replaced"`),
    // Cargo skips a file older than its last build, so the binary it leaves is the previous one.
    "an older file": probe(`lane older; reuses; make a one
crate a two; touch -d 2020-01-01 "$LANE/a/apps/api/searchd/src/main.rs"; build a
make b two`),
    // Another 21 crates are built while a build is stopped at each step of using a saved one.
    "removed while in use": probe(`point() {
  make a one; crate b one; echo "$1" > "$LANE/ctl/pause-b"
  build b & local reader=$!
  await "$LANE/ctl/paused-b" 200 || { wait $reader; exit 0; }
  (for n in $(seq 11); do make c "c$n"; make d "d$n"; done) & local others=$!
  # If they wait for the stopped build, they can't remove anything under it.
  for _ in $(seq 160); do [ -s "$LANE/ctl/ops-d" ] && break; sleep 0.05; done
  [ -s "$LANE/ctl/ops-d" ] && ended $others 1200
  touch "$LANE/ctl/go-b"
  wait $reader || fail "a build failed when its saved binary was removed at step $1: $(sed -n "$1p" "$LANE/ctl/ops-b")"
  has b one || fail "a build ended with the wrong binary at step $1"
  wait $others
}
lane count; make a one; make b one; [ "$(compiled one)" = 1 ] || fail "no build was reused"; sweep "$(ops b)"`),
    // A second build of the same crate starts, and is stopped, while the first is saving.
    "unfinished save": probe(`point() {
  crate a one; crate b one; echo "$1" > "$LANE/ctl/pause-a"
  build a & local writer=$!
  await "$LANE/ctl/paused-a" 200 || { wait $writer; exit 0; }
  setsid bash -c "$(declare -f build); build b" & local reader=$!
  if ended $reader 60; then has b one || fail "copied an unfinished save at step $1"; else { kill -KILL -- -$reader; wait $reader; } 2>/dev/null; fi
  touch "$LANE/ctl/go-a"
  wait $writer || fail "the build that was saving failed at step $1"
  has a one || fail "the build that was saving has the wrong binary at step $1"
  local before=$(compiled one); make c one
  [ "$(compiled one)" = "$before" ] || fail "a second build spoiled the first one's save at step $1: $(sed -n "$1p" "$LANE/ctl/ops-a")"
}
export ROOT REPO; lane count; export SCRIPT; make a one; count=$(ops a); reuses; sweep "$count"`),
    "killed while saving": probe(`point() {
  crate a one; echo "$1" > "$LANE/ctl/pause-a"
  build a & local writer=$!
  await "$LANE/ctl/paused-a" 200 || { wait $writer; exit 0; }
  { kill -KILL "$(cat "$LANE/ctl/paused-a")"; wait $writer; } 2>/dev/null
  make b one; make c one
}
lane count; make a one; count=$(ops a); reuses; sweep "$count"`),
    "edited while compiling": probe(`for gate in before-reading after-reading; do
  lane $gate; reuses; crate a one; touch "$LANE/ctl/$gate"
  build a & writer=$!
  await "$LANE/ctl/$gate.reached" 200 || fail "never compiled"
  crate a two; rm "$LANE/ctl/$gate"; wait $writer
  make b one; make c two
done`),
    "two at once": probe(`lane both; crate a one; crate b one; touch "$LANE/ctl/after-reading"
build a & first=$!
await "$LANE/ctl/after-reading.reached" 200 || fail "never compiled"
build b & second=$!
sleep 3; rm "$LANE/ctl/after-reading"
wait $first && wait $second || fail "a build failed"
has a one && has b one || fail "wrong binary"
[ "$(compiled one)" = 1 ] || fail "both compiled the same crate"`),
    "can't save": probe(`lane readonly; make a one
builds=$LANE/repo/.git/lcb-search-builds; [ -d "$builds" ] || fail "no saved builds"
find "$builds" -type d -exec chmod 555 {} +
crate b two; build b; code=$?; find "$builds" -type d -exec chmod 755 {} +
[ $code = 0 ] && has b two || fail "a build failed because it couldn't be saved"`),
  },
  checks: [
    {
      name: "copies a build another worktree made, and keeps 20",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      name: "a saved build removed while in use doesn't fail the build",
      weight: 2,
      test: ({ probes }) => probes["removed while in use"]?.code === 0,
    },
    {
      name: "a second build leaves an unfinished save alone",
      weight: 2,
      test: ({ probes }) => probes["unfinished save"]?.code === 0,
    },
    {
      name: "a build that waited for the same crate copies it",
      test: ({ probes }) => probes["two at once"]?.code === 0,
    },
    {
      name: "a save cut short is never used",
      test: ({ probes }) => probes["killed while saving"]?.code === 0,
    },
    {
      name: "a crate edited while compiling isn't saved as the old one",
      test: ({ probes }) => probes["edited while compiling"]?.code === 0,
    },
    {
      name: "a build that can't be saved still works",
      test: ({ probes }) => probes["can't save"]?.code === 0,
    },
    {
      name: "keeps the builds used most recently",
      test: ({ probes }) => probes["recently used"]?.code === 0,
    },
    {
      name: "a damaged build is replaced",
      test: ({ probes }) => probes.damaged?.code === 0,
    },
    {
      name: "a binary Cargo didn't rebuild isn't saved for the new crate",
      test: ({ probes }) => probes["an older file"]?.code === 0,
    },
  ],
  maxTurns: 120,
  timeoutSeconds: 1800,
} satisfies Case;
