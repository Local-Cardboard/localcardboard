#!/usr/bin/env bash
set -euo pipefail

# Keep the same run and database across an API move. Run commands beside the API package.
CHECKOUT=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
FOLDER=$(printf %s "${CHECKOUT##*/}" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C tr -c '[:lower:][:digit:]' _)
NAME="${FOLDER:0:24}-$(printf %s "$CHECKOUT" | sha256sum | cut -c1-16)"
DB="lcb_verify_$NAME"
VERIFY_HOME="${LCB_VERIFY_HOME:-$HOME/lcb-verify}"
RUN_DIR="$VERIFY_HOME/$NAME"
OLD_DB="lcb_verify_$FOLDER"
OLD_DB="${OLD_DB:0:63}"
OLD_STATE="$VERIFY_HOME/$FOLDER/state"
EVIDENCE="$RUN_DIR/evidence"
STATE="$RUN_DIR/state"
SOURCE_DB="${LCB_VERIFY_SOURCE_DB:-localcardboard}"
KEPT_DB="lcb_verify_kept_$(printf %s "$SOURCE_DB" | sha256sum | cut -c1-16)"
export PGHOST="${PGHOST:-/var/run/postgresql}"
URL="postgresql:///$DB"
SOCKET="$RUN_DIR/search.sock"
SNAPSHOT="$RUN_DIR/search.lcb-snap.bin"

