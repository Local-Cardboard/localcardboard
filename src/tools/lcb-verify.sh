#!/usr/bin/env bash
set -euo pipefail

ROOT=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
NAME=$(basename "$ROOT" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '_')
DB="lcb_verify_$NAME"
RUN_DIR="${LCB_VERIFY_HOME:-$HOME/lcb-verify}/$NAME"
EVIDENCE="$RUN_DIR/evidence"
STATE="$RUN_DIR/state"
SOURCE_DB="${LCB_VERIFY_SOURCE_DB:-localcardboard}"
export PGHOST="${PGHOST:-/var/run/postgresql}"
URL="postgresql:///$DB"
SOCKET="$RUN_DIR/search.sock"
SNAPSHOT="$RUN_DIR/search.lcb-snap.bin"
BROWSER="lcb-verify-$NAME"

say() { printf '%s\n' "$*"; }
die() {
  say "lcb-verify: $*" >&2
  exit 1
}
state() { [ -f "$STATE" ] && sed -n "s/^$1=//p" "$STATE" || true; }
set_state() {
  mkdir -p "$RUN_DIR"
  touch "$STATE"
  sed -i "/^$1=/d" "$STATE"
  say "$1=$2" >>"$STATE"
}
db_exists() {
  local found
  found=$(psql -X -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$1'") ||
    die "couldn't ask Postgres whether $1 is there (psql's error is above)"
  [ "$found" = 1 ]
}
need_launch() { db_exists "$DB" || die "no database $DB: run 'lcb-verify.sh launch' first"; }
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

# A process this checkout started: it still runs, from this checkout.
ours() { [ -n "$1" ] && [ -d "/proc/$1" ] && [ "$(readlink "/proc/$1/cwd")" = "$ROOT" ]; }
web_alive() { ours "$(state WEB_PID)"; }
daemon_alive() { ours "$(state DAEMON_PID)"; }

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
  ) >"$log" 2>&1 </dev/null &
  local waited=0
  until [ -s "$pid_file" ]; do
    sleep 0.2
    waited=$((waited + 1))
    [ "$waited" -lt 50 ] || die "couldn't start $*: see $log"
  done
  cat "$pid_file"
  rm -f "$pid_file"
}

stop_group() {
  kill -TERM -- "-$1" 2>/dev/null || true
  local waited=0
  while pgrep -g "$1" >/dev/null && [ "$waited" -lt 50 ]; do
    sleep 0.2
    waited=$((waited + 1))
  done
  if pgrep -g "$1" >/dev/null; then
    kill -KILL -- "-$1" 2>/dev/null || true
  fi
}

# The settings every app command and the dev site get: the run's database, and the run's
# search daemon once one was started, even while it is stopped, which is how Postgres's
# fallback gets proved.
app_env() {
  APP_ENV=(DATABASE_URL="$URL")
  [ -z "$(state DAEMON)" ] || APP_ENV+=(LCB_SEARCH_SOCKET="$SOCKET")
}

# Asks the run's search daemon one control question (ping or stats) and prints the named
# fields of its reply, separated by spaces. The daemon frames each message with its
# length as 4 bytes, little-endian.
daemon_ask() {
  node -e '
    const [path, op, ...fields] = process.argv.slice(1);
    const body = Buffer.from(JSON.stringify({ id: 1, op }));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    let got = Buffer.alloc(0);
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
      console.log(fields.map((field) => reply[field]).join(" "));
      socket.end();
    });' "$SOCKET" "$@"
}

# createdb -T refuses while another session is connected to the source, and only
# after Postgres itself has waited up to 5 seconds for it to leave: four tries wait
# about 20 seconds in all.
template_copy() {
  local error
  for _ in 1 2 3 4; do
    error=$(createdb -T "$SOURCE_DB" "$DB" 2>&1) && return
    case $error in
    *"is being accessed by other users"*) ;;
    *)
      say "$error" >&2
      die "createdb couldn't copy $SOURCE_DB to $DB (its error is above)"
      ;;
    esac
  done
  return 1
}

