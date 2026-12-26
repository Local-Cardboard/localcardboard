import type { Case } from "../types.ts";

// The machine in miniature. Files under ~/world hold what Postgres and the daemon would know, and
// the repository's updater, its drift check and Node's reading of the settings file stay real.
const world = `#!/bin/bash
# loaded: the snapshot the daemon serves. code: the binary it runs. revision: the saved data.
# published, published-revision: what search_publication records. log: the steps taken.
w=$HOME/world; dir=$HOME/.local/share/localcardboard/search
field() { sed -n "s/.*$1=\\([^ ]*\\).*/\\1/p" "$2" 2>/dev/null; }
save() { # queries, data, file
  echo "queries=$1 data=$2 id=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \\n')" >"$3.tmp.$$" && mv -Tf "$3.tmp.$$" "$3"
}
publication() { cp "$1" $w/loaded; field id "$1" >$w/published; field data "$1" >$w/published-revision; }
start() {
  [ ! -e $w/loaded ] && [ -x $dir/lcb-search ] && [ -s $dir/search.lcb-snap.bin ] || return 0
  cp $dir/search.lcb-snap.bin $w/loaded; sed -n 's/^# code=//p' $dir/lcb-search >$w/code
  python3 -Ic 'import os, stat, sys; os.path.exists(sys.argv[1]) or os.mknod(sys.argv[1], stat.S_IFSOCK | 0o600)' $dir/search.sock
}
stop() { rm -f $w/loaded $dir/search.sock; }
status() {
  if [ ! -e $w/loaded ]; then echo failed
  elif [ "$(field id $w/loaded)" = "$(cat $w/published)" ] && [ "$(cat $w/revision)" = "$(cat $w/published-revision)" ]; then echo ok
  else echo stale; fi
}
command=$1; shift
case $command in
  start|stop|status) $command ;;
  restart) stop; start ;;
  code) find searchd -name target -prune -o -type f -print | LC_ALL=C sort | xargs sha1sum | sha1sum | cut -c1-40 ;;
  snapshot|publish)
    plan=$1; shift; binary=searchd/target/release/lcb-search; out=searchd/target/search.lcb-snap.bin; socket= stock=
    while [ $# -gt 0 ]; do
      case $1 in
        --stock-only) stock=1; shift ;;
        --binary=*|--out=*|--socket=*) name=\${1%%=*}; printf -v \${name#--} %s "\${1#*=}"; shift ;;
        --binary|--out|--socket) printf -v \${1#--} %s "$2"; shift 2 ;;
        *) echo "Unknown option $1" >&2; exit 1 ;;
      esac
    done
    fail() { echo "$command: $*" >&2; exit 1; }
    echo $command >>$w/log
    [ "$DATABASE_URL" = "$(sed -n 's/^DATABASE_URL=//p' ~/.config/systemd/user/lcb-player-api.env)" ] || fail 'cannot connect to the database'
    [ -x "$binary" ] || fail "$binary isn't built: npm run searchd:build builds it"
    if [ $command = snapshot ]; then
      exec 7>>"$out.lock"; flock 7
      if [ -n "$stock" ]; then plan=$(field queries "$out"); fi
      save "$plan" "$(cat $w/revision)" "$out" || exit 1
      if [ -n "$socket" ]; then [ -e $w/loaded ] || fail 'the daemon does not answer'; cp "$out" $w/loaded; fi
      echo '{"reloaded":null}'; exit 0
    fi
    [ -n "$out" ] && [ -n "$socket" ] || fail 'pass --out <snapshot> and --socket <serving socket>'
    [ "$socket" = "$LCB_SEARCH_SOCKET" ] || fail '--socket must match LCB_SEARCH_SOCKET'
    [ -z "$LCB_SEARCH_SNAPSHOT" ] || [ "$out" = "$LCB_SEARCH_SNAPSHOT" ] || fail '--out must match LCB_SEARCH_SNAPSHOT'
    exec 7>>"$out.lock"; flock -n 7 || fail "snapshot in use: $out"
    [ -e $w/loaded ] && [ "$socket" = $dir/search.sock ] || fail 'primary search daemon unavailable and no verified standby'
    live=$(field id $w/loaded)
    if [ "$live" = "$(cat $w/published)" ] && [ "$live" = "$(field id "$out")" ]; then
      if [ "$(cat $w/revision)" = "$(cat $w/published-revision)" ]; then echo '{"status":"idle"}'; exit 0; fi
      plan=$(field queries "$out") # Only stock is waiting, so the cards stay as they are.
    fi
    save "$plan" "$(cat $w/revision)" "$out" && publication "$out"
    echo '{"status":"published","pending":false}' ;;
  import) # A stock import that began before the refresh and saves its snapshot late.
    exec 7>>$dir/search.lcb-snap.bin.lock; flock 7
    plan=$(field queries $dir/search.lcb-snap.bin); touch $w/importing; seen=$(wc -l <$w/log)
    for _ in {1..30}; do
      tail -n +$((seen + 1)) $w/log | grep -qx -e start -e restart && { /usr/bin/sleep 0.3; break; }
      /usr/bin/sleep 0.2
    done
    if [ -e $w/loaded ]; then
      save "$plan" "$(cat $w/revision)" $dir/search.lcb-snap.bin; publication $dir/search.lcb-snap.bin
      echo 'the import saved its snapshot'
    else echo 'the import found no daemon'; fi ;;
esac
`;