say() { printf '%s\n' "$*"; }
die() {
  say "lcb-verify: $*" >&2
  exit 1
}
state() { [ -f "$STATE" ] && sed -n "s/^$1=//p" "$STATE" || true; }
# Replaces the file in one move, so a stop here can't lose what it says about the copy.
set_state() {
  local new="$STATE.$$"
  mkdir -p "$RUN_DIR" &&
    { [ ! -f "$STATE" ] || sed "/^$1=/d" "$STATE"; } >"$new" &&
    say "$1=$2" >>"$new" && mv -f "$new" "$STATE"
}
db_exists() {
  local found
  found=$(psql -X -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$1'") ||
    die "couldn't ask Postgres whether $1 is there (psql's error is above)"
  [ "$found" = 1 ]
}

# OIDs are local to a Postgres cluster. Keep the cluster, database and owner
# together, even if launch stops before the copy is ready (MODE).
DB_ID_SQL="SELECT system_identifier || ':' || oid || ':' || datdba
  FROM pg_database, pg_control_system() WHERE datname = '$DB'"
in_postgres() { psql -X -qAt -v ON_ERROR_STOP=1 -d postgres "$@"; }
ownership_error() {
  die "can't verify ownership of $DB. Check PGHOST, PGPORT and $STATE. Leaving the database and run files in place"
}
valid_db_id() { [[ "$DB_ID" =~ ^[0-9]+:[0-9]+:[0-9]+$ ]]; }
check_ownership() {
  # Older runs have state but no DB_ID. A failed clone can leave an empty file.
  if [ -z "$DB_ID" ] && [ ! -s "$STATE" ]; then return 1; fi
  local saved="" server
  if [ -f "$STATE" ]; then
    saved=$(sed -n '/^DB_ID=/p' "$STATE") || ownership_error
  fi
  # The server that had the copy has none now: launch stopped before Postgres made it, or
  # cleanup after dropping it. A stopped launch can leave Postgres still making it.
  if [ -z "$DB_ID" ] && [[ "$saved" =~ ^DB_ID=([0-9]+):[0-9]+:([0-9]+)$ ]]; then
    server=$(in_postgres -c "SELECT CASE WHEN EXISTS (SELECT FROM pg_stat_activity
        WHERE state = 'active' AND query LIKE 'CREATE DATABASE \"$DB\"%')
      THEN 'busy' ELSE system_identifier || ':' || pg_roles.oid END
      FROM pg_control_system(), pg_roles WHERE rolname = current_user") || ownership_error
    [ "$server" != busy ] || die "Postgres is still making $DB. Try again when it's done"
    # Postgres may have finished it since the caller looked. Only its owner sees it being made.
    DB_ID=$(in_postgres -c "$DB_ID_SQL") || ownership_error
    [ -n "$DB_ID" ] || [ "$server" != "${BASH_REMATCH[1]}:${BASH_REMATCH[2]}" ] || return 1
  fi
  valid_db_id && [ "$saved" = "DB_ID=$DB_ID" ] || ownership_error
}
# One launch or cleanup at a time, or one could overwrite or remove the other's record of the
# copy. Waits a little for the programs of a launch that was just stopped. What outlives this
# script must close 9, or it would keep the lock.
lock_run() {
  exec 9<"$RUN_DIR"
  flock -w 5 9 || die "another launch or cleanup of $DB is running. Try again when it's done"
}
our_database() {
  DB_ID=$(in_postgres -c "$DB_ID_SQL") || ownership_error
  check_ownership
}
drop_database() {
  check_ownership || ownership_error
  # Recheck on the connection that drops it, after stopping processes or a failed dump.
  in_postgres -c "DO \$\$ BEGIN
    IF ($DB_ID_SQL) IS DISTINCT FROM '$DB_ID' THEN RAISE EXCEPTION 'database ownership changed'; END IF;
    END \$\$" -c "DROP DATABASE \"$DB\"" || die "couldn't drop $DB. Kept $RUN_DIR for recovery"
}
forget_database() { sed -i '/^DB_ID=/d' "$STATE"; }

need_launch() { our_database || die "no database $DB: run 'lcb-verify.sh launch' first"; }
in_db() { psql -X -d "$DB" -v ON_ERROR_STOP=1 -At "$@"; }
rows() {
  local count
  count=$(in_db -c "SELECT count(*) FROM $1") || die "couldn't count $1 in $DB (psql's error is above)"
  printf -v "$2" %s "$count"
}
rows_if_made() {
  local made
  made=$(in_db -c "SELECT to_regclass('$1') IS NOT NULL") ||
    die "couldn't count $1 in $DB (psql's error is above)"
  if [ "$made" = t ]; then rows "$1" "$2"; else printf -v "$2" %s "?"; fi
}
next_stem() {
  mkdir -p "$EVIDENCE"
  local last
  last=$(find "$EVIDENCE" -maxdepth 1 -type f -printf '%f\n' | sed -n 's/^\([0-9]\+\)-.*/\1/p' | sort -n | tail -1)
  printf '%s/%02d-%s' "$EVIDENCE" "$((10#${last:-0} + 1))" "$1"
}
stamp() {
  printf 'database: %s  commit: %s  at: %s\n' \
    "$DB" "$(git -C "$ROOT" rev-parse --short HEAD)" "$(date '+%Y-%m-%d %H:%M:%S %Z')"
}

runs_from_checkout() { [ -n "$1" ] && [ -d "/proc/$1" ] && [ "$(readlink "/proc/$1/cwd")" = "$ROOT" ]; }
web_alive() { runs_from_checkout "$(state WEB_PID)"; }
daemon_alive() { runs_from_checkout "$(state DAEMON_PID)"; }
uses_daemon() { [ "$(state SEARCH_VIA)" = daemon ]; }

# Sleeps in short steps first (50 ms -> 100 ms -> 200 ms) so quick startups and exits
# avoid full-second polling delays while keeping the same total timeout budget.
sleep_backoff() {
  local elapsed_ms=$1
  if [ "$elapsed_ms" -lt 500 ]; then
    sleep 0.05
    REPLY=50
  elif [ "$elapsed_ms" -lt 1500 ]; then
    sleep 0.1
    REPLY=100
  else
    sleep 0.2
    REPLY=200
  fi
}

# Starts a command in a session of its own, whose leader writes its PID before becoming
# the command, so cleanup can stop that whole process group and nothing else. Every
# output goes to the log: a copy of this script's stdout left open would keep a pipe
# reading it (`launch --web | tail`) waiting for as long as the command runs.
spawn() {
  local log=$1 pid_file="$RUN_DIR/spawn.pid"
  shift
  rm -f "$pid_file"
  (
    cd "$ROOT"
    PID_FILE="$pid_file" exec setsid nohup sh -c 'echo $$ >"$PID_FILE"; exec "$@"' sh "$@"
  ) >"$log" 2>&1 </dev/null 9<&- &
  local elapsed_ms=0
  until [ -s "$pid_file" ]; do
    sleep_backoff "$elapsed_ms"
    elapsed_ms=$((elapsed_ms + REPLY))
    [ "$elapsed_ms" -lt 10000 ] || die "couldn't start $(basename "$log" .log): see $log"
  done
  cat "$pid_file"
  rm -f "$pid_file"
}

stop_group() {
  kill -TERM -- "-$1" 2>/dev/null || true
  local elapsed_ms=0
  while pgrep -g "$1" >/dev/null && [ "$elapsed_ms" -lt 10000 ]; do
    sleep_backoff "$elapsed_ms"
    elapsed_ms=$((elapsed_ms + REPLY))
  done
  if pgrep -g "$1" >/dev/null; then
    kill -KILL -- "-$1" 2>/dev/null || true
  fi
}

app_env() {
  SERVED_BEFORE=""
  if uses_daemon; then
    local stats
    if stats=$(daemon_ask stats pid served 2>/dev/null); then
      read -r DAEMON_PID_BEFORE SERVED_BEFORE <<<"$stats"
      our_daemon "$DAEMON_PID_BEFORE" || die "leaving the other daemon alone"
    fi
    APP_ENV=(DATABASE_URL="$URL" LCB_SEARCH_SOCKET="$SOCKET" LCB_SEARCH_SNAPSHOT="$SNAPSHOT")
  else
    APP_ENV=(DATABASE_URL="$URL" LCB_SEARCH_SOCKET="" LCB_SEARCH_SNAPSHOT="")
  fi
  APP_ENV+=(LCB_SEARCH_STANDBY_SOCKET="" LCB_DB_IDLE_CONNECTIONS="" LCB_PHOTON_URL="")
}

daemon_ask() {
  node -e '
    const [path, op, ...fields] = process.argv.slice(1);
    const body = Buffer.from(JSON.stringify({ id: 1, op }));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    let got = Buffer.alloc(0);
    process.exitCode = 1;
    const socket = require("node:net").connect({ path });
    socket.setTimeout(2000, () => socket.destroy(new Error("no answer in 2 s")));
    socket.on("error", (error) => {
      console.error(error.code ?? error.message);
      process.exit(1);
    });
    socket.on("connect", () => socket.write(Buffer.concat([head, body])));
    socket.on("data", (chunk) => {
      got = Buffer.concat([got, chunk]);
      if (got.length < 4 || got.length < 4 + got.readUInt32LE(0)) return;
      const reply = JSON.parse(got.toString("utf8", 4, 4 + got.readUInt32LE(0)));
      if (!reply.ok) {
        console.error(reply.error);
        process.exit(1);
      }
      if (fields.includes("pid") && !Number.isSafeInteger(reply.pid)) process.exit(1);
      // Keep the PID for the ownership check even if the counter is unusable.
      if (reply.served != null && (!Number.isSafeInteger(reply.served) || reply.served < 0)) {
        reply.served = "invalid";
      }
      console.log(fields.map((field) => reply[field]).join(" "));
      process.exitCode = 0;
      socket.destroy();
    });' "$SOCKET" "$@"
}

daemon_activity() {
  local stats pid served
  [ -n "$SERVED_BEFORE" ] || return 1
  stats=$(daemon_ask stats pid served 2>/dev/null) || return 1
  read -r pid served <<<"$stats"
  [ -n "$served" ] || return 1
  # The first stats reply increments the counter just after reading it.
  if [ "$pid" != "$DAEMON_PID_BEFORE" ]; then
    say "PID changed between stats probes. Reply count unverified."
  elif [[ "$SERVED_BEFORE" = invalid || "$served" = invalid ]] || ((served <= SERVED_BEFORE)); then
    say "invalid reply counters. Reply count unverified."
  else
    say "reply count during this command was $((served - SERVED_BEFORE - 1)) (includes other traffic, busy replies and errors)"
  fi
}

# Pick the copy's OID and save its identity before Postgres makes it, so a launch stopped at
# any point can tell the copy is its own. Read the identity back on the connection that
# created it. A busy template waits up to five seconds per attempt before we fall back to
# pg_dump.
create_database() {
  local template=${1:-template1} error="$RUN_DIR/create.log" planned oid strategy=""
  local before=()
  if [ $# = 1 ] && [ "$CAN_CLONE" = t ]; then
    before+=(-c "SET file_copy_method = clone")
    strategy=" STRATEGY FILE_COPY"
  fi
  planned=$(in_postgres -c "SELECT concat_ws(':', system_identifier,
      16384 + floor(random() * (4294967296 - 16384))::bigint, pg_roles.oid)
    FROM pg_control_system(), pg_roles WHERE rolname = current_user") || die "couldn't ask Postgres which server this is (its error is above)"
  DB_ID=$planned
  valid_db_id || ownership_error
  oid=${planned#*:}
  oid=${oid%:*}
  set_state DB_ID "$planned" || ownership_error
  for _ in 1 2 3 4; do
    if DB_ID=$(in_postgres "${before[@]}" -c "CREATE DATABASE \"$DB\" TEMPLATE \"${template//\"/\"\"}\" OID $oid$strategy" -c "$DB_ID_SQL" 2>"$error"); then
      [ "$DB_ID" = "$planned" ] || ownership_error
      return 0
    fi
    if [ $# = 1 ] && [ "$template" = "$KEPT_DB" ] && grep -q 'does not exist' "$error"; then
      if DB_ID=$(in_postgres -c "$DB_ID_SQL") && [ -z "$DB_ID" ]; then forget_database; fi
      return 1
    fi
    if [ $# = 0 ] || ! grep -q 'is being accessed by other users' "$error"; then
      cat "$error" >&2
      # Unless Postgres made it before the error, there is nothing to keep a record of.
      if DB_ID=$(in_postgres -c "$DB_ID_SQL") && [ -z "$DB_ID" ]; then forget_database; fi
      die "couldn't create $DB from $template (Postgres's error is above)"
    fi
  done
  return 1
}

# Postgres can't copy a database that anyone is connected to, and the dev site always is to the
# card database. So a launch that had to dump it keeps a second copy, $KEPT_DB, which nobody
# connects to. Later launches copy that one, until the card database changes.
#
# Its comment is what it was made from: the card database's ID, and how many rows were ever
# written to each of its tables, read before the dump. The system's tables count too, so a
# migration shows, but not the planner's statistics, which autovacuum rewrites on its own. Losing
# the counts, as a crash does, moves one of the reset times. An idle connection can take ten
# seconds to report its last write. One in a transaction or a long statement doesn't report until
# that ends, so no copy is reused while another session has been in one for ten seconds. Together
# that hides a write for up to 20 seconds. Postgres shows a role only its own sessions' state,
# unless it may read all statistics, so another role's open transaction can hide one for longer.
#
# It takes Postgres 18, which can clone files. That needs a filesystem such as XFS or btrfs to
# take a tenth of a second and no space. On ext4 Postgres copies the files, in a few seconds.
CAN_CLONE=f
SOURCE_HELD=f
CLUSTER_ID=""
source_cluster() {
  CLUSTER_ID=$(in_postgres -c "SELECT system_identifier FROM pg_database, pg_control_system()
    WHERE datname = '$SOURCE_DB'") ||
    die "couldn't ask Postgres whether $SOURCE_DB is there (psql's error is above)"
  [ -n "$CLUSTER_ID" ] || return 1
  [[ "$CLUSTER_ID" =~ ^[0-9]+$ ]] ||
    die "couldn't verify which Postgres server holds $SOURCE_DB (got '$CLUSTER_ID')"
}
source_version() {
  local answer
  answer=$(in_postgres -d "$SOURCE_DB" -c "SELECT version, EXISTS (SELECT FROM pg_database
        WHERE datname = '$KEPT_DB' AND shobj_description(oid, 'pg_database') = version)
        AND NOT EXISTS (SELECT FROM pg_stat_activity
          WHERE datname = current_database() AND backend_type = 'client backend'
            AND state <> 'idle' AND least(xact_start, query_start) < now() - interval '10 seconds'),
      EXISTS (SELECT FROM pg_settings WHERE name = 'file_copy_method' AND 'clone' = ANY (enumvals)),
      EXISTS (SELECT FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND (application_name = 'localcardboard-health'
            OR (backend_type = 'client backend' AND backend_start < now() - interval '10 seconds')))
    FROM (SELECT concat_ws(' ', max(datid), max(d.stats_reset), max(w.stats_reset), md5(string_agg(
          concat_ws(' ', relid, n_tup_ins, n_tup_upd, n_tup_del), ',' ORDER BY relid))) AS version
      FROM pg_stat_all_tables, pg_stat_wal w, pg_stat_database d
      WHERE datname = current_database()
        AND relid NOT IN (SELECT unnest(ARRAY[oid, reltoastrelid]) FROM pg_class WHERE relisshared
          OR relname IN ('pg_statistic', 'pg_statistic_ext_data'))) source") ||
    die "couldn't ask Postgres whether $SOURCE_DB has changed (psql's error is above)"
  IFS='|' read -r SOURCE_VERSION KEPT CAN_CLONE SOURCE_HELD <<<"$answer"
}
# One launch at a time copies the card database, so the ones that waited for a dump can use it.
# Kept under /tmp (not $VERIFY_HOME or $TMPDIR) and named for the Postgres cluster's system ID,
# so checkouts with different LCB_VERIFY_HOME or PGHOST settings on the same server share one lock.
lock_source() {
  local dir="${LCB_VERIFY_LOCKS:-/tmp/localcardboard-verify-locks-$(id -u)}"
  if [ ! -e "$dir" ]; then (umask 077 && mkdir -p "$dir"); fi
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] ||
    die "won't use lock folder $dir: expected a folder owned by $(id -un)"
  exec 8>"$dir/$CLUSTER_ID-$KEPT_DB.lock"
  flock -n 8 && return
  say "waiting for another launch to finish copying $SOURCE_DB"
  flock 8
}
unlock_source() { exec 8>&-; }
keep_copy() {
  [ "$CAN_CLONE" = t ] || return 0
  # The comment comes last, so a copy cut short never matches. Not keeping one only costs time.
  in_postgres -c "DROP DATABASE IF EXISTS \"$KEPT_DB\"" -c "SET file_copy_method = clone" \
    -c "CREATE DATABASE \"$KEPT_DB\" TEMPLATE \"$DB\" STRATEGY FILE_COPY" \
    -c "COMMENT ON DATABASE \"$KEPT_DB\" IS '$SOURCE_VERSION'" 2>"$RUN_DIR/keep.log" ||
    say "couldn't keep a copy for the next launch, which will be slow too: see $RUN_DIR/keep.log"
}

check_socket_path() {
  local LC_ALL=C
  [ "${#SOCKET}" -le 107 ] ||
    die "the daemon socket path is ${#SOCKET} bytes, over Linux's 107-byte limit. Set a shorter LCB_VERIFY_HOME before launch"
}

launch() {
  local mode=clone web=0 daemon=0 dumped=0
  for arg in "$@"; do
    case "$arg" in
    --empty) mode=empty ;;
    --fresh) mode=fresh ;;
    --web) web=1 ;;
    --daemon) daemon=1 ;;
    *) die "launch takes --empty, --fresh, --daemon and --web, not $arg" ;;
    esac
  done
  if [ "$daemon" = 1 ]; then check_socket_path; fi
  mkdir -p "$EVIDENCE"
  lock_run
  if our_database; then
    say "database $DB is already there; kept as it is ('cleanup' first for a new one)"
  elif [ -s "$STATE" ]; then
    die "no database $DB, but an earlier run left its state: run 'cleanup', then 'launch'"
  else
    if [ "$mode" = clone ]; then
      source_cluster ||
        die "no database $SOURCE_DB to copy: use --fresh (downloads the card data) or --empty"
      lock_source
      source_version
      if [ "$KEPT" = t ] && create_database "$KEPT_DB"; then
        say "copied $SOURCE_DB to $DB (from $KEPT_DB, as $SOURCE_DB hasn't changed since that was made)"
      elif [ "$SOURCE_HELD" != t ] && create_database "$SOURCE_DB"; then
        say "copied $SOURCE_DB to $DB"
      else
        say "$SOURCE_DB is in use, so launch copies it with pg_dump (1 to 1.5 minutes). Connected to it:"
        psql -X -d postgres -At -c "SELECT pid, backend_start::timestamp(0), application_name
          FROM pg_stat_activity WHERE datname = '$SOURCE_DB' ORDER BY backend_start" |
          while IFS='|' read -r pid since client; do
            say "  pid $pid  ${client:-(no name)}  since $since"
          done
        create_database
        # The new database gets its extensions from template1, owned by postgres, so the
        # dump leaves out what only their owner may write: their comments and PostGIS's
        # spatial_ref_sys rows, which template1 has already.
        if ! pg_dump --no-comments --exclude-table-data=public.spatial_ref_sys -d "$SOURCE_DB" |
          psql -X -q -d "$DB" -v ON_ERROR_STOP=1 >/dev/null; then
          drop_database
          forget_database
          die "pg_dump couldn't copy $SOURCE_DB (its error is above); dropped the unfinished $DB"
        fi
        dumped=1
        say "copied $SOURCE_DB to $DB with pg_dump (the source was in use)"
      fi
    else
      create_database
      say "created the empty database $DB"
    fi
    psql -X -q -d "$DB" -c "COMMENT ON DATABASE \"$DB\" IS 'development'"
    set_state MODE "$mode"
    if [ "$dumped" = 1 ]; then keep_copy; fi
    if [ "$mode" = clone ]; then unlock_source; fi
  fi
  if ! check_migrations launch >"$RUN_DIR/migrations.log"; then
    cat "$RUN_DIR/migrations.log" >&2
    die "launch stopped before db:migrate: $DB's migrations differ from this checkout's (above)"
  fi
  (cd "$ROOT" && DATABASE_URL="$URL" npm run -s db:migrate) >"$RUN_DIR/migrate.log" 2>&1 ||
    die "db:migrate failed: see $RUN_DIR/migrate.log"
  unset LCB_SEARCH_SOCKET LCB_SEARCH_SNAPSHOT LCB_SEARCH_STANDBY_SOCKET
  local shops=- printings=-
  if [ "$mode" != clone ]; then rows shop shops; fi
  if [ "$shops" = 0 ]; then
    (cd "$ROOT" && DATABASE_URL="$URL" npm run -s import:shops) >"$RUN_DIR/seed.log" 2>&1 ||
      die "import:shops failed: see $RUN_DIR/seed.log"
  fi
  if [ "$mode" = fresh ]; then
    # FILL holds the steps still to run, so a launch that stopped partway goes on from there.
    local fill step
    fill=$(state FILL)
    rows card_printing printings
    if [ "$printings" = 0 ]; then fill="import:scryfall import:prices import:tags dev-stock"; fi
    while [ -n "$fill" ]; do
      set_state FILL "$fill"
      step=${fill%% *}
      say "running $step"
      (cd "$ROOT" && DATABASE_URL="$URL" npm run -s "$step") >>"$RUN_DIR/seed.log" 2>&1 ||
        die "$step failed: see $RUN_DIR/seed.log. Then 'launch --fresh' goes on from there"
      fill=${fill#"$step"}
      fill=${fill# }
    done
    set_state FILL ""
  fi
  set_state HEAD "$(git -C "$ROOT" rev-parse HEAD)"
  if [ "$daemon" = 1 ]; then start_daemon; fi
  if [ "$web" = 1 ]; then start_web; fi
  doctor
}

start_web() {
  if web_alive; then
    say "$(state WEB_MODE) site already running at http://127.0.0.1:$(state WEB_PORT)"
    return
  fi
  start_site dev
}

free_port() {
  node -e '
    const net = require("node:net");
    const [preferred, ...tried] = process.argv.slice(1).map(Number);
    const ports = [preferred, ...Array.from({ length: 100 }, (_, i) => 3100 + i)]
      .filter(p => p && !tried.includes(p));
    const tryNext = () => {
      const p = ports.shift();
      if (p === undefined) { console.error("no free port in 3100-3199"); process.exit(1); }
      const s = net.createServer();
      s.once("error", tryNext);
      s.listen(p, "127.0.0.1", () => s.close(() => console.log(p)));
    };
    tryNext();' "$@"
}

NEXT_CMD=()
resolve_next() {
  if [ -x "$CHECKOUT/node_modules/.bin/next" ]; then
    NEXT_CMD=("$CHECKOUT/node_modules/.bin/next")
  else
    NEXT_CMD=(npx next)
  fi
}

start_site() {
  command -v ss >/dev/null || die "checking the site's port needs ss from iproute2"
  local mode=$1 pair setting_names=()
  shift
  for pair in "$@"; do setting_names+=("${pair%%=*}"); done
  local next=dev
  [ "$mode" = dev ] || next=start
  app_env
  resolve_next
  set_state WEB_MODE "$mode"
  set_state WEB_SETTING_NAMES "${setting_names[*]}"
  if [[ " ${setting_names[*]} " == *" LCB_SEARCH_SOCKET "* ]]; then
    set_state WEB_SEARCH "the LCB_SEARCH_SOCKET it was given"
  else
    set_state WEB_SEARCH "$(uses_daemon && echo daemon || echo postgres)"
  fi
  local port old_port tried=()
  old_port=$(state WEB_PORT)
  while :; do
    port=$(free_port "$old_port" "${tried[@]}")
    [ -z "$old_port" ] || [ "$port" = "$old_port" ] || say "port $old_port is taken, so the site moves to $port"
    set_state WEB_PID "$(spawn "$RUN_DIR/web.log" env "${APP_ENV[@]}" "$@" "${NEXT_CMD[@]}" "$next" -H 127.0.0.1 -p "$port")"
    set_state WEB_PORT "$port"
    site_answers "$port" 120 && break
    if web_alive || ! grep -q EADDRINUSE "$RUN_DIR/web.log"; then
      die "the $mode site didn't answer on port $port: see $RUN_DIR/web.log"
    fi
    tried+=("$port")
    old_port=$port
  done
  say "$mode site ready at http://127.0.0.1:$port"
  [ ${#setting_names[@]} -eq 0 ] || say "           with ${setting_names[*]} set for this start only"
}

build_inputs() {
  local input inputs=(src)
  if [[ $ROOT != "$CHECKOUT" ]]; then inputs+=("$CHECKOUT/package.json" "$CHECKOUT/bun.lock"); fi
  for input in data/hidden-tags.json data/land-lists.json next.config.ts tsconfig.json package.json bun.lock; do
    [ ! -e "$ROOT/$input" ] || inputs+=("$input")
  done
  (cd "$ROOT" && find "${inputs[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum) |
    sha256sum | cut -c1-64
}

# Next assigns each build a random ID, including builds made outside this script.
stale_build() {
  local id
  id=$(cat "$ROOT/.next/BUILD_ID" 2>/dev/null) || true
  if [ -z "$id" ]; then
    echo "there's no production build in $ROOT/.next"
  elif [ "$id" != "$(state BUILD_ID)" ]; then
    echo "the build in .next isn't the one 'web prod' made for this run"
  elif [ "$(state BUILD_INPUTS)" != "$(build_inputs)" ]; then
    echo "the source, bundled data or build settings changed"
  fi
}

any_answer_counts() { [ -n "$(state WEB_SETTING_NAMES)" ]; }

site_listens_on() {
  web_alive && ss -Hltnp "src 127.0.0.1:$1" | grep -o 'pid=[0-9]*' | cut -d= -f2 |
    grep -xF -f <(pgrep -g "$(state WEB_PID)") >/dev/null
}

site_answers() {
  local port=$1 wait_seconds=${2:-0} code elapsed_ms=0
  while :; do
    if site_listens_on "$port"; then
      code=$(curl -qs --noproxy 127.0.0.1 -o /dev/null -w '%{http_code}' --max-time 60 "http://127.0.0.1:$port/api/suggest?q=") || true
      if [ "$code" = 200 ] || { any_answer_counts && [ "$code" != 000 ]; }; then
        site_listens_on "$port" && return 0
      fi
    fi
    [ "$elapsed_ms" -lt $((wait_seconds * 1000)) ] && web_alive || return 1
    sleep_backoff "$elapsed_ms"
    elapsed_ms=$((elapsed_ms + REPLY))
  done
}

stop_web() {
  local pid
  pid=$(state WEB_PID)
  [ -n "$pid" ] || return 0
  if web_alive; then
    stop_group "$pid"
    say "stopped the $(state WEB_MODE) site (process group $pid)"
  fi
  set_state WEB_PID ""
}

web() {
  case "${1:-status}" in
  check-prod)
    # A counted probe needs the checkout's exact copy and unmodified production site.
    [ "${DATABASE_URL:-}" = "$URL" ] || die "expected this checkout's verification database"
    need_launch
    local port build stale environ
    port=$(state WEB_PORT)
    build=$(state BUILD_ID)
    [[ "$port" =~ ^31[0-9]{2}$ && "${2:-}" = "http://127.0.0.1:$port" ]] ||
      die "expected this run's site URL"
    [ "$(state WEB_MODE)" = prod ] && [ "$(grep '^WEB_SETTING_NAMES=' "$STATE")" = "WEB_SETTING_NAMES=" ] ||
      die "need a production site without overrides"
    [[ "$build" =~ ^[a-zA-Z0-9_-]+$ && "$build" != development ]] || die "invalid production build"
    stale=$(stale_build)
    [ -z "$stale" ] || die "STALE: $stale"
    site_listens_on "$port" || die "this run's site isn't listening"
    environ="/proc/$(state WEB_PID)/environ"
    grep -zFxq "DATABASE_URL=$URL" "$environ" && grep -zFxq "PGHOST=$PGHOST" "$environ" &&
      [ "$(grep -az '^PGPORT=' "$environ" | tr -d '\0')" = "${PGPORT+PGPORT=$PGPORT}" ] ||
      die "site started with different Postgres settings"
    say "$DB_ID $build"
    ;;
  status)
    need_launch
    web_status
    ;;
  prod)
    local force=0
    if [ "${2:-}" = --force ] && [ $# -eq 2 ]; then
      force=1
    elif [ $# -ne 1 ]; then
      die "web prod takes only --force"
    fi
    need_launch
    stop_web
    if [ "$force" = 0 ] && [ -f "$ROOT/.next/BUILD_ID" ] && [ -z "$(stale_build)" ]; then
      say "reusing current production build in $ROOT/.next"
    else
      say "building the production site"
      set_state BUILD_ID ""
      local inputs
      inputs=$(build_inputs)
      app_env
      resolve_next
      (cd "$ROOT" && env "${APP_ENV[@]}" "${NEXT_CMD[@]}" build) >"$RUN_DIR/build.log" 2>&1 ||
        die "next build failed: see $RUN_DIR/build.log"
      set_state BUILD_ID "$(cat "$ROOT/.next/BUILD_ID")"
      set_state BUILD_INPUTS "$inputs"
    fi
    start_site prod
    ;;
  dev)
    [ $# -eq 1 ] || die "web dev takes nothing more"
    need_launch
    stop_web
    start_site dev
    ;;
  start)
    shift
    local mode=dev pair stale
    if [ "${1:-}" = prod ]; then
      mode=prod
      shift
      stale=$(stale_build)
      [ -z "$stale" ] || die "STALE: $stale: run 'web prod'"
    fi
    for pair in "$@"; do
      [[ "$pair" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || die "web start takes [prod], then NAME=value pairs only"
    done
    need_launch
    stop_web
    start_site "$mode" "$@"
    ;;
  stop)
    [ $# -eq 1 ] || die "web stop takes nothing more"
    stop_web
    ;;
  *) die "web takes status, check-prod, prod, dev, start or stop, not $1" ;;
  esac
}

web_status() {
  if [ -z "$(state WEB_PID)" ]; then
    say "site       not running ('web dev' or 'web prod' starts it)"
    return 0
  fi
  local port mode settings=""
  port=$(state WEB_PORT)
  mode=$(printf '%-11s' "$(state WEB_MODE) site")
  [ -z "$(state WEB_SETTING_NAMES)" ] || settings=", with $(state WEB_SETTING_NAMES) set for this start only"
  if ! web_alive || ! site_answers "$port"; then
    say "${mode}DOWN: pid $(state WEB_PID) on port $port isn't answering (see $RUN_DIR/web.log)"
    return 1
  fi
  say "${mode}http://127.0.0.1:$port (pid $(state WEB_PID), this checkout's), search configured for $(state WEB_SEARCH)$settings"
  local bad=0 stale
  if uses_daemon && [ "$(state WEB_SEARCH)" = postgres ]; then
    say "           STARTED BEFORE THE DAEMON: no daemon socket configured. Restart with 'web start [prod]'"
    bad=1
  fi
  if [ "$(state WEB_MODE)" = prod ]; then
    stale=$(stale_build)
    if [ -n "$stale" ]; then
      say "           STALE: $stale: run 'web prod'"
      bad=1
    fi
  fi
  return $bad
}

our_daemon() {
  if [ "$1" = "$(state DAEMON_PID)" ] && daemon_alive; then return 0; fi
  say "search     NOT OURS: pid $1 answers on $SOCKET" >&2
  return 1
}

checked_snapshot_info() {
  local out
  out=$("$ROOT/searchd/target/release/lcb-search" check --snapshot "$1" 2>/dev/null) || return 1
  node -e '
    const d = JSON.parse(process.argv[1]);
    const gen = d?.generation;
    const c = d?.counts;
    if (typeof gen !== "string" || !/^[0-9a-f]{64}$/.test(gen)) process.exit(1);
    const fields = [c?.printings, c?.names, c?.shops, c?.lines];
    if (!fields.every((n) => Number.isSafeInteger(n) && n >= 0)) process.exit(1);
    console.log([gen, ...fields].join("|"));
  ' "$out"
}

read_publication_row() {
  local row
  row=$(in_db -c "SELECT concat_ws('|', revision, published_revision, coalesce(generation, ''))
    FROM search_publication WHERE id = 1" 2>/dev/null) || return 1
  if [ -z "$row" ]; then
    local has_pub
    has_pub=$(in_db -c "SELECT to_regclass('search_publication') IS NOT NULL" 2>/dev/null) || return 1
    [ "$has_pub" = t ] || return 1
    in_db -c "INSERT INTO search_publication (id, revision, full_revision) VALUES (1, 0, 0) ON CONFLICT DO NOTHING" >/dev/null 2>&1 || return 1
    row=$(in_db -c "SELECT concat_ws('|', revision, published_revision, coalesce(generation, ''))
      FROM search_publication WHERE id = 1" 2>/dev/null) || return 1
  fi
  [[ "$row" =~ ^[0-9]+\|[0-9]+\|([0-9a-f]{64})?$ ]] || return 1
  printf '%s\n' "$row"
}

start_daemon() {
  local answered
  if [ -S "$SOCKET" ] && answered=$(daemon_ask stats pid 2>/dev/null); then
    our_daemon "$answered" || die "leaving the other daemon alone"
    say "search daemon already running on $SOCKET"
    return
  fi
  if daemon_alive; then die "the search daemon isn't answering: see $RUN_DIR/searchd.log"; fi
  mkdir -p "$RUN_DIR"
  # Keep the fractions of a second. In whole seconds, a file saved earlier in the
  # same second would count as changed after the build, and doctor would say STALE.
  local since
  since=$(date +%s.%N)
  say "building the search daemon and its snapshot of $DB"
  (cd "$ROOT" && npm run -s searchd:build) >"$RUN_DIR/searchd-build.log" 2>&1 9<&- ||
    die "searchd:build failed: see $RUN_DIR/searchd-build.log"
  local pub_row="" pub_rev="" pub_pub="" pub_gen=""
  if pub_row=$(read_publication_row); then
    IFS='|' read -r pub_rev pub_pub pub_gen <<<"$pub_row"
  fi
  (cd "$ROOT" && DATABASE_URL="$URL" LCB_SNAPSHOT_JOBS="${LCB_SNAPSHOT_JOBS:-4}" \
    npm run -s searchd:snapshot -- --out "$SNAPSHOT") \
    >"$RUN_DIR/snapshot.log" 2>&1 || die "searchd:snapshot failed: see $RUN_DIR/snapshot.log"
  set_state DAEMON_PID "$(spawn "$RUN_DIR/searchd.log" \
    searchd/target/release/lcb-search serve --snapshot "$SNAPSHOT" --socket "$SOCKET")"
  set_state DAEMON_SINCE "$since"
  local elapsed_ms=0
  until answered=$(daemon_ask stats pid 2>/dev/null); do
    daemon_alive || die "the search daemon stopped: see $RUN_DIR/searchd.log"
    sleep_backoff "$elapsed_ms"
    elapsed_ms=$((elapsed_ms + REPLY))
    [ "$elapsed_ms" -lt 10000 ] || die "the search daemon didn't answer on $SOCKET: see $RUN_DIR/searchd.log"
  done
  if ! our_daemon "$answered"; then
    stop_daemon
    die "this run's daemon can't listen there. Nothing was published"
  fi
  set_state SEARCH_VIA daemon
  if [ -n "$pub_rev" ]; then
    local served_gen built_info built_gen
    if served_gen=$(daemon_ask ping generation 2>/dev/null) &&
      [[ "$served_gen" =~ ^[0-9a-f]{64}$ ]] &&
      built_info=$(checked_snapshot_info "$SNAPSHOT") &&
      built_gen=${built_info%%|*} &&
      [ "$built_gen" = "$served_gen" ]; then
      if [ -n "$pub_gen" ]; then
        in_db -c "UPDATE search_publication
          SET published_revision = $pub_rev, generation = '$built_gen'
          WHERE id = 1 AND published_revision = $pub_pub AND generation = '$pub_gen'
            AND pg_try_advisory_xact_lock('search_publication'::regclass::int, 1)" >/dev/null ||
          die "couldn't record the initial snapshot generation in $DB"
      else
        in_db -c "UPDATE search_publication
          SET published_revision = $pub_rev, generation = '$built_gen'
          WHERE id = 1 AND published_revision = $pub_pub AND generation IS NULL
            AND pg_try_advisory_xact_lock('search_publication'::regclass::int, 1)" >/dev/null ||
          die "couldn't record the initial snapshot generation in $DB"
      fi
    fi
  fi
  LCB_SNAPSHOT_JOBS="${LCB_SNAPSHOT_JOBS:-4}" \
    run initial-publish -- npm run -s searchd:publish -- --out "$SNAPSHOT" --socket "$SOCKET" ||
    die "initial publication failed"
  say "search daemon ready on $SOCKET (snapshot generation $(daemon_ask ping generation))"
}

stop_daemon() {
  local pid
  pid=$(state DAEMON_PID)
  if daemon_alive; then
    stop_group "$pid"
    say "stopped the search daemon (process group $pid)"
  fi
  [ -z "$pid" ] || set_state DAEMON_PID ""
  remove_dead_socket
}

remove_dead_socket() {
  [ -S "$SOCKET" ] || return 0
  flock -n "$SOCKET.lock" node -e '
    const { lstatSync, unlinkSync } = require("node:fs");
    const path = process.argv[1];
    const entry = () => lstatSync(path, { bigint: true, throwIfNoEntry: false });
    const before = entry();
    if (!before?.isSocket()) process.exit(1);
    process.exitCode = 1;
    const socket = require("node:net").connect({ path });
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("connect", () => socket.destroy());
    socket.on("error", ({ code }) => {
      if (code !== "ECONNREFUSED") return;
      const after = entry();
      if (after?.dev !== before.dev || after.ino !== before.ino) return;
      unlinkSync(path);
      process.exitCode = 0;
    });' "$SOCKET" || say "left $SOCKET in place: another program may listen there"
}

fallback_hint() {
  say "           Searches can fall back to Postgres by default. With LCB_SEARCH_FALLBACK=off they can fail instead."
}

daemon() {
  case "${1:-status}" in
  status)
    need_launch
    daemon_status
    ;;
  start)
    check_socket_path
    need_launch
    start_daemon
    ;;
  stop)
    stop_daemon
    if uses_daemon && [ ! -S "$SOCKET" ]; then
      say "this run is still configured for $SOCKET ('daemon start' starts it again)"
      fallback_hint
    fi
    ;;
  snapshot)
    [ $# -le 2 ] && [ "${2:---stock-only}" = --stock-only ] ||
      die "daemon snapshot takes only --stock-only"
    local answered
    answered=$(daemon_ask stats pid 2>/dev/null) || die "the search daemon isn't answering: 'daemon start'"
    our_daemon "$answered" || die "nothing was published"
    if [ "${2:-}" = --stock-only ]; then
      sql mark-stock 'UPDATE search_publication SET revision = revision + 1'
    else
      sql mark-full 'UPDATE search_publication SET revision = revision + 1, full_revision = revision + 1'
    fi
    LCB_SNAPSHOT_JOBS="${LCB_SNAPSHOT_JOBS:-4}" \
      run publish -- npm run -s searchd:publish -- --out "$SNAPSHOT" --socket "$SOCKET"
    ;;
  *) die "daemon takes status, start, stop or snapshot, not $1" ;;
  esac
}

# A snapshot time in ms as UTC, or unknown when the daemon or its snapshot gives none.
read_time() {
  if [[ "$1" =~ ^[0-9]+$ ]]; then
    date -u -d "@$(($1 / 1000)).$(printf %03d $(($1 % 1000)))" +%FT%T.%3NZ
  else
    echo unknown
  fi
}

daemon_status() {
  if ! uses_daemon; then
    say "search     Postgres only (no daemon socket configured). Use 'launch --daemon' to add one."
    return 0
  fi
  local stats pid generation bytes served built stock
  if ! stats=$(daemon_ask stats pid generation snapshotBytes served builtAtMs stockAtMs 2>/dev/null); then
    say "search     daemon DOWN: stats probe failed on $SOCKET ('daemon start' starts it)"
    fallback_hint
    return 1
  fi
  read -r pid generation bytes served built stock <<<"$stats"
  our_daemon "$pid" || return 1
  say "search     daemon pid $pid answered a stats probe on $SOCKET, snapshot generation $generation ($((bytes / 1048576)) MiB), $served total replies (including probes, busy replies and errors)"
  say "           stock read from Postgres at $(read_time "$stock"), full build read at $(read_time "$built")"
  local changed
  changed=$(find "$ROOT/searchd/src" "$ROOT/searchd/Cargo.toml" "$ROOT/searchd/Cargo.lock" \
    "$ROOT/src/db/search" -type f -newermt "@$(state DAEMON_SINCE)" -print -quit)
  if [ -n "$changed" ]; then
    say "           STALE: ${changed#"$ROOT"/} changed after the daemon was built: 'daemon stop', then 'daemon start'"
    return 1
  fi
}

# Drizzle skips migration names it recorded, even if the SQL changed.
check_migrations() {
  local mode made list=""
  mode=$(state MODE)
  [ -n "$mode" ] ||
    die "database $DB is there, but the launch that made it didn't finish: run 'cleanup', then 'launch'"
  made=$(in_db -c "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL") ||
    die "couldn't read the applied migrations in $DB (psql's error is above)"
  if [ "$made" = t ]; then
    list=$(in_db -c "SELECT concat(name, ' ', hash) FROM drizzle.__drizzle_migrations ORDER BY id") ||
      die "couldn't read the applied migrations in $DB (psql's error is above)"
  fi
  (cd "$ROOT" && printf '%s' "$list" | node src/tools/migration-status.ts "$DB" "$mode" "$1" "$SOURCE_DB")
}

older_run() {
  local found=""
  if db_exists "$OLD_DB"; then found="database $OLD_DB"; fi
  if [ -f "$OLD_STATE" ]; then found="${found:+$found and }state file $OLD_STATE"; fi
  [ -n "$found" ] || return 0
  say "older run  $found"
  say "           named by an older lcb-verify for any checkout called ${CHECKOUT##*/}, so it may be another's."
  say "           lcb-verify never uses or removes it: see 'Older runs' in .agents/skills/verify-localcardboard/SKILL.md"
}

doctor() {
  local bad=0
  say "checkout   $ROOT"
  say "run folder $RUN_DIR"
  older_run
  if ! our_database; then
    if [ -s "$STATE" ]; then
      say "database   MISSING: $DB (run 'cleanup', then 'launch')"
    else
      say "database   MISSING: $DB (run 'launch')"
    fi
    return 1
  fi
  local count_rows=rows
  if ! check_migrations doctor; then
    bad=1
    count_rows=rows_if_made
  fi
  local printings shops stock_lines
  $count_rows card_printing printings
  $count_rows shop shops
  $count_rows stock_line stock_lines
  say "rows       printings $printings shops $shops stock lines $stock_lines"
  if [ "$printings" = 0 ] && [ "$(state MODE)" != empty ]; then
    say "           NO PRINTINGS: nothing to search; run 'cleanup', then 'launch' again"
    bad=1
  fi
  if [ -n "$(state FILL)" ]; then
    say "           UNFINISHED: still to run: $(state FILL) ('launch --fresh' runs them)"
    bad=1
  fi
  local made=t card_file="?"
  [ "$count_rows" = rows ] || made=$(in_db -c "SELECT to_regclass('import_run') IS NOT NULL") ||
    die "couldn't read the card file's date in $DB (psql's error is above)"
  if [ "$made" = t ]; then
    card_file=$(in_db -F ', ' -c "SELECT to_char(file_updated_at, 'YYYY-MM-DD'), age || CASE age
        WHEN 1 THEN ' day old' ELSE ' days old' END
      FROM import_run, LATERAL (SELECT current_date - file_updated_at::date AS age) AS file
      WHERE source = 'scryfall' AND status = 'succeeded' AND file_updated_at IS NOT NULL
      ORDER BY file_updated_at DESC LIMIT 1") ||
      die "couldn't read the card file's date in $DB (psql's error is above)"
    if [ -n "$card_file" ]; then card_file="Scryfall's of $card_file"; else card_file="none loaded"; fi
  fi
  say "card file  $card_file"
  local head
  head=$(git -C "$ROOT" rev-parse HEAD)
  [ "$(state HEAD)" = "$head" ] ||
    say "commit     moved since launch ($(state HEAD) -> $head)"
  daemon_status || bad=1
  web_status || bad=1
  return $bad
}

run() {
  local label=${1:-}
  [ $# -gt 0 ] && shift
  [ "${1:-}" = "--" ] && shift
  [ -n "$label" ] && [ $# -gt 0 ] || die "run takes a label, then --, then the command"
  node "$ROOT/src/tools/card-database-tests.mjs" "$@" ||
    die "run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify. Write out a script's name, as one in a variable could be theirs"
  need_launch
  app_env
  local file code=0 daemon_note
  file="$(next_stem "$label").txt"
  local out err
  out=$(mktemp) err=$(mktemp)
  (cd "$ROOT" && exec env "${APP_ENV[@]}" "$@") >"$out" 2>"$err" || code=$?
  if ! uses_daemon; then
    daemon_note="no socket configured for this run"
  elif ! daemon_note=$(daemon_activity); then
    daemon_note="stats probe failed on $SOCKET. Search path unverified."
  fi
  {
    printf '$'
    local arg prev="" withhold=0
    for arg in "$@"; do
      if [ "$withhold" = 1 ] && [[ "$arg" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then
        printf ' %s=<withheld>' "${arg%%=*}"
      else
        printf ' %q' "$arg"
      fi
      [ "$prev $arg" != "web start" ] || withhold=1
      prev=$arg
    done
    printf '\n'
    stamp
    printf 'search daemon: %s\nexit code: %s\n--- stdout ---\n' "$daemon_note" "$code"
    cat "$out"
    if [[ -s $out && $(tail -c 1 "$out" | wc -l) == 0 ]]; then printf '\n'; fi
    printf -- '--- stderr ---\n'
    cat "$err"
  } >"$file"
  cat "$out"
  cat "$err" >&2
  rm -f "$out" "$err"
  say "[exit $code, kept in $file]" >&2
  return "$code"
}

search() {
  local label=${LCB_VERIFY_LABEL:-search}
  run "$label" -- npm run -s search -- "$@"
}

sql() {
  [ $# -eq 2 ] || die "sql takes a label and one statement"
  run "$1" -- psql -X -d "$DB" -v ON_ERROR_STOP=1 -c "$2"
}

cleanup() {
  local drop=0
  # A checkout that never launched has nothing to lock or remove, unless a database has its name.
  [ -d "$RUN_DIR" ] || { our_database || true; return 0; }
  lock_run
  if our_database; then drop=1; fi
  stop_web
  stop_daemon
  if [ "$drop" = 1 ]; then
    drop_database
    say "dropped $DB"
  fi
  rm -f "$STATE" "$STATE".* "$RUN_DIR"/*.log "$SNAPSHOT" "$SNAPSHOT".*
  if [ -d "$EVIDENCE" ]; then say "evidence kept in $EVIDENCE"; fi
}

case "${1:-help}" in
launch | doctor | run | search | sql | daemon | web | cleanup)
  command=$1
  shift
  "$command" "$@"
  ;;
env)
  app_env
  printf 'export PGHOST=%q\n' "$PGHOST"
  if [ -n "${PGPORT+set}" ]; then printf 'export PGPORT=%q\n' "$PGPORT"; else say "unset PGPORT"; fi
  for pair in "${APP_ENV[@]}"; do printf 'export %s=%q\n' "${pair%%=*}" "${pair#*=}"; done
  ;;
*)
  cat <<'EOF'
lcb-verify.sh launch [--daemon] [--web] [--empty|--fresh]
                                                make the run's database (and daemon, dev site)
lcb-verify.sh doctor                            is this run's instance worth driving?
lcb-verify.sh search <search command's args>    npm run search on the run's database
lcb-verify.sh run <label> -- <command…>         any command but tests, against the run's database
lcb-verify.sh sql <label> '<statement>'         one SQL statement, as proof of what is stored
lcb-verify.sh daemon [status|start|stop]        the run's search daemon
lcb-verify.sh daemon snapshot [--stock-only]    reload the daemon from the run's database
lcb-verify.sh web [status]                      the run's site
lcb-verify.sh web check-prod <url>              check the run's database and production site for a probe
lcb-verify.sh web prod [--force]                build (if needed), then serve the production site
lcb-verify.sh web dev                           serve the dev site
lcb-verify.sh web start [prod] [NAME=value…]    start the site again with no build; pairs hold for this start
lcb-verify.sh web stop                          stop only the site
lcb-verify.sh env                               the variables, to eval for a shell
lcb-verify.sh cleanup                           stop this run, drop its verified copy, keep evidence
EOF
  ;;
esac