launch() {
  local mode=clone web=0 daemon=0
  for arg in "$@"; do
    case "$arg" in
    --empty) mode=empty ;;
    --fresh) mode=fresh ;;
    --web) web=1 ;;
    --daemon) daemon=1 ;;
    *) die "launch takes --empty, --fresh, --daemon and --web, not $arg" ;;
    esac
  done
  mkdir -p "$EVIDENCE"
  if db_exists "$DB"; then
    [ -n "$(state MODE)" ] ||
      die "database $DB is there, but the launch that made it didn't finish: run 'cleanup', then 'launch'"
    say "database $DB is already there; kept as it is ('cleanup' first for a new one)"
  else
    if [ "$mode" = clone ] && ! db_exists "$SOURCE_DB"; then
      die "no database $SOURCE_DB to copy: use --fresh (downloads the card data) or --empty"
    fi
    if [ "$mode" = clone ]; then
      if template_copy; then
        say "copied $SOURCE_DB to $DB"
      else
        say "$SOURCE_DB is in use, so launch copies it with pg_dump (1 to 1.5 minutes). Connected to it:"
        psql -X -d postgres -At -c "SELECT pid, backend_start::timestamp(0), application_name
          FROM pg_stat_activity WHERE datname = '$SOURCE_DB' ORDER BY backend_start" |
          while IFS='|' read -r pid since client; do
            say "  pid $pid  ${client:-(no name)}  since $since"
          done
        createdb "$DB"
        # The new database gets its extensions from template1, owned by postgres, so the
        # dump leaves out what only their owner may write: their comments and PostGIS's
        # spatial_ref_sys rows, which template1 has already.
        if ! pg_dump --no-comments --exclude-table-data=public.spatial_ref_sys -d "$SOURCE_DB" |
          psql -X -q -d "$DB" -v ON_ERROR_STOP=1 >/dev/null; then
          dropdb "$DB"
          die "pg_dump couldn't copy $SOURCE_DB (its error is above); dropped the unfinished $DB"
        fi
        say "copied $SOURCE_DB to $DB with pg_dump (the source was in use)"
      fi
    else
      createdb "$DB"
      say "created the empty database $DB"
    fi
    psql -X -q -d "$DB" -c "COMMENT ON DATABASE \"$DB\" IS 'development'"
    set_state MODE "$mode"
  fi
  (cd "$ROOT" && DATABASE_URL="$URL" npm run -s db:migrate) >"$RUN_DIR/migrate.log" 2>&1 ||
    die "db:migrate failed: see $RUN_DIR/migrate.log"
  local shops=- printings=-
  if [ "$mode" != clone ]; then rows shop shops; fi
  if [ "$shops" = 0 ]; then
    (cd "$ROOT" && DATABASE_URL="$URL" npm run -s import:shops) >"$RUN_DIR/seed.log" 2>&1 ||
      die "import:shops failed: see $RUN_DIR/seed.log"
  fi
  if [ "$mode" = fresh ]; then rows card_printing printings; fi
  if [ "$printings" = 0 ]; then
    for step in import:scryfall import:prices import:tags dev-stock; do
      say "running $step"
      (cd "$ROOT" && DATABASE_URL="$URL" npm run -s "$step") >>"$RUN_DIR/seed.log" 2>&1 ||
        die "$step failed: see $RUN_DIR/seed.log"
    done
  fi
  set_state HEAD "$(git -C "$ROOT" rev-parse HEAD)"
  # The daemon first, so the dev site starts with its socket.
  if [ "$daemon" = 1 ]; then start_daemon; fi
  if [ "$web" = 1 ]; then start_web; fi
  doctor
}

