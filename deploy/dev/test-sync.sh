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
if [[ $1 == run && $2 == build ]]; then
  if [[ -f $HOME/fail-build ]]; then echo 'build failed'; exit 1; fi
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
  if [[ -f $HOME/stale ]]; then sha=older; fi
fi
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"completed","conclusion":"%s"}]}' "$sha" "${CI_RESULT:-success}"
SH
cat >bin/systemctl <<'SH'
#!/bin/bash
case $* in
  *MainPID*) echo 123 ;;
  *WorkingDirectory*) echo "$root/current" ;;
  *restart*) realpath "$root/current" >> "$HOME/restarts" ;;
  *) exit 1 ;;
esac
SH
cat >bin/readlink <<'SH'
#!/bin/bash
if [[ $* == *"/proc/123/cwd" ]]; then realpath "$root/current"; else /usr/bin/readlink "$@"; fi
SH
cat >bin/check.sh <<'SH'
#!/bin/bash
[[ ! -f $HOME/fail-live || $(realpath "$root/current") == "$HOME/bootstrap" ]]
SH
cat >bin/curl <<'SH'
#!/bin/bash
echo '{"ok":true}'
SH
for name in node bun; do ln -s /usr/bin/true "bin/$name"; done
chmod +x bin/{systemctl,readlink,curl,check.sh,gh}
: >restarts
refuse() {
  if bin/sync.sh >log 2>&1; then cat log; echo "Expected failure for $1"; exit 1; fi
  grep -q "$1" log || { cat log; exit 1; }
  [[ $(realpath "$root/current") == "$HOME/bootstrap" ]]
}

for reason in red stale; do
  touch "$reason"
  refuse 'no successful main CI run for web'
  rm "$reason"
done
CI_RESULT=failure refuse 'no successful main CI run for api'
echo different >web/src/lib/api/contract.ts
commit web incompatible
refuse 'contracts differ'
cp api/docs/api/contract.ts web/src/lib/api/
commit web match
echo changed >api/drizzle/schema
commit api migration
refuse 'database changes'
echo schema >api/drizzle/schema
commit api restored
touch fail-build
refuse 'build failed'
rm fail-build
touch move
refuse 'main moved'
rm move
bin/sync.sh --check
[[ ! -s restarts && ! -e $root/verified ]]
touch fail-live
refuse 'Restoring'
[[ $(wc -l <restarts) == 2 && $(tail -1 restarts) == "$HOME/bootstrap" && ! -e $root/verified ]]
rm fail-live
bin/sync.sh
first=$(realpath "$root/current")
[[ $first != "$HOME/bootstrap" && $(realpath "$root/previous") == "$HOME/bootstrap" ]]
bin/sync.sh
touch web/new
commit web update
bin/sync.sh
[[ $(wc -l <restarts) == 3 && $(realpath "$root/current") == "$first" ]]
for n in 1 2; do
  touch "api/new$n"
  commit api update
  before=$(realpath "$root/current")
  bin/sync.sh
  [[ $(realpath "$root/previous") == "$before" && $(realpath "$root/current") != "$before" ]]
done
[[ $(wc -l <restarts) == 5 && ! -d $first && -d bootstrap ]]
[[ $(find "$root" -maxdepth 1 -type d -name 'release.*' | wc -l) == 2 ]]
echo 'Passed CI, contract, migration, build, moving main, dry run, rollback, repeat and retention checks.'
