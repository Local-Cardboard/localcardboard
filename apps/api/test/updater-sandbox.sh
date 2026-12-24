# Sourced by proofs/updater-alerts.sh and counterexamples/updater-alerts.sh. Builds the sandbox of
# deploy/dev/test-sync.sh, which has no network, database or user services, then gives it:
# - a drizzle folder with real migration folders, and a list of applied migrations that the
#   repo's and Drizzle's own code reads and extends (updater-history.ts),
# - two releases, R0 behind R1, both with the drizzle tree F. The real sync.sh released R1,
# - the shell blocks of docs/agents/local-dev.md, run as an operator would.
# shellcheck shell=bash
tests=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(cd "$tests/../../.." && pwd -P)
guide=$repo/docs/agents/local-dev.md
history=${UPDATER_HISTORY:-$tests/updater-history.ts}
real_node=$(command -v node)
# Everything in the test before its first part only sets the sandbox up.
# shellcheck disable=SC1090
source <(sed -e "s|^here=.*|here=$repo/deploy/dev|" -e '/^if runs recovery; then$/,$d' "$repo/deploy/dev/test-sync.sh") all

cat >bin/node <<SH
#!/bin/bash
case "\$*" in
  *src/tools/dev-drift.ts*) exec "$real_node" "$history" drift ;;
  *src/db/migrate.ts*) exec "$real_node" "$history" migrate ;;
esac
exit 97
SH
cat >bin/bun <<'SH'
#!/bin/bash
[[ $* == 'install --frozen-lockfile' ]] || exit 1
touch "$(git rev-parse --show-toplevel)/installed"
SH

# The guide's rollback swaps two links with mv --exchange. The dev machine's mv has it, CI's (coreutils
# 9.4) doesn't, so there this one swaps them in three steps.
if ! mv --help | grep -q -- --exchange; then
  cat >bin/mv <<'SH'
#!/bin/bash
PATH=${PATH//"$HOME/bin:"/}
[[ "$1 $2" == '-T --exchange' ]] || exec mv "$@"
mv -T "$3" "$3.swap" && mv -T "$4" "$3" && mv -T "$3.swap" "$4"
SH
  chmod +x bin/mv
fi

migration() { mkdir -p "api/apps/api/drizzle/$1"; echo "${2:-create $1}" >"api/apps/api/drizzle/$1/migration.sql"; }
backend() { echo "$1" >api/apps/api/src/endpoint.ts; commit "$1"; }
tree() { git -C api rev-parse "${1:-HEAD}:apps/api/drizzle"; }
db_migrate() { (cd "${1:-api/apps/api}" && node src/db/migrate.ts); }
applied() { jq -r 'map(.name | sub("^[0-9]+_"; "")) | join(",")' "$HOME/history"; }
record() { printf '%s %s\n' "$1" "$2" >"$root/migration-checked"; }
sync() { local status=0; bin/sync.sh >log 2>&1 || status=$?; return "$status"; }
# The guide's own block after a bold label, with an answer for each of its questions.
block() { sed -n "/^\*\*$1/,/^)\$/p" "$guide" | sed -n '/^(/,/^)/p'; }
guide() { local label=$1; shift; printf '%s\n' "$@" | bash -c "$(block "$label")"; }
# Stops the script, so a case that no longer reaches its state can't pass for a broken law.
must() { "$@" || { echo "The case needs: $*" >&2; [[ ! -f log ]] || cat log >&2; exit 1; }; }

mkdir -p api/apps/api api/deploy/dev "$root/bin"
git -C api mv src drizzle apps/api/
git -C api rm -qf apps/api/drizzle/schema
migration 20260101000000_a
# As the real script does, cleaning up before anything was launched succeeds.
sed -i '/^if \[\[ $1 == cleanup \]\]; then$/a\  [[ -e $HOME/disposable ]] || exit 0' api/apps/api/src/tools/lcb-verify.sh
# Runs only where a case turns the search daemon on.
printf '#!/bin/bash\n' >api/deploy/dev/search.sh
chmod +x api/deploy/dev/search.sh
backend R0
mkdir "$HOME/dev-storage/release.00000000"
cp -R api "$HOME/dev-storage/release.00000000/"
R0=$HOME/dev-storage/release.00000000/api/apps/api
mkdir "$R0/.next"
echo built >"$R0/.next/BUILD_ID"
echo "built $(git -C api rev-parse HEAD) hash" >"$R0/.next/lcb-dev-build"
ln -sfnT "$R0" "$root/current"
echo "$R0" >running
ln -s "$HOME"/bin/{check,sync}.sh "$root/bin/"
db_migrate >/dev/null
F=$(tree)
backend R1
must sync
R1=$(realpath -e "$root/current")

name() {
  case $1 in
    "$R0") echo R0 ;;
    "$R1") echo R1 ;;
    '') echo none ;;
    *) if [[ -d $1 ]]; then git -C "$1" log -1 --format=%s; else echo gone; fi ;;
  esac
}
link() { name "$(readlink "$root/$1" || true)"; }
running() { name "$(cat running)"; }
held() { if [[ -f $root/failed ]]; then git -C api log -1 --format=%s "$(cut -c1-40 "$root/failed")"; else echo none; fi; }
has() { if [[ -e $root/$1 ]]; then echo yes; else echo no; fi; }

# Later cases start from here again, in the same place, as the links and Git settings are absolute.
trap 'rm -rf -- "$sandbox" "$sandbox".*' EXIT
keep() { cp -a "$sandbox" "$sandbox.$1"; }
restore() { cd /; rm -rf -- "$sandbox"; cp -a "$sandbox.$1" "$sandbox"; cd "$sandbox"; }
keep start
