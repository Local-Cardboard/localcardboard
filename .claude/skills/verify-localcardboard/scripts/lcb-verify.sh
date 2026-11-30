#!/usr/bin/env bash
# Drives this checkout of Local Cardboard for a proof: a throwaway database of its own,
# the checkout's commands and dev site pointed at it, and every step's command, output
# and exit code kept as evidence. One run per checkout. Usage is in
# .claude/skills/verify-localcardboard/SKILL.md; `lcb-verify.sh help` lists the commands.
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
# The next numbered evidence file, without its extension: 03-<label>. The numbers go on
# from the files already there, so a second run in this checkout adds to the first's.
next_stem() {
  mkdir -p "$EVIDENCE"
  local last
  last=$(find "$EVIDENCE" -maxdepth 1 -type f -printf '%f\n' | sed -n 's/^\([0-9]\+\)-.*/\1/p' | sort -n | tail -1)
  printf '%s/%02d-%s' "$EVIDENCE" "$((10#${last:-0} + 1))" "$1"
}

# The dev site this run started, if it is still this checkout's: its process group
# leader's folder is this checkout.
web_alive() {
  local pid
  pid=$(state WEB_PID)
  [ -n "$pid" ] && [ -d "/proc/$pid" ] && [ "$(readlink "/proc/$pid/cwd")" = "$ROOT" ]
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
  local mode=clone web=0
  for arg in "$@"; do
    case "$arg" in
    --empty) mode=empty ;;
    --fresh) mode=fresh ;;
    --web) web=1 ;;
    *) die "launch takes --empty, --fresh and --web, not $arg" ;;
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
    # dev-stock writes only to a database labelled as a development one (decision 66).
    psql -X -q -d "$DB" -c "COMMENT ON DATABASE \"$DB\" IS 'development'"
    set_state MODE "$mode"
  fi
  # This checkout's migrations: all of them on an empty database, any newer than the
  # copied database's on a copy.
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
  # Its own session, whose leader writes its own PID before becoming the dev site, so
  # cleanup can stop that whole process group and nothing else. Every output goes to
  # the log: a copy of this script's stdout left open would keep a pipe reading it
  # (`launch --web | tail`) waiting for as long as the site runs.
  (
    cd "$ROOT"
    DATABASE_URL="$URL" WEB_PORT="$port" PID_FILE="$RUN_DIR/web.pid" exec setsid nohup \
      sh -c 'echo $$ >"$PID_FILE"; exec npx next dev -H 127.0.0.1 -p "$WEB_PORT"'
  ) >"$RUN_DIR/web.log" 2>&1 </dev/null &
  local waited=0
  until [ -s "$RUN_DIR/web.pid" ]; do
    sleep 0.2
    waited=$((waited + 1))
    [ "$waited" -lt 50 ] || die "the dev site didn't start: see $RUN_DIR/web.log"
  done
  set_state WEB_PID "$(cat "$RUN_DIR/web.pid")"
  set_state WEB_PORT "$port"
  rm -f "$RUN_DIR/web.pid"
  # Ready is the home screen answering 200, not the port being open.
  curl -sf -o /dev/null --retry 30 --retry-connrefused --retry-delay 2 "http://127.0.0.1:$port/" ||
    die "the dev site didn't answer on port $port: see $RUN_DIR/web.log"
  say "dev site ready at http://127.0.0.1:$port"
}

# Read-only: is this run's instance worth driving?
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
  # A search compared with Scryfall's today differs by whatever Scryfall changed since
  # the card file the printings came from (LOC-190).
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
  if [ -n "$(state WEB_PID)" ]; then
    local port
    port=$(state WEB_PORT)
    if web_alive && curl -sf -o /dev/null "http://127.0.0.1:$port/"; then
      say "dev site   http://127.0.0.1:$port (pid $(state WEB_PID), this checkout's)"
    else
      say "dev site   DOWN: pid $(state WEB_PID) on port $port isn't answering (see $RUN_DIR/web.log)"
      bad=1
    fi
  else
    say "dev site   not started ('launch --web' starts it)"
  fi
  return $bad
}

