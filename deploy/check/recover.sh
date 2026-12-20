#!/bin/bash
set -euo pipefail
umask 022
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin LC_ALL=C
fail() { echo "recover: $*" >&2; exit 1; }
[[ $EUID == 0 && -f /run/.containerenv && $(hostname) == box ]] || fail 'run as the box owner inside the rehearsal box'
cd /checkout/apps/api

if [[ $# == 2 && $1 == export || $# == 3 && $1 == restore && $3 =~ ^recover_[a-z0-9]{1,24}$ ]]; then
  [[ $2 =~ ^[a-z0-9]{1,24}$ ]] || fail 'invalid backup name'
else
  fail 'use recover.sh export NAME or recover.sh restore NAME recover_ID'
fi

pg() { runuser -u postgres -- env -i PATH="$PATH" PGHOST=/run/postgresql PGPORT=5432 "$@"; }
sql() { pg psql -XqAt -v ON_ERROR_STOP=1 -d "$@"; }
check_database() {
  local identity
  identity=$(sql "$1" -c "SELECT current_database(), current_user, current_setting('data_directory'), inet_server_addr() IS NULL")
  [[ $identity == "$1|postgres|/srv/pgdata|t" ]] || fail 'wrong database or cluster'
  echo "$identity"
}

root=/srv/recovery
backup=$root/backup_$2
checksums() { (cd "$backup" && sha256sum archive epoch migrations records); }
migrations=$(sha256sum drizzle/*/migration.sql)
check_database postgres

if [[ $1 == export ]]; then
  check_database rehearsal
  mkdir -p "$root"
  mkdir -m 700 "$backup"
  chown postgres "$backup"
  sql rehearsal -v archive="$backup/archive" -v epoch="$backup/epoch" -v migrations="$backup/migrations" >"$backup/records" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
SELECT floor(extract(epoch FROM transaction_timestamp()))::bigint \g :epoch
\setenv SNAPSHOT :snapshot
\setenv ARCHIVE :archive
\! pg_dump -Fc -Z0 --no-owner --no-acl --snapshot="$SNAPSHOT" -f "$ARCHIVE" rehearsal
\if :SHELL_ERROR
  DO $$ BEGIN RAISE EXCEPTION 'pg_dump failed'; END $$;
\endif
\i /checkout/deploy/check/recovery.sql
COMMIT;
SQL
  chown root "$backup"
  [[ $(cat "$backup/migrations") == "$migrations" ]] || fail 'source migrations differ from this checkout'
  checksums >"$backup/checksums.tmp"
  mv "$backup/checksums.tmp" "$backup/checksums"
  date -u -d "@$(cat "$backup/epoch")" '+Exported at %FT%TZ'
  stat -c 'Archive bytes %s' "$backup/archive"
  cat "$backup/checksums" "$backup/records"
  exit 0
fi

db=$3
dir=$root/$db
[[ -f $backup/checksums ]] || fail 'missing or incomplete backup'
actual=$(checksums)
[[ $actual == "$(cat "$backup/checksums")" ]] || fail 'damaged backup'
[[ $(cat "$backup/migrations") == "$migrations" ]] || fail 'incompatible migrations'
epoch=$(cat "$backup/epoch")
[[ $epoch =~ ^[0-9]{10}$ && $epoch -le $EPOCHSECONDS ]] || fail 'invalid export time'
echo "Backup age $((EPOCHSECONDS - epoch)) seconds"
listeners=$(ss -H -ltn 'sport = :3000')
[[ -z $listeners ]] || fail 'stop the site first'
mkdir "$dir"
chown postgres "$dir"
pg createdb -T template0 -E UTF8 --locale=C.UTF-8 "$db"
check_database "$db"
pg pg_restore --exit-on-error --no-owner --no-acl -d "$db" <"$backup/archive"

sql "$db" -v migrations="$dir/migrations" -f /checkout/deploy/check/recovery.sql >"$dir/records"
cmp -s "$backup/migrations" "$dir/migrations" || fail 'restored migrations differ'
diff -u "$backup/records" "$dir/records" || fail 'restored records differ'
cat "$dir/records"
sql "$db" <<'SQL'
BEGIN;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rehearsal;
REVOKE SELECT ON import_run FROM rehearsal;
GRANT SELECT(search_revision, published_at), UPDATE(published_at) ON import_run TO rehearsal;
GRANT INSERT, UPDATE(published_revision, generation) ON search_publication TO rehearsal;
GRANT INSERT ON shop_click TO rehearsal;
COMMIT;
ANALYZE;
SQL

install -d -m 700 -o rehearsal "$dir/search"
snapshot=$dir/search/db.bin
socket=$dir/search/db.sock
url="postgresql:///$db?host=/run/postgresql"
binary=/checkout/apps/api/searchd/target/release/lcb-search
app() { runuser -u rehearsal -- env -i PATH="$PATH" USER=rehearsal DATABASE_URL="$url" "$@"; }
wait_for() {
  local deadline=$((SECONDS + 10))
  while (( SECONDS < deadline )); do
    "$@" && return 0
    sleep 0.1
  done
  return 1
}
echo "Building search for $db"
app node --import tsx src/tools/searchd-snapshot.ts --out "$snapshot"
search=lcb-search-$db
site=lcb-site-$db
systemd-run --quiet --collect --unit="$search" --uid=rehearsal \
  "$binary" serve --snapshot "$snapshot" --socket "$socket" --threads 2
trap 'systemctl stop "$search"' EXIT
wait_for test -S "$socket" || fail "$search did not create its socket"
app env LCB_SEARCH_SOCKET="$socket" LCB_SEARCH_SNAPSHOT="$snapshot" \
  node --import tsx src/db/publish-search.ts --out "$snapshot" --socket "$socket"
generation=$(sql "$db" -c 'SELECT generation FROM search_publication WHERE revision = published_revision')
file=$(app "$binary" check --snapshot "$snapshot" | node -p "JSON.parse(require('fs').readFileSync(0)).generation")
[[ $file == "$generation" && $file =~ ^[0-9a-f]{64}$ ]] || fail 'unconfirmed snapshot'

echo "Verified generation $generation"
next=$(node -p 'require.resolve("next/dist/bin/next")')
systemd-run --quiet --collect --unit="$site" --uid=rehearsal --working-directory=/checkout/apps/api \
  -p StandardOutput=append:"$dir/web.log" -p StandardError=append:"$dir/web.log" \
  -E NODE_ENV=production -E LCB_DB_IDLE_CONNECTIONS=keep -E LCB_SEARCH_FALLBACK=off -E LCB_SEARCH_SOCKET="$socket" -E DATABASE_URL="$url" \
  /usr/local/bin/node "$next" start -p 3000 -H 127.0.0.1
trap 'systemctl stop "$site" "$search"' EXIT
wait_for curl -qfs --noproxy '*' --max-time 5 -o "$dir/health" http://127.0.0.1:3000/api/health ||
  fail "$site did not complete a health request"
pid=$(systemctl show "$site" -p MainPID --value)
[[ $(app ss -H -ltnp 'sport = :3000') == *"pid=$pid,"* ]] || fail 'another service answered'
node -e 'const h = JSON.parse(require("fs").readFileSync(0))
  if (!h.ok || h.searches !== "daemon") process.exit(1)' <"$dir/health" ||
  fail "$site did not confirm daemon search"
trap - EXIT
echo "Check the shop visit on $db at http://127.0.0.1:3000 with generation $generation"