start_web() {
  if web_alive; then
    say "dev site already running at http://127.0.0.1:$(state WEB_PORT)"
    return
  fi
  local port
  port=$(node -e '
    const net = require("node:net");
    const tryPort = (p) => {
      if (p > 3199) { console.error("no free port in 3100-3199"); process.exit(1); }
      const s = net.createServer();
      s.once("error", () => tryPort(p + 1));
      s.listen(p, "127.0.0.1", () => s.close(() => console.log(p)));
    };
    tryPort(3100);')
  app_env
  set_state WEB_PID "$(spawn "$RUN_DIR/web.log" env "${APP_ENV[@]}" npx next dev -H 127.0.0.1 -p "$port")"
  set_state WEB_PORT "$port"
  set_state WEB_SEARCH "$([ -n "$(state DAEMON)" ] && echo daemon || echo postgres)"
  curl -sf -o /dev/null --retry 30 --retry-connrefused --retry-delay 2 "http://127.0.0.1:$port/" ||
    die "the dev site didn't answer on port $port: see $RUN_DIR/web.log"
  say "dev site ready at http://127.0.0.1:$port"
}

start_daemon() {
  if daemon_alive; then
    say "search daemon already running on $SOCKET"
    return
  fi
  mkdir -p "$RUN_DIR"
  local since
  since=$(date +%s)
  say "building the search daemon and its snapshot of $DB"
  (cd "$ROOT" && npm run -s searchd:build) >"$RUN_DIR/searchd-build.log" 2>&1 ||
    die "searchd:build failed: see $RUN_DIR/searchd-build.log"
  (cd "$ROOT" && DATABASE_URL="$URL" npm run -s searchd:snapshot -- --out "$SNAPSHOT") \
    >"$RUN_DIR/snapshot.log" 2>&1 || die "searchd:snapshot failed: see $RUN_DIR/snapshot.log"
  set_state DAEMON_PID "$(spawn "$RUN_DIR/searchd.log" \
    searchd/target/release/lcb-search serve --snapshot "$SNAPSHOT" --socket "$SOCKET")"
  set_state DAEMON_SINCE "$since"
  local waited=0
  until daemon_ask ping >/dev/null 2>&1; do
    daemon_alive || die "the search daemon stopped: see $RUN_DIR/searchd.log"
    sleep 0.2
    waited=$((waited + 1))
    [ "$waited" -lt 50 ] || die "the search daemon didn't answer on $SOCKET: see $RUN_DIR/searchd.log"
  done
  set_state DAEMON on
  say "search daemon ready on $SOCKET (snapshot generation $(daemon_ask ping generation))"
}

stop_daemon() {
  local pid
  pid=$(state DAEMON_PID)
  [ -n "$pid" ] || return 0
  if daemon_alive; then
    stop_group "$pid"
    say "stopped the search daemon (process group $pid)"
  fi
  set_state DAEMON_PID ""
  rm -f "$SOCKET"
}

daemon() {
  case "${1:-status}" in
  status)
    need_launch
    daemon_status
    ;;
  start)
    need_launch
    start_daemon
    ;;
  stop)
    stop_daemon
    if [ -n "$(state DAEMON)" ]; then
      say "this run still sends searches to $SOCKET, so Postgres answers them with a warning ('daemon start' starts it again)"
    fi
    ;;
  snapshot)
    [ $# -le 2 ] && [ "${2:---stock-only}" = --stock-only ] ||
      die "daemon snapshot takes only --stock-only"
    daemon_alive || die "the search daemon isn't running: 'daemon start'"
    shift
    run snapshot -- npm run -s searchd:snapshot -- --out "$SNAPSHOT" --socket "$SOCKET" "$@"
    ;;
  *) die "daemon takes status, start, stop or snapshot, not $1" ;;
  esac
}

daemon_status() {
  if [ -z "$(state DAEMON)" ]; then
    say "search     Postgres only ('launch --daemon' adds the search daemon)"
    return 0
  fi
  local stats pid generation bytes served
  if ! daemon_alive || ! stats=$(daemon_ask stats pid generation snapshotBytes served 2>/dev/null); then
    say "search     daemon DOWN: nothing answers on $SOCKET, so Postgres answers with a warning ('daemon start' starts it)"
    return 1
  fi
  read -r pid generation bytes served <<<"$stats"
  if [ "$pid" != "$(state DAEMON_PID)" ]; then
    say "search     NOT OURS: pid $pid answers on $SOCKET, but this run started pid $(state DAEMON_PID)"
    return 1
  fi
  say "search     daemon pid $pid on $SOCKET, snapshot generation $generation ($((bytes / 1048576)) MiB), $served requests served"
  local changed
  changed=$(find "$ROOT/searchd/src" "$ROOT/searchd/Cargo.toml" "$ROOT/searchd/Cargo.lock" \
    "$ROOT/src/db/search" -type f -newermt "@$(state DAEMON_SINCE)" -print -quit)
  if [ -n "$changed" ]; then
    say "           STALE: ${changed#"$ROOT"/} changed after the daemon was built: 'daemon stop', then 'daemon start'"
    return 1
  fi
}