# Runs one command in the checkout against the run's database and keeps the proof:
# the command, its exit code, stdout and stderr, in one numbered file.
run() {
  local label=${1:-}
  [ $# -gt 0 ] && shift
  [ "${1:-}" = "--" ] && shift
  [ -n "$label" ] && [ $# -gt 0 ] || die "run takes a label, then --, then the command"
  node "$ROOT/.claude/hooks/card-database-tests.mjs" "$@" ||
    die "run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify"
  need_launch
  local file code=0
  file="$(next_stem "$label").txt"
  local out err
  out=$(mktemp) err=$(mktemp)
  (cd "$ROOT" && DATABASE_URL="$URL" "$@") >"$out" 2>"$err" || code=$?
  {
    printf '$'
    printf ' %q' "$@"
    printf '\ndatabase: %s  commit: %s  at: %s\nexit code: %s\n--- stdout ---\n' \
      "$DB" "$(git -C "$ROOT" rev-parse --short HEAD)" "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$code"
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

# One SQL statement against the run's database, kept like any other step: the
# second view of what a command stored. It runs whatever statement it is given.
sql() {
  [ $# -eq 2 ] || die "sql takes a label and one statement"
  run "$1" -- psql -X -d "$DB" -v ON_ERROR_STOP=1 -c "$2"
}

# A page of the run's dev site: its status and HTML, and a picture of it.
page() {
  need_launch
  web_alive || die "the dev site isn't running: 'launch --web'"
  local path=$1 label=${2:-page}
  local base="http://127.0.0.1:$(state WEB_PORT)"
  local stem status
  stem=$(next_stem "$label")
  status=$(curl -s -o "$stem.html" -w '%{http_code}' "$base$path")
  printf 'database: %s  commit: %s  at: %s\n' \
    "$DB" "$(git -C "$ROOT" rev-parse --short HEAD)" "$(date '+%Y-%m-%d %H:%M:%S %Z')" >"$stem.txt"
  say "GET $base$path -> $status (HTML in $stem.html)" | tee -a "$stem.txt"
  # agent-browser, a global tool on the server, in a session of its own so it
  # never drives another agent's browser; closed whether or not the picture worked.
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

cleanup() {
  local pid
  pid=$(state WEB_PID)
  if [ -n "$pid" ] && web_alive; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    local waited=0
    while pgrep -g "$pid" >/dev/null && [ "$waited" -lt 50 ]; do
      sleep 0.2
      waited=$((waited + 1))
    done
    if pgrep -g "$pid" >/dev/null; then
      kill -KILL -- "-$pid" 2>/dev/null || true
    fi
    say "stopped the dev site (process group $pid)"
  fi
  if db_exists "$DB"; then
    dropdb "$DB"
    say "dropped $DB"
  fi
  rm -f "$STATE" "$RUN_DIR"/*.log
  if [ -d "$EVIDENCE" ]; then say "evidence kept in $EVIDENCE"; fi
}

case "${1:-help}" in
launch | doctor | run | search | sql | page | cleanup)
  command=$1
  shift
  "$command" "$@"
  ;;
env)
  say "export PGHOST=$PGHOST DATABASE_URL=$URL"
  ;;
*)
  cat <<'EOF'
lcb-verify.sh launch [--web] [--empty|--fresh]  make the run's database (and dev site)
lcb-verify.sh doctor                            is this run's instance worth driving?
lcb-verify.sh search <search command's args>    npm run search on the run's database
lcb-verify.sh run <label> -- <command…>         any command but tests, against the run's database
lcb-verify.sh sql <label> '<statement>'         one SQL statement, as proof of what is stored
lcb-verify.sh page <path> [label]               a page's status, HTML and picture
lcb-verify.sh env                               the two variables, to eval for a shell
lcb-verify.sh cleanup                           stop the site, drop the database, keep evidence
EOF
  ;;
esac
