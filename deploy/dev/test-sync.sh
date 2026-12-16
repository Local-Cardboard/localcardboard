#!/usr/bin/env bash
# Real Git and release directories, with no network, database or user services.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH" GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL="$sandbox/.gitconfig"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export root="$HOME/.local/share/localcardboard/dev"
mkdir -p "$root" "$HOME/bin" "$HOME/api/docs/api" "$HOME/api/src/tools" "$HOME/api/drizzle" "$HOME/web/src/lib/api"
# The user can put the large builds on another disk.
mv "$root" "$HOME/dev-storage"
ln -sT "$HOME/dev-storage" "$root"
cp "$here/sync.sh" "$HOME/bin/"
cd "$HOME"
git config --global user.email dev@example.invalid
git config --global user.name Test
for name in api web; do
  git init -qb main "$name"
  git config --global "url.file://$HOME/$name.insteadOf" "https://github.com/Local-Cardboard/localcardboard-$name.git"
done
commit() { git -C "$1" add . && git -C "$1" commit -qm "$2"; }
echo schema > api/drizzle/schema
echo contract > api/docs/api/contract.ts
cp api/docs/api/contract.ts web/src/lib/api/
cat >api/src/tools/lcb-verify.sh <<'SH'
#!/bin/bash
set -eu
if [[ $1 == launch ]]; then touch "$HOME/disposable"; fi
if [[ $1 == cleanup ]]; then rm -f "$HOME/disposable"; fi
if [[ $1 == run && $2 == build ]]; then
  if [[ -f $HOME/fail-build ]]; then echo 'build failed'; exit 1; fi
  if [[ -f $HOME/move-api ]]; then
    git -C "$HOME/api" commit -q --allow-empty -m moved
    pinned=$(git rev-parse HEAD)
    git fetch -q origin main
    [[ $(git rev-parse FETCH_HEAD) == "$pinned" ]] || { echo 'fetched unchecked main'; exit 1; }
  fi
  mkdir .next
  echo built >.next/BUILD_ID
  echo "built $(git rev-parse HEAD) hash" >.next/lcb-dev-build
  if [[ -f $HOME/move ]]; then git -C "$HOME/web" commit -q --allow-empty -m moved; fi
fi
SH
chmod +x api/src/tools/lcb-verify.sh
commit api base
commit web base
cp -R api bootstrap
mkdir bootstrap/.next
echo first >bootstrap/.next/BUILD_ID
echo "first $(git -C api rev-parse HEAD) hash" >bootstrap/.next/lcb-dev-build
ln -s "$HOME/bootstrap" "$root/current"