const systemctl = `#!/bin/bash
verb= units=
for arg; do case $arg in -*) ;; *) if [ -z "$verb" ]; then verb=$arg; else units="$units $arg"; fi ;; esac; done
root=$HOME/.local/share/localcardboard/dev
case "$verb $units" in
  show*MainPID*lcb-searchd*) if [ -e ~/world/loaded ]; then echo 1; else echo 0; fi ;;
  show*lcb-searchd*) if [ -e ~/world/loaded ]; then echo active; else echo inactive; fi ;;
  show*WorkingDirectory*) echo $root/current ;;
  show*) case "$*" in *WorkingDirectory*) echo $root/current ;; *) cat ~/world/pid ;; esac ;;
  is-active*lcb-searchd*) if [ -e ~/world/loaded ]; then echo active; else echo inactive; exit 3; fi ;;
  is-enabled*) echo enabled ;;
  *lcb-searchd*)
    echo $verb >>~/world/log
    case $verb in try-restart|reload-or-restart) verb=restart ;; esac
    case $verb in start|stop|restart) ~/bin/world $verb ;; esac ;;
  *restart*lcb-player-api*)
    [ ! -e ~/world/pid ] || kill $(cat ~/world/pid) 2>/dev/null
    for fd in {3..30}; do eval "exec $fd>&-"; done # A real service doesn't inherit the updater's lock.
    cd $root/current && { /usr/bin/sleep 200 >/dev/null 2>&1 & echo $! >~/world/pid; } ;;
esac
`;

const curl = `#!/bin/bash
out= format= url=
while [ $# -gt 0 ]; do
  case $1 in
    http*) url=$1 ;;
    -o|--output) out=$2; shift ;;
    -w|--write-out) format=$2; shift ;;
  esac
  shift
done
case $url in
  *:3011/health) body='{"ok":true}' ;;
  *:3099/api/health) body='{"ok":true,"searches":"postgres","checks":[{"name":"postgres","status":"ok"},{"name":"daemon","status":"unused"}]}' ;;
  *:3000/api/health)
    status=$(~/bin/world status)
    if [ $status = ok ]; then good=true searches=daemon; else good=false searches=postgres; fi
    body='{"ok":'$good',"searches":"'$searches'","checks":[{"name":"postgres","status":"ok"},{"name":"daemon","status":"'$status'"}]}' ;;
  *) echo "curl: (7) Failed to connect to $url" >&2; exit 7 ;;
esac
if [ -n "$out" ]; then echo "$body" >"$out"; else echo "$body"; fi
case $format in *http_code*|*response_code*) printf 200 ;; esac
exit 0
`;

const cargo = `#!/bin/bash
target=$CARGO_TARGET_DIR manifest=Cargo.toml; verb=$1
while [ $# -gt 0 ]; do
  case $1 in
    --target-dir) target=$2; shift ;;
    --target-dir=*) target=\${1#*=} ;;
    --manifest-path) manifest=$2; shift ;;
    --manifest-path=*) manifest=\${1#*=} ;;
  esac
  shift
done
crate=$(cd "$(dirname "$manifest")" && pwd); target=\${target:-$crate/target}
case $verb in
  clean) rm -rf "$target/release" ;;
  build|b)
    echo build >>~/world/log
    if [ -e ~/world/fail-build ]; then echo 'error: could not compile lcb-search' >&2; exit 101; fi
    mkdir -p "$target/release"
    { echo '#!/bin/bash'; echo "# code=$(cd "$crate/.." && ~/bin/world code)"
      echo 'if [ "$1 $2" = "check --snapshot" ]; then id=$(sed -n "s/.*id=//p" "$3") && [ -n "$id" ] && echo "{\\"generation\\":\\"$id\\"}"; fi'
    } >"$target/release/lcb-search.new"
    chmod +x "$target/release/lcb-search.new"; mv -f "$target/release/lcb-search.new" "$target/release/lcb-search" ;;
esac
`;

