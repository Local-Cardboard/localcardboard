#!/bin/bash
set -euo pipefail
cd /checkout
recover=deploy/check/recover.sh
root=/srv/recovery
good=$root/backup_test
bad=$root/backup_bad
pg() { runuser -u postgres -- env -i PATH=/usr/bin:/bin PGHOST=/run/postgresql PGPORT=5432 "$@"; }
sql() { pg psql -XqAt -v ON_ERROR_STOP=1 -d "$@"; }
seal() { (cd "$bad" && sha256sum archive epoch migrations records >checksums); }
reject() {
  if "$recover" restore "$1" "$2"; then
    echo "Unexpected success with $1 and $2" >&2
    exit 1
  fi
  [[ -z $(ss -H -ltn 'sport = :3000') ]]
  echo "Refused $1 on $2"
}

"$recover" export test
if runuser -u postgres -- test -w "$good"; then
  echo 'The database account can still change the completed backup' >&2
  exit 1
fi
if runuser -u rehearsal -- "$recover" export denied; then exit 1; fi
if "$recover" export test; then exit 1; fi
reject test rehearsal
reject test 'recover_wrong?host=elsewhere'
pg createdb recover_taken
sql recover_taken -c 'CREATE TABLE sentinel AS SELECT 7 AS value'
reject test recover_taken
[[ $(sql recover_taken -c 'SELECT value FROM sentinel') == 7 ]]
mkdir -p "$root/recover_stale/search"
echo stale >"$root/recover_stale/search/db.bin"
reject test recover_stale
grep -x stale "$root/recover_stale/search/db.bin"

mkdir -m 700 "$bad"
cp "$good"/{epoch,migrations,records} "$bad/"
reject bad recover_incomplete
cp "$good/checksums" "$bad/"
reject bad recover_missing
head -c 1024 "$good/archive" >"$bad/archive"
reject bad recover_truncated
seal
reject bad recover_failed
[[ $(sql recover_failed -c 'SELECT current_database()') == recover_failed ]]
pg pg_dump -Fc --schema-only rehearsal >"$bad/archive"
seal
reject bad recover_unmigrated
[[ -s $root/recover_unmigrated/records && ! -s $root/recover_unmigrated/migrations ]]
echo incompatible >>"$bad/migrations"
seal
reject bad recover_incompatible
[[ $(sql postgres -c "SELECT count(*) FROM pg_database WHERE datname IN
  ('recover_incomplete','recover_missing','recover_truncated','recover_incompatible','recover_stale')") == 0 ]]

cp "$good/migrations" "$bad/"
ln -f "$good/archive" "$bad/archive"
sed -i "/^stock_line|/s/[a-f0-9]\{64\}$/$(printf '%064d' 0)/" "$bad/records"
seal
reject bad recover_substitute
cmp "$good/records" "$root/recover_substitute/records"

for ordering in C unicode; do
  sql recover_substitute -v ordering="$ordering" -v migrations=/dev/null >"$root/$ordering.records" <<'SQL'
BEGIN;
ALTER TABLE stock_arrival ALTER COLUMN source TYPE text COLLATE :"ordering";
INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
SELECT (SELECT min(id) FROM shop), label, '2026-12-01 00:00:00+00', 'fixture'
FROM (VALUES ('Zed'), ('aaa')) AS labels(label)
ON CONFLICT DO NOTHING;
\i deploy/check/recovery.sql
ROLLBACK;
SQL
done
diff -u "$root/C.records" "$root/unicode.records"

setsid "$recover" restore test recover_partial &
attempt=$!
for _ in {1..300}; do
  copying=$(sql postgres -c "SELECT count(*) FROM pg_stat_progress_copy WHERE datname='recover_partial'")
  [[ $copying == 0 ]] || break
  sleep 0.1
done
[[ $copying != 0 ]]
kill -TERM -- "-$attempt"
if wait "$attempt"; then exit 1; fi
reject test recover_partial
[[ $(sql recover_partial -c 'SELECT current_database()') == recover_partial ]]

(
  cat >"$root/incomplete-transfer" <<'CURL'
#!/bin/sh
/usr/bin/curl "$@" && exit 18
CURL
  chmod 755 "$root/incomplete-transfer"
  ln -sT "$root/incomplete-transfer" /usr/local/bin/curl
  trap 'rm /usr/local/bin/curl' EXIT
  reject test recover_transport
  node -e 'const h = JSON.parse(require("fs").readFileSync(0))
    if (!h.ok || h.searches !== "daemon") process.exit(1)' <"$root/recover_transport/health"
  if systemctl is-active --quiet lcb-site-recover_transport lcb-search-recover_transport; then exit 1; fi
)

export PGDATABASE=rehearsal PGPORT=1 DATABASE_URL=postgresql:///rehearsal
export LCB_SEARCH_SNAPSHOT=$root/recover_stale/search/db.bin LCB_SEARCH_SOCKET=$root/recover_stale/search/db.sock
export http_proxy=http://127.0.0.1:1 no_proxy=''
"$recover" restore test recover_retry
grep -x stale "$LCB_SEARCH_SNAPSHOT"
install -d -m 700 -o postgres "$root/recheck"
sql rehearsal -v migrations="$root/recheck/migrations" \
  -c "SET TIME ZONE 'Asia/Kolkata'; SET DateStyle TO 'SQL, DMY'; SET bytea_output TO 'escape'" \
  -f deploy/check/recovery.sql >"$root/recheck/records"
diff -u "$good/records" "$root/recheck/records"
diff -u "$good/migrations" "$root/recheck/migrations"
(cd "$good" && sha256sum -c checksums)
echo 'The source and backup still match. Run the public client on recover_retry.'