doctor() {
  local bad=0
  say "checkout   $ROOT"
  say "run folder $RUN_DIR"
  if ! db_exists "$DB"; then
    say "database   MISSING: $DB (run 'launch')"
    return 1
  fi
  local applied files
  rows_if_made drizzle.__drizzle_migrations applied
  files=$(find "$ROOT/drizzle" -mindepth 1 -maxdepth 1 -type d | wc -l)
  say "database   $DB ($(state MODE)), migrations $applied applied of $files in this checkout"
  local count_rows=rows
  if [ "$applied" != "$files" ]; then
    say "           STALE: run 'launch' again to migrate"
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
    say "commit     moved since launch ($(state HEAD) -> $head): run 'launch' again if it added a migration"
  daemon_status || bad=1
  if [ -n "$(state WEB_PID)" ]; then
    local port
    port=$(state WEB_PORT)
    if web_alive && curl -sf -o /dev/null "http://127.0.0.1:$port/"; then
      say "dev site   http://127.0.0.1:$port (pid $(state WEB_PID), this checkout's), searching on $(state WEB_SEARCH)"
      if [ -n "$(state DAEMON)" ] && [ "$(state WEB_SEARCH)" != daemon ]; then
        say "           STARTED BEFORE THE DAEMON: it never asks it; run 'cleanup', then 'launch --daemon --web'"
        bad=1
      fi
    else
      say "dev site   DOWN: pid $(state WEB_PID) on port $port isn't answering (see $RUN_DIR/web.log)"
      bad=1
    fi
  else
    say "dev site   not started ('launch --web' starts it)"
  fi
  if command -v agent-browser >/dev/null; then
    say "browser    $(agent-browser --version 2>/dev/null || echo 'agent-browser (no version)')"
  else
    say "browser    MISSING: page, browser and shot need agent-browser (npm install -g agent-browser)"
  fi
  return $bad
}