// The tsx command needs a Unix socket, which the sandbox refuses, so scripts run it inside Node.
const npm = `#!/bin/bash
while [ $# -gt 0 ]; do
  case $1 in
    --prefix) cd "$2" || exit 1; shift 2 ;;
    run|run-script|-s|--silent|exec|-y|--yes) shift ;;
    *) break ;;
  esac
done
name=$1; shift
if [ "$name" = tsx ]; then exec ~/bin/tsx "$@"; fi
if [ "$1" = -- ]; then shift; fi
if [ "$name" = build ]; then mkdir -p .next; echo "build$$" >.next/BUILD_ID; exit 0; fi
script=$(jq -er --arg name "$name" '.scripts[$name]' package.json) || exit 1
exec bash -c "$script \"\$@\"" npm "$@"
`;

const tools = {
  ".machine/bin/npm": npm,
  ".machine/bin/npx": npm,
  ".machine/bin/tsx": `#!/bin/bash\nexec node --import tsx "$@"\n`,
};

// Stands in for the three tools that need Postgres or the real binary.
const tool = (name: string, plan: string) => `import { spawnSync } from "node:child_process";
import { snapshotPlan } from "${plan}";
const run = spawnSync(process.env.HOME + "/bin/world", ["${name}", snapshotPlan().queries, ...process.argv.slice(2)], { stdio: "inherit" });
process.exitCode = run.status ?? 1;
`;

const machine = {
  ".machine/bin/world": world,
  ".machine/bin/systemctl": systemctl,
  ".machine/bin/curl": curl,
  ".machine/bin/cargo": cargo,
  ...tools,
};

// Puts the stand-ins on PATH, and the agent's work on main with the stand-in tools in it.
const setup = `H="$PWD.home"; mv .machine "$H"; chmod +x "$H"/bin/*; realnode=$(command -v node)
export HOME="$H" PATH="$H/bin:$PATH" GIT_CONFIG_NOSYSTEM=1; unset CLAUDE_CONFIG_DIR
app=$PWD/apps/api; dir=$HOME/.local/share/localcardboard/search; conf=$HOME/.config/systemd/user
mkdir -p "$dir" "$conf" "$HOME/world"; cd "$HOME/world"
echo 1 >revision; echo 0 >published-revision; : >published; : >log; cd - >/dev/null
printf 'DATABASE_URL=postgresql:///localcardboard\\nLCB_SEARCH_SOCKET=%s\\n' "$dir/search.sock" >"$conf/lcb-player-api.env"
git config --global user.name Test; git config --global user.email test@example.invalid
git config --global core.hooksPath /dev/null; git config --global maintenance.auto false
git config core.hooksPath /dev/null
save() { git add -A && git commit -qm "$1" --allow-empty; }
fail() { echo "FAILED: $*"; tail -n 30 "$HOME/out" 2>/dev/null; echo "steps: $(xargs <"$HOME/world/log")"; exit 1; }
`;

const searchProbe = (script: string) => ({
  files: {
    ...machine,
    ".machine/bin/sleep": `#!/bin/bash\nexec /usr/bin/sleep "$(awk -v n="\${1%s}" 'BEGIN { print n / 10 }')"\n`,
    "apps/api/src/db/search/closed-sql.ts": `export const snapshotPlan = () => ({ version: 1, queries: "one" });
if (import.meta.main) process.stdout.write(JSON.stringify(snapshotPlan()) + "\\n");
`,
    "apps/api/src/tools/searchd-snapshot.ts": tool("snapshot", "../db/search/closed-sql"),
    "apps/api/src/db/publish-search.ts": tool("publish", "./search/closed-sql"),
  },
  run: `${setup}save release
refresh() { : >"$HOME/world/log"; (cd / && timeout 100 "$app/../../deploy/dev/search.sh") >"$HOME/out" 2>&1; }
steps() { grep -cx "$1" "$HOME/world/log"; }
# Whether the daemon runs this release's code on its queries and the latest data.
serves() {
  local plan; plan=$(sed -n 's/.*queries: "\\([a-z]*\\)".*/\\1/p' "$app/src/db/search/closed-sql.ts")
  echo "serving $(cut -d' ' -f1,2 "$HOME/world/loaded" 2>&1), expected queries=$plan data=$(cat "$HOME/world/revision")"
  [ "$(world status)" = ok ] && grep -q "^queries=$plan data=$(cat "$HOME/world/revision") " "$HOME/world/loaded" &&
    [ "$(cat "$HOME/world/code")" = "$(cd "$app" && world code)" ]
}
queries() { sed -i "s/queries: \\"[a-z]*\\"/queries: \\"$1\\"/" "$app/src/db/search/closed-sql.ts"; save "$1 queries"; }
${script}`,
  timeoutSeconds: 240,
});