cat >bin/gh <<'SH'
#!/bin/bash
sha=${2#*head_sha=}
sha=${sha%%&*}
if [[ $2 == *localcardboard-web/* ]]; then
  [[ ! -f $HOME/red ]] || exit 1
  [[ ! -f $HOME/empty ]] || exit 0
  if [[ -f $HOME/stale ]]; then sha=older; fi
fi
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"completed","conclusion":"%s"}]}' "$sha" "${CI_RESULT:-success}"
SH
cat >bin/systemctl <<'SH'
#!/bin/bash
case $* in
  *MainPID*) echo 123 ;;
  *WorkingDirectory*) echo "$HOME/.local/share/localcardboard/dev/current" ;;
  *restart*)
    realpath "$root/current" >> "$HOME/restarts"
    if [[ -f $HOME/fail-restart ]]; then rm "$HOME/fail-restart"; exit 1; fi ;;
  *) exit 1 ;;
esac
SH
cat >bin/readlink <<'SH'
#!/bin/bash
if [[ $* == *"/proc/123/cwd" ]]; then realpath "$root/current"; else /usr/bin/readlink "$@"; fi
SH
cat >bin/realpath <<'SH'
#!/bin/bash
if [[ $* == "-e current" && -f $HOME/fail-path && -f $root/verified ]]; then exit 1; fi
exec /usr/bin/realpath "$@"
SH
cat >bin/check.sh <<'SH'
#!/bin/bash
# fail-live fails every build but the one it names, or the first checkout when it is empty.
[[ ! -f $HOME/fail-live ]] && exit 0
good=$(cat "$HOME/fail-live")
[[ $(realpath "$root/current") == "${good:-$HOME/bootstrap}" ]]
SH
cat >bin/curl <<'SH'
#!/bin/bash
echo '{"ok":true}'
SH
cat >bin/node <<'SH'
#!/bin/bash
[[ -z ${DATABASE_URL:-} && -z ${LCB_SEARCH_SOCKET:-} && $1 == --env-file=* ]]
SH
export DATABASE_URL=wrong LCB_SEARCH_SOCKET=wrong
ln -s /usr/bin/true bin/bun
chmod +x bin/{systemctl,readlink,realpath,curl,check.sh,gh,node}
: >restarts
refuse() {
  if bin/sync.sh >log 2>&1; then cat log; echo "Expected failure for $1"; exit 1; fi
  grep -q "$1" log || { cat log; exit 1; }
  [[ $(realpath "$root/current") == "$HOME/bootstrap" ]]
}

for reason in red stale empty; do
  touch "$reason"
  refuse 'no successful main CI run for web'
  rm "$reason"
done
CI_RESULT=failure refuse 'no successful main CI run for api'
echo different >web/src/lib/api/contract.ts
commit web incompatible
refuse 'contracts differ'
cp web/src/lib/api/contract.ts api/docs/api/
commit api incompatible
from=$(git -C bootstrap rev-parse HEAD:docs/api/contract.ts)
to=$(git -C api rev-parse HEAD:docs/api/contract.ts)
held="contract changes need a compatibility check, from $from to $to"
refuse "$held"
# Only a record of this exact pair releases the hold.
printf '%s %s\n' "$to" "$from" >"$root/contract-checked"
refuse "$held"
printf '%s\n%s\n' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s\n\n' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s\n' "$from" "$to" >record
ln -sfT "$HOME/record" "$root/contract-checked"
refuse "$held"
rm "$root/contract-checked"
mkfifo "$root/contract-checked"
cat record >"$root/contract-checked" &
refuse "$held"
kill $! 2>/dev/null || true
rm "$root/contract-checked" record
cp api/docs/api/contract.ts bootstrap/docs/api/
refuse 'checkout differs from the running build'
git -C bootstrap restore docs/api/contract.ts
original=$(git -C bootstrap rev-parse HEAD)
git -C bootstrap pull -q --ff-only "$HOME/api" main
refuse 'checkout differs from the running build'
git -C bootstrap switch -q --detach "$original"
echo contract >api/docs/api/contract.ts
commit api restore
cp api/docs/api/contract.ts web/src/lib/api/
commit web match
echo changed >api/drizzle/schema
commit api migration
refuse 'database changes'
echo schema >api/drizzle/schema
commit api restored
touch fail-build
refuse 'build failed'
[[ ! -e disposable ]]
rm fail-build
for moving in move move-api; do
  touch "$moving"
  refuse 'main moved'
  rm "$moving"
done
bin/sync.sh --check
[[ ! -s restarts && ! -e $root/verified ]]
# The initial checkout can already serve the right commit, outside the release directory.
git -C bootstrap pull -q --ff-only "$HOME/api" main
echo "first $(git -C api rev-parse HEAD) hash" >bootstrap/.next/lcb-dev-build
touch fail-live
refuse 'Restoring'
[[ $(wc -l <restarts) == 2 && $(tail -1 restarts) == "$HOME/bootstrap" && ! -e $root/verified ]]
rm fail-live
refuse 'holding a failed release'
[[ $(wc -l <restarts) == 2 ]]
rm "$root/failed"
touch fail-restart
refuse 'Restoring'
[[ $(wc -l <restarts) == 4 && ! -L $root/pending ]]
git -C web commit -q --allow-empty -m retry
touch fail-path
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q 'cannot identify the active release' log
rm fail-path
first=$(realpath "$root/current")
[[ -d $first && $first != "$HOME/bootstrap" && $(realpath "$root/previous") == "$HOME/bootstrap" ]]
[[ ! -e $root/failed ]]
bin/sync.sh
[[ -d $first && $(realpath "$root/current") == "$first" && ! -L $root/staged ]]
touch web/new
commit web update
bin/sync.sh
[[ $(wc -l <restarts) == 5 && $(realpath "$root/current") == "$first" ]]

# Simulate an abrupt stop just after switching, then a run without GitHub access.
abandoned=$(mktemp -d "$(realpath "$root")/release.XXXXXXXX")
mkdir "$abandoned/api"
ln -sT "$abandoned" "$root/staged"
ln -sT "$first" "$root/pending"
ln -sfnT "$abandoned/api" "$root/current"
if bin/sync.sh --check >log 2>&1; then exit 1; fi
[[ -L $root/pending && $(wc -l <restarts) == 5 ]]
mv web offline
if bin/sync.sh >log 2>&1; then exit 1; fi
mv offline web
[[ ! -L $root/pending && $(tail -1 restarts) == "$first" && $(wc -l <restarts) == 6 ]]
[[ ! -e $abandoned && ! -L $root/staged ]]
[[ $(realpath "$root/current") == "$first" && $(realpath "$root/previous") == "$HOME/bootstrap" ]]

# No switch at all if the next receipt cannot be staged.
mkdir "$root/verified.next"
git -C api commit -q --allow-empty -m update
if bin/sync.sh >log 2>&1; then exit 1; fi
rmdir "$root/verified.next"
[[ $(realpath "$root/current") == "$first" && $(realpath "$root/previous") == "$HOME/bootstrap" ]]
[[ $(wc -l <restarts) == 6 ]]
for n in 1 2; do
  touch "api/new$n"
  commit api update
  before=$(realpath "$root/current")
  bin/sync.sh
  [[ $(realpath "$root/previous") == "$before" && $(realpath "$root/current") != "$before" ]]
done
[[ $(wc -l <restarts) == 8 && ! -d $first && -d bootstrap ]]
[[ $(find -H "$root" -maxdepth 1 -type d -name 'release.*' | wc -l) == 2 ]]

# A recorded check releases a contract change. A dry run keeps the record, and the switch uses it up.
before=$(realpath "$root/current")
from=$(git -C api rev-parse HEAD:docs/api/contract.ts)
echo checked >api/docs/api/contract.ts
cp api/docs/api/contract.ts web/src/lib/api/
commit api checked
commit web checked
to=$(git -C api rev-parse HEAD:docs/api/contract.ts)
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q "contract changes need a compatibility check, from $from to $to" log
printf '%s %s\n' "$from" "$to" >"$root/contract-checked"
bin/sync.sh --check
[[ -f $root/contract-checked && $(realpath "$root/current") == "$before" ]]
# A failed switch goes back and keeps the record for the retry.
echo "$before" >fail-live
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q Restoring log
[[ -f $root/contract-checked && $(realpath "$root/current") == "$before" ]]
[[ ! -L $root/pending && ! -L $root/staged ]]
rm fail-live "$root/failed"
# The record is used up as soon as the live check passes. A run stopped before it keeps the
# old build for rollback goes back, and needs a new record.
cat >bin/mv <<'SH'
#!/bin/bash
[[ ! -f $HOME/fail-mv || $* != "-Tf pending previous" ]] || exit 1
exec /usr/bin/mv "$@"
SH
chmod +x bin/mv
touch fail-mv
if bin/sync.sh >log 2>&1; then exit 1; fi
rm fail-mv bin/mv
[[ ! -e $root/contract-checked && $(realpath "$root/current") == "$before" && ! -L $root/pending ]]
rm "$root/failed"
printf '%s %s\n' "$from" "$to" >"$root/contract-checked"
# A run stopped after the switch has already used up the record.
rm "$root/verified"
mkdir -p "$root/verified/blocked"
if bin/sync.sh >log 2>&1; then exit 1; fi
[[ ! -e $root/contract-checked && $(realpath "$root/current") != "$before" ]]
rm -r "$root/verified"
bin/sync.sh
[[ -f $root/verified && ! -e $root/failed ]]
[[ $(wc -l <restarts) == 13 ]]
# A run that only rechecks web removes a record too.
touch web/later
commit web later
echo stray >"$root/contract-checked"
bin/sync.sh
[[ ! -e $root/contract-checked && $(wc -l <restarts) == 13 ]]
echo 'Passed CI, contract, migration, build, moving main, dry run, rollback, recovery, retry and retention checks.'