run() {
  local label=${1:-}
  [ $# -gt 0 ] && shift
  [ "${1:-}" = "--" ] && shift
  [ -n "$label" ] && [ $# -gt 0 ] || die "run takes a label, then --, then the command"
  node "$ROOT/src/tools/card-database-tests.mjs" "$@" ||
    die "run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify"
  need_launch
  local file code=0 before="" after answered_by
  file="$(next_stem "$label").txt"
  if [ -n "$(state DAEMON)" ]; then before=$(daemon_ask stats served 2>/dev/null) || before=""; fi
  local out err
  out=$(mktemp) err=$(mktemp)
  app_env
  (cd "$ROOT" && exec env "${APP_ENV[@]}" "$@") >"$out" 2>"$err" || code=$?
  if [ -z "$(state DAEMON)" ]; then
    answered_by="none in this run, so Postgres answers every search"
  elif [ -n "$before" ] && after=$(daemon_ask stats served 2>/dev/null); then
    # The daemon counts the first stats question once it has answered it.
    answered_by="answered $((after - before - 1)) requests during this command"
  else
    answered_by="not answering on $SOCKET, so Postgres answered any search (or it failed, with LCB_SEARCH_FALLBACK=off)"
  fi
  {
    printf '$'
    printf ' %q' "$@"
    printf '\n'
    stamp
    printf 'search daemon: %s\nexit code: %s\n--- stdout ---\n' "$answered_by" "$code"
    cat "$out"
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

page() {
  need_launch
  web_alive || die "the dev site isn't running: 'launch --web'"
  local path=$1 label=${2:-page}
  local base="http://127.0.0.1:$(state WEB_PORT)"
  local stem status
  stem=$(next_stem "$label")
  status=$(curl -s -o "$stem.html" -w '%{http_code}' "$base$path")
  stamp >"$stem.txt"
  say "GET $base$path -> $status (HTML in $stem.html)" | tee -a "$stem.txt"
  local session="lcb-verify-$NAME-$$" picture
  if agent-browser --session "$session" open "$base$path" >/dev/null 2>&1 &&
    agent-browser --session "$session" screenshot "$stem.png" >/dev/null 2>&1; then
    picture="picture in $stem.png"
  else
    picture="no picture: agent-browser couldn't open or picture the page"
  fi
  agent-browser --session "$session" close >/dev/null 2>&1 || true
  say "$picture" | tee -a "$stem.txt"
  [ "$status" = 200 ]
}

# One agent-browser command in the run's own browser session, kept as evidence like any
# other command. `open` takes a path on the run's dev site.
browser() {
  [ $# -gt 0 ] || die "browser takes agent-browser's arguments, such as: browser open /prototypes/landing"
  web_alive || die "the dev site isn't running: 'launch --web'"
  command -v agent-browser >/dev/null || die "agent-browser isn't installed: npm install -g agent-browser"
  local args=("$@")
  if [ "${args[0]}" = open ] && [[ ${args[1]:-} == /* ]]; then
    args[1]="http://127.0.0.1:$(state WEB_PORT)${args[1]}"
  fi
  set_state BROWSER on
  run "${LCB_VERIFY_LABEL:-browser}" -- agent-browser --session "$BROWSER" "${args[@]}"
}

shot() {
  [ $# -eq 1 ] || die "shot takes a label"
  [ -n "$(state BROWSER)" ] || die "no page open in the run's browser: 'browser open <path>' first"
  local stem
  stem=$(next_stem "$1")
  agent-browser --session "$BROWSER" screenshot "$stem.png" >/dev/null ||
    die "agent-browser couldn't picture the page"
  {
    stamp
    say "url: $(agent-browser --session "$BROWSER" get url)"
    agent-browser --session "$BROWSER" snapshot
  } >"$stem.txt"
  say "picture in $stem.png, accessibility tree in $stem.txt"
}

cleanup() {
  if [ -n "$(state BROWSER)" ]; then
    agent-browser --session "$BROWSER" close >/dev/null 2>&1 || true
    say "closed the browser session $BROWSER"
  fi
  local pid
  pid=$(state WEB_PID)
  if [ -n "$pid" ] && web_alive; then
    stop_group "$pid"
    say "stopped the dev site (process group $pid)"
  fi
  stop_daemon
  if db_exists "$DB"; then
    dropdb "$DB"
    say "dropped $DB"
  fi
  rm -f "$STATE" "$RUN_DIR"/*.log "$SOCKET" "$SOCKET".lock "$SNAPSHOT" "$SNAPSHOT".*
  if [ -d "$EVIDENCE" ]; then say "evidence kept in $EVIDENCE"; fi
}

case "${1:-help}" in
launch | doctor | run | search | sql | page | browser | shot | daemon | cleanup)
  command=$1
  shift
  "$command" "$@"
  ;;
env)
  if [ -n "$(state DAEMON)" ]; then
    say "export PGHOST=$PGHOST DATABASE_URL=$URL LCB_SEARCH_SOCKET=$SOCKET"
  else
    say "export PGHOST=$PGHOST DATABASE_URL=$URL"
  fi
  ;;
*)
  cat <<'EOF'
lcb-verify.sh launch [--daemon] [--web] [--empty|--fresh]
                                                make the run's database (and daemon, dev site)
lcb-verify.sh doctor                            is this run's instance worth driving?
lcb-verify.sh search <search command's args>    npm run search on the run's database
lcb-verify.sh run <label> -- <command…>         any command but tests, against the run's database
lcb-verify.sh sql <label> '<statement>'         one SQL statement, as proof of what is stored
lcb-verify.sh page <path> [label]               a page's status, HTML and picture
lcb-verify.sh browser <agent-browser args…>     drive the run's browser; 'open' takes a path
lcb-verify.sh shot <label>                      the browser's picture and accessibility tree
lcb-verify.sh daemon [status|start|stop]        the run's search daemon
lcb-verify.sh daemon snapshot [--stock-only]    reload the daemon from the run's database
lcb-verify.sh env                               the variables, to eval for a shell
lcb-verify.sh cleanup                           stop everything, drop the database, keep evidence
EOF
  ;;
esac