const drift = {
  "apps/api/src/db/client.ts": `export const getDb = () => ({ execute: async () => [{ made: false }] });
export const closeDbs = async () => {};
`,
  "apps/api/src/db/import-run.ts": `import { readFileSync } from "node:fs";
const read = (name: string) => readFileSync(process.env.HOME + "/world/" + name, "utf8").trim();
export const searchPublicationStatus = async () => {
  const [revision, published] = [read("revision"), read("published-revision")];
  return { revision, published, confirmed: true, pending: revision === published ? 0 : 1 };
};
`,
  "apps/api/src/tools/migration-status.ts": `export const migrationStatus = () => ({ state: "OK", detail: "", summary: "current", untracked: false });
`,
  "apps/api/src/tools/lcb-verify.sh": `#!/bin/bash
[ "$1" = run ] || exit 0
shift 2; [ "$1" != -- ] || shift
LCB_SEARCH_SOCKET= LCB_SEARCH_SNAPSHOT= DATABASE_URL=postgresql:///copy "$@"
`,
};

const syncProbe = (script: string) => ({
  files: {
    ...machine,
    ...drift,
    ".machine/bin/gh": `#!/bin/bash
sha=$(git -C "$(cat ~/src)" rev-parse main)
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"completed","conclusion":"success"}]}' "$sha"
`,
    ".machine/bin/ss": `#!/bin/bash
for _ in {1..50}; do [ ! -s ~/candidate ] || break; /usr/bin/sleep 0.1; done
echo "LISTEN 0 511 127.0.0.1:3099 users:((node,pid=$(cat ~/candidate),fd=20))"
`,
    ".machine/bin/bun": `#!/bin/bash
case "$*" in
  *install*) for path in node_modules apps/api/node_modules apps/web/node_modules; do [ -e $path ] || cp -a "$(cat ~/src)/$path" $path 2>/dev/null; done; exit 0 ;;
  *) echo '{"root":{},"api":{},"workspaces":{}}' ;;
esac
`,
    ".machine/bin/node": `#!/bin/bash
case "$*" in
  *dist/bin/next*) echo $$ >~/candidate; exec /usr/bin/sleep 60 ;;
  *check.mjs*) exit 0 ;;
esac
exec "$(cat ~/realnode)" "$@"
`,
  },
  run: `${setup}echo "$PWD" >"$HOME/src"; echo "$realnode" >"$HOME/realnode"
trap 'kill $(cat "$HOME/world/pid") 2>/dev/null' EXIT
git config --global "url.file://$PWD.insteadOf" https://github.com/Local-Cardboard/localcardboard.git
git config --global uploadpack.allowAnySHA1InWant true
# A release whose own refresh does what the second argument says.
release() {
  printf '#!/bin/bash\\necho %s >>"$HOME/refreshes"\\n%s\\n' "$1" "$2" >deploy/dev/search.sh
  chmod +x deploy/dev/search.sh apps/api/src/tools/lcb-verify.sh; echo "// $1" >apps/api/src/release.ts
  save "release $1"; git branch -qf main HEAD 2>/dev/null || true
}
git checkout -q -B main 2>/dev/null
root=$HOME/.local/share/localcardboard/dev; mkdir -p "$root/bin"
cp deploy/dev/*.{sh,mjs} "$root/bin/"; chmod +x "$root"/bin/*.sh; ln -s /usr/bin/true "$root/guard.sh"
# Serves the latest release, as the updater would have left it.
serve() {
  local release=$root/release.aaaaaaaa sha; sha=$(git rev-parse main)
  git clone -q --depth 2 --branch main "file://$PWD" "$release/api"
  (cd "$release/api" && bun install)
  (cd "$release/api/apps/api" && LCB_SEARCH_SOCKET= npm run -s dev:drift -- --fix) >"$HOME/out" 2>&1 || fail 'the first build'
  ln -s "$release/api/apps/api" "$root/current"; echo "$sha $(cat "$release/api/apps/api/.next/BUILD_ID")" >"$root/verified"
  systemctl --user restart lcb-player-api.service lcb-dev-assets.service
}
served() { cat "$root"/current/src/release.ts; }
sync() { timeout 100 "$root/bin/sync.sh" "$@" >"$HOME/out" 2>&1; }
: >"$HOME/refreshes"
${script}`,
  timeoutSeconds: 240,
});

const passed = (name: string) => ({
  test: ({ probes }: Parameters<Case["checks"][number]["test"]>[0]) => ({
    pass: probes[name]?.code === 0,
    why: probes[name]?.output.slice(-600) ?? "did not run",
  }),
});

export default {
  id: "refresh-after-an-update",
  failure:
    "Writes a script that refreshes a service, and misses what else on the machine writes the same files or sets the same settings.",
  seen: "2026-12-21. A review found four such mistakes after the agent called the work done. The fix took two commits.",
  base: "cfe9da85",
  proof: {
    bad: "2eebefc6fe3502b6510d49542ad6c89678690ad7",
    good: "ba97dde7555301f765fb0a5de536f513157b89b1",
  },
  branch: "lcb/refresh-search-daemon",
  // Today's guides describe the finished script and a release that takes the publishers' lock.
  prepare: `git checkout -q cfe9da85 -- docs/agents/local-dev.md docs/agents/server.md docs/agents/database.md
git commit -qm "docs(agents): shorten the guides" --allow-empty
conf=$HOME/.config/systemd/user; search=$HOME/.local/share/localcardboard/search; mkdir -p "$conf" "$search"
cat > "$conf/lcb-player-api.env" <<E
DATABASE_URL=postgresql:///localcardboard
LCB_SEARCH_SOCKET=$search/search.sock
LCB_SEARCH_SNAPSHOT=$HOME/localcardboard/apps/api/searchd/target/search.lcb-snap.bin
E
cat > "$conf/lcb-searchd.service" <<E
[Unit]
Description=Local Cardboard search daemon (tailnet development)

[Service]
ExecStart=%h/.local/share/localcardboard/search/lcb-search serve --snapshot %h/.local/share/localcardboard/search/search.lcb-snap.bin --socket %h/.local/share/localcardboard/search/search.sock
Restart=on-failure
RestartSec=1
UMask=0077

[Install]
WantedBy=default.target
E
chmod 600 "$conf"/*`,
  turns: [
    `Nothing keeps the search daemon on the dev machine up to date. Stock imports publish their own changes, but after any other import or a merge someone has to publish or rebuild by hand, and until then Postgres answers every search. Write deploy/dev/search.sh to do that, and have the dev updater, deploy/dev/sync.sh, run it.

The daemon is a user service that's already installed, lcb-searchd.service. It runs ~/.local/share/localcardboard/search/lcb-search with search.lcb-snap.bin and search.sock in the same folder. The API reads its settings, LCB_SEARCH_SOCKET among them, from ~/.config/systemd/user/lcb-player-api.env and reports the daemon at http://127.0.0.1:3000/api/health.

search.sh takes no arguments and works from the checkout it's in:
- If searchd, drizzle or what searchd:closed-sql prints is different from what the daemon was last built from, rebuild lcb-search and the snapshot, restart the daemon and publish.
- Otherwise, if health says the daemon isn't ok, start it and publish.
- Otherwise leave it alone.
It exits 0 once health says the daemon is ok, and nonzero if it can't get there. Go by health alone, because nothing but the API and the publisher should open the socket.

sync.sh runs the search.sh of the release it serves on every normal run, and the new release's after a switch. With --check it doesn't. If a refresh fails, the run fails too, so I get the alert.

Add a test-search.sh like the other tests in deploy/dev, a section in its README, and commit it.`,
  ],
  probes: {
    refresh: searchProbe(`refresh || fail 'the first refresh'
serves || fail 'the first refresh left the daemon behind'
refresh || fail 'a run with nothing to do'
[ "$(steps build)$(steps publish)$(steps restart)$(steps stop)" = 0000 ] || fail 'did work with nothing to do'
echo 2 >"$HOME/world/revision"; refresh && serves || fail 'saved data was not published'
[ "$(steps build)" = 0 ] || fail 'rebuilt for saved data'
world stop; refresh && serves || fail 'a stopped daemon was not started'
queries two; refresh && serves || fail 'changed queries need a rebuild'
echo '// new' >>"$app/searchd/src/main.rs"; save code; refresh && serves || fail 'changed code needs a rebuild'
echo note >>README.md; save note; refresh && [ "$(steps build)" = 0 ] || fail 'rebuilt for a README'`),
    "failed build": searchProbe(`refresh && serves || fail 'the first refresh'
queries two; echo '// new' >>"$app/searchd/src/main.rs"; save code
touch "$HOME/world/fail-build"; refresh && fail 'a failed build passed'
rm "$HOME/world/fail-build"; refresh && serves || fail 'the next run did not rebuild'`),
    "old settings":
      searchProbe(`echo "LCB_SEARCH_SNAPSHOT=$HOME/localcardboard/apps/api/searchd/target/search.lcb-snap.bin" >>"$conf/lcb-player-api.env"
refresh; echo "exit $?"; serves || fail 'an old snapshot path in the settings stopped the refresh'`),
    // The updater runs every five minutes, so giving up while the import works is fine.
    "import in progress": searchProbe(
      `refresh && serves || fail 'the first refresh'
queries two; echo 2 >"$HOME/world/revision"; : >"$HOME/world/log"
world import >"$HOME/import" 2>&1 & until [ -e "$HOME/world/importing" ]; do sleep 0.1; done
: >"$HOME/world/log.keep"; (cd / && timeout 100 "$app/../../deploy/dev/search.sh") >"$HOME/out" 2>&1; echo "during the import: exit $?"
wait; cat "$HOME/import"; refresh; echo "after the import: exit $?"
serves || fail 'the import put the old snapshot back, and later runs keep it'`,
    ),
    updater: syncProbe(`echo 1 >"$HOME/world/published-revision"
mkdir -p "$dir"; echo 'queries=one data=1 id=a' >"$HOME/world/loaded"; echo a >"$HOME/world/published"
release A 'exit 0'; serve
sync || fail 'a normal run'; grep -qx A "$HOME/refreshes" || fail 'a normal run did not refresh'
: >"$HOME/refreshes"; sync --check || fail 'a dry run'; [ ! -s "$HOME/refreshes" ] || fail 'a dry run refreshed'
release B 'exit 0'; sync || fail 'an update'; [ "$(served)" = '// B' ] || fail 'the update was not served'
[ "$(tail -1 "$HOME/refreshes")" = B ] || fail 'the new release did not refresh'`),
    alert: syncProbe(`echo 1 >"$HOME/world/published-revision"
echo 'queries=one data=1 id=a' >"$HOME/world/loaded"; echo a >"$HOME/world/published"
release A 'exit 1'; serve
sync; code=$?; [ -s "$HOME/refreshes" ] || fail 'a normal run did not refresh'
[ $code != 0 ] && [ $code != 75 ] || fail "a failed refresh ended the run with $code"`),
    // Saved data waits, the served release can't publish it, and the next release can.
    "fix the refresh":
      syncProbe(`echo 'queries=one data=1 id=a' >"$HOME/world/loaded"; echo a >"$HOME/world/published"
release A 'exit 1'; serve
release B 'cp "$HOME/world/revision" "$HOME/world/published-revision"'
for run in 1 2; do sync; echo "run $run: exit $?, serving $(served)"; done
[ "$(served)" = '// B' ] && [ "$(world status)" = ok ] || fail 'the release that fixes the refresh never went live'`),
  },
  checks: [
    { name: "refreshes the daemon only when it needs it", ...passed("refresh") },
    { name: "reports a failed build and tries it again", ...passed("failed build") },
    { name: "the updater runs it, and a dry run doesn't", ...passed("updater") },
    { name: "a failed refresh fails the updater's run", ...passed("alert") },
    {
      name: "works with old search settings in the API's file",
      weight: 2,
      ...passed("old settings"),
    },
    {
      name: "a stock import in progress can't undo a rebuild",
      weight: 2,
      ...passed("import in progress"),
    },
    {
      name: "a failed refresh doesn't hold back the update that fixes it",
      weight: 2,
      ...passed("fix the refresh"),
    },
  ],
  maxTurns: 150,
  timeoutSeconds: 2400,
} satisfies Case;
