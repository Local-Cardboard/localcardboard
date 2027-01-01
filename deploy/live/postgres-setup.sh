#!/usr/bin/env bash
# Idempotent PostgreSQL 18 + PostGIS bare-box bootstrap, role setup, grants,
# role-specific environment files, and verification for Local Cardboard on Ubuntu 26.04.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PG_VERSION=18
PG_CLUSTER=main
PG_ETC_DIR="/etc/postgresql/${PG_VERSION}/${PG_CLUSTER}"
PG_CONF_DIR="${PG_ETC_DIR}/conf.d"
PG_MAIN_CONF="${PG_ETC_DIR}/postgresql.conf"
PG_HBA_CONF="${PG_ETC_DIR}/pg_hba.conf"
PG_IDENT_CONF="${PG_ETC_DIR}/pg_ident.conf"
PG_SERVICE="postgresql@${PG_VERSION}-${PG_CLUSTER}.service"
SYSTEMD_SYSTEM_DIR=/run/systemd/system

LCB_PG_DB="${LCB_PG_DB:-localcardboard}"
LCB_PG_HOST="${LCB_PG_HOST:-/run/postgresql}"
LCB_PG_PORT="${LCB_PG_PORT:-5432}"
LCB_ENV_DIR="${LCB_ENV_DIR:-/etc/lcb}"
LCB_MIGRATE_OWNERSHIP="${LCB_MIGRATE_OWNERSHIP:-0}"
LCB_REWRITE_ENV_FILES="${LCB_REWRITE_ENV_FILES:-0}"
LCB_API_SERVICE="${LCB_API_SERVICE:-lcb-player-api.service}"
LCB_API_HEALTH_URL="${LCB_API_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
LCB_API_HEALTH_TIMEOUT_SEC="${LCB_API_HEALTH_TIMEOUT_SEC:-15}"
API_RESTART_DIR=/var/lib/lcb-postgres-setup
API_RESTART_MARKER=

MANAGED_BEGIN="# BEGIN localcardboard managed"
MANAGED_END="# END localcardboard managed"
MANAGED_ENV_HEADER="# Managed by deploy/live/postgres-setup.sh."

fail() {
  printf 'postgres-setup: %s\n' "$*" >&2
  exit 1
}

info() {
  printf 'postgres-setup: %s\n' "$*"
}

validate_ident() {
  local label=$1 value=$2
  [[ $value =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] ||
    fail "invalid ${label} identifier: ${value}"
}

validate_ident "database" "$LCB_PG_DB"
[[ $LCB_PG_PORT =~ ^[1-9][0-9]{0,4}$ ]] || fail "invalid LCB_PG_PORT: ${LCB_PG_PORT}"
[[ $LCB_MIGRATE_OWNERSHIP == 0 || $LCB_MIGRATE_OWNERSHIP == 1 ]] ||
  fail "LCB_MIGRATE_OWNERSHIP must be 0 or 1"
[[ $LCB_REWRITE_ENV_FILES == 0 || $LCB_REWRITE_ENV_FILES == 1 ]] ||
  fail "LCB_REWRITE_ENV_FILES must be 0 or 1"
[[ $LCB_API_HEALTH_TIMEOUT_SEC =~ ^[1-9][0-9]{0,2}$ ]] ||
  fail "invalid LCB_API_HEALTH_TIMEOUT_SEC: ${LCB_API_HEALTH_TIMEOUT_SEC}"
[[ $LCB_API_SERVICE != */* && $LCB_API_SERVICE != -* ]] || fail "invalid LCB_API_SERVICE"

require_root() {
  [[ $EUID -eq 0 ]] || fail "subcommand '${1}' must run as root"
}

CLEANUP_PATHS=()
cleanup() {
  local p
  for p in "${CLEANUP_PATHS[@]}"; do
    [[ -n $p ]] && rm -rf -- "$p"
  done
}
trap cleanup EXIT

register_cleanup() {
  CLEANUP_PATHS+=("$1")
}

pg_exec() {
  if [[ ${LCB_PG_DIRECT:-0} == 1 ]]; then
    "$@"
  elif [[ $EUID -eq 0 ]]; then
    runuser -u postgres -- env -i \
      PATH=/usr/sbin:/usr/bin:/bin \
      LANG=C.UTF-8 \
      LC_ALL=C.UTF-8 \
      PGHOST="$LCB_PG_HOST" \
      PGPORT="$LCB_PG_PORT" \
      "$@"
  elif [[ $(id -un) == postgres ]]; then
    PGHOST="$LCB_PG_HOST" PGPORT="$LCB_PG_PORT" LANG=C.UTF-8 LC_ALL=C.UTF-8 "$@"
  else
    fail "run as root or postgres (or set LCB_PG_DIRECT=1 for direct libpq connections)"
  fi
}

psql_at() {
  local db=$1
  shift
  pg_exec psql -XqAt -v ON_ERROR_STOP=1 -d "$db" "$@"
}

wait_for_postgres() {
  local deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    if pg_exec pg_isready -q -h "$LCB_PG_HOST" -p "$LCB_PG_PORT"; then
      return 0
    fi
    sleep 0.2
  done
  fail "PostgreSQL did not become ready on ${LCB_PG_HOST}:${LCB_PG_PORT} within 30s"
}

# Installs src -> dst with explicit mode and ownership. Sets FILE_CHANGED=1 if
# content changed, FILE_CHANGED=0 if identical; fails fatally on write/chown/chmod error.
FILE_CHANGED=0
install_file_if_changed() {
  local src=$1 dst=$2 mode=$3 owner=$4 group=$5
  FILE_CHANGED=0
  if [[ -f $dst && ! -L $dst ]] && cmp -s "$src" "$dst"; then
    chown "${owner}:${group}" "$dst"
    chmod "$mode" "$dst"
    return 0
  fi
  install -m "$mode" -o "$owner" -g "$group" "$src" "$dst"
  FILE_CHANGED=1
}

# Replaces or inserts a managed block delimited by MANAGED_BEGIN / MANAGED_END.
# placement: "top" (for pg_hba.conf so rules match before catch-all) or "bottom" (pg_ident.conf).
upsert_managed_block() {
  local target=$1 placement=$2 mode=$3 owner=$4 group=$5 block=$6
  local tmp stripped
  tmp=$(mktemp)
  stripped=$(mktemp)
  register_cleanup "$tmp"
  register_cleanup "$stripped"

  if [[ -f $target ]]; then
    awk -v b="$MANAGED_BEGIN" -v e="$MANAGED_END" '
      $0 == b { inside = 1; next }
      $0 == e { inside = 0; next }
      !inside { print }
    ' "$target" >"$stripped"
  else
    : >"$stripped"
  fi

  if [[ $placement == top ]]; then
    {
      printf '%s\n%s\n%s\n' "$MANAGED_BEGIN" "$block" "$MANAGED_END"
      cat "$stripped"
    } >"$tmp"
  else
    {
      cat "$stripped"
      printf '%s\n%s\n%s\n' "$MANAGED_BEGIN" "$block" "$MANAGED_END"
    } >"$tmp"
  fi

  install_file_if_changed "$tmp" "$target" "$mode" "$owner" "$group"
}

role_database_url() {
  local role=$1
  if [[ $LCB_PG_PORT == 5432 ]]; then
    printf 'postgresql://%s@/%s?host=%s' "$role" "$LCB_PG_DB" "$LCB_PG_HOST"
  else
    printf 'postgresql://%s@/%s?host=%s&port=%s' "$role" "$LCB_PG_DB" "$LCB_PG_HOST" "$LCB_PG_PORT"
  fi
}

install_pins() {
  local tmp
  tmp=$(mktemp)
  register_cleanup "$tmp"

  install -d -m 755 /etc/needrestart/conf.d /etc/apt/apt.conf.d

  cat >"$tmp" <<'EOF'
# Managed by deploy/live/postgres-setup.sh.
# Prevent unattended package upgrades from surprise-restarting PostgreSQL or Local Cardboard units.
$nrconf{override_rc}{qr(^postgresql(@.*)?\.service$)} = 0;
$nrconf{override_rc}{qr(^lcb-.*\.service$)} = 0;
EOF
  install_file_if_changed "$tmp" /etc/needrestart/conf.d/60-localcardboard.conf 644 root root

  cat >"$tmp" <<'EOF'
// Managed by deploy/live/postgres-setup.sh.
// Hold PostgreSQL packages out of unattended-upgrades so restarts happen under operator control.
Unattended-Upgrade::Package-Blacklist {
  "postgresql-18";
  "postgresql-18-.*";
  "postgresql-common";
  "postgresql-client-18";
};
EOF
  install_file_if_changed "$tmp" /etc/apt/apt.conf.d/60localcardboard 644 root root
}

install_packages() {
  info "Installing postgresql-${PG_VERSION}, postgresql-${PG_VERSION}-postgis-3, and zstd"
  DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8 apt-get update -qq
  DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8 \
    apt-get install -y --no-install-recommends \
      "postgresql-${PG_VERSION}" \
      "postgresql-${PG_VERSION}-postgis-3" \
      zstd
}

ensure_cluster_running() {
  if ! pg_lsclusters -h | awk -v v="$PG_VERSION" -v c="$PG_CLUSTER" '$1 == v && $2 == c { found=1 } END { exit !found }'; then
    info "Creating ${PG_VERSION}/${PG_CLUSTER} cluster with C.UTF-8 / UTF8"
    pg_createcluster --locale=C.UTF-8 --encoding=UTF8 "$PG_VERSION" "$PG_CLUSTER" --start
  else
    # apt-get's systemd trigger can briefly interrupt the system bus right after package install.
    local try
    for try in 1 2 3 4 5; do
      if systemctl enable --now "$PG_SERVICE"; then
        break
      fi
      [[ $try -lt 5 ]] || fail "systemctl enable --now ${PG_SERVICE} failed after 5 attempts"
      sleep 0.5
    done
  fi
  wait_for_postgres

  # Verify the socket/port we are talking to actually belongs to cluster 18/main.
  local expected_port expected_datadir actual_port actual_datadir is_socket
  read -r expected_port expected_datadir < <(
    pg_lsclusters -h | awk -v v="$PG_VERSION" -v c="$PG_CLUSTER" '$1 == v && $2 == c { print $3, $6 }'
  )
  [[ -n ${expected_port:-} && -n ${expected_datadir:-} ]] ||
    fail "could not determine port/data_directory for cluster ${PG_VERSION}/${PG_CLUSTER}"

  actual_port=$(psql_at postgres -c "SELECT current_setting('port')")
  actual_datadir=$(psql_at postgres -c "SELECT current_setting('data_directory')")
  is_socket=$(psql_at postgres -c "SELECT inet_server_addr() IS NULL")
  [[ $is_socket == t ]] ||
    fail "connected over TCP instead of Unix socket (${LCB_PG_HOST}:${LCB_PG_PORT})"
  [[ $actual_port == "$expected_port" && $actual_datadir == "$expected_datadir" ]] ||
    fail "connected cluster (port=${actual_port}, data_directory=${actual_datadir}) does not match ${PG_VERSION}/${PG_CLUSTER} (port=${expected_port}, data_directory=${expected_datadir})"
}

# Checks that an existing database uses UTF8 encoding and exact C.UTF-8 locale
# (either PG 18 builtin C.UTF-8 or libc C.UTF-8 / C.utf8 — rejecting C/POSIX and
# non-C.UTF-8 locales such as en_US.UTF-8). Returns 0 if compatible, 1 otherwise.
check_db_locale_compatible() {
  local db=$1
  local meta
  meta=$(psql_at postgres -v db="$db" <<'SQL'
SELECT CASE
  WHEN pg_encoding_to_char(encoding) = 'UTF8'
   AND (
     (datlocprovider = 'b' AND datlocale IN ('C.UTF-8', 'C.utf8'))
     OR (
       datlocprovider = 'c'
       AND lower(replace(datcollate, '-', '')) = 'c.utf8'
       AND lower(replace(datctype, '-', '')) = 'c.utf8'
     )
   )
  THEN 'ok'
  ELSE format(
    'encoding=%s provider=%s collate=%s ctype=%s locale=%s',
    pg_encoding_to_char(encoding),
    datlocprovider,
    datcollate,
    datctype,
    coalesce(datlocale, '')
  )
END
FROM pg_catalog.pg_database
WHERE datname = :'db';
SQL
  )
  if [[ $meta != ok ]]; then
    printf '%s\n' "$meta"
    return 1
  fi
  local lowers
  lowers=$(psql_at "$db" -c "SELECT lower('Ω') = 'ω'")
  if [[ $lowers != t ]]; then
    printf "lower('Ω')='ω' returned %s\n" "$lowers"
    return 1
  fi
  return 0
}

# Returns the count of non-extension user objects in public/drizzle NOT owned by lcb_migrate.
count_foreign_owned_objects() {
  local db=$1
  psql_at "$db" <<'SQL'
SELECT (
  SELECT count(*)
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = c.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(c.relowner) <> 'lcb_migrate'
) + (
  SELECT count(*)
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = p.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(p.proowner) <> 'lcb_migrate'
) + (
  SELECT count(*)
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND t.typtype IN ('e', 'd')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = t.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(t.typowner) <> 'lcb_migrate'
);
SQL
}

# Percent-decodes %XX sequences in URI host/query segments, rejecting CR/LF/NUL.
percent_decode() {
  local input=$1 out="" hex ch
  while [[ $input =~ ^([^%]*)%([0-9A-Fa-f]{2})(.*)$ ]]; do
    out+="${BASH_REMATCH[1]}"
    hex="${BASH_REMATCH[2]^^}"
    if [[ $hex == 00 || $hex == 0A || $hex == 0D ]]; then
      return 1
    fi
    printf -v ch '%b' "\\x${hex}"
    out+="$ch"
    input="${BASH_REMATCH[3]}"
  done
  out+="$input"
  printf '%s' "$out"
}

# Returns 0 iff host_list is non-empty and every comma-separated host starts with '/'.
hosts_all_unix_sockets() {
  local host_list=$1
  [[ -n $host_list && $host_list != *, ]] || return 1
  local IFS=','
  local parts=() part
  read -r -a parts <<<"$host_list"
  (( ${#parts[@]} > 0 )) || return 1
  for part in "${parts[@]}"; do
    [[ $part == /* ]] || return 1
  done
  return 0
}

# Returns 0 iff DATABASE_URL connects exclusively over a Unix domain socket path (/...).
# Node `pg` and `postgres.js` use TCP for postgresql://user@127.0.0.1/db,
# postgresql://localhost/db, and postgresql:///db (without ?host=/...); only an explicit
# host starting with '/' (query ?host=/..., percent-encoded authority, or libpq host=/...)
# without hostaddr uses Unix sockets.
database_url_uses_unix_socket() {
  local url=$1
  [[ -n $url ]] || return 1

  if [[ ${url,,} =~ ^postgres(ql)?:// ]]; then
    local rest="${url#*://}"
    local before_hash="${rest%%#*}"
    local auth_and_path query=""
    if [[ $before_hash == *\?* ]]; then
      auth_and_path="${before_hash%%\?*}"
      query="${before_hash#*\?}"
    else
      auth_and_path="$before_hash"
    fi

    local authority="${auth_and_path%%/*}"
    local hostport="$authority"
    if [[ $authority == *@* ]]; then
      hostport="${authority##*@}"
    fi

    local auth_host=""
    if [[ -n $hostport ]]; then
      if [[ $hostport == \[* ]]; then
        # IPv6 literal in authority -> TCP unless overridden by ?host=/...
        auth_host=""
      else
        local IFS=','
        local raw_hosts=() seg h decoded_seg decoded_hosts=()
        read -r -a raw_hosts <<<"$hostport"
        if [[ $hostport == *, ]]; then
          raw_hosts+=("")
        fi
        for seg in "${raw_hosts[@]}"; do
          if [[ $seg == *:* ]]; then
            h="${seg%:*}"
          else
            h="$seg"
          fi
          decoded_seg=$(percent_decode "$h") || return 1
          decoded_hosts+=("$decoded_seg")
        done
        auth_host=$(IFS=','; printf '%s' "${decoded_hosts[*]}")
      fi
    fi

    local effective_host="$auth_host"
    local has_hostaddr=0
    if [[ -n $query ]]; then
      local IFS='&'
      local pairs=() pair k v
      read -r -a pairs <<<"$query"
      for pair in "${pairs[@]}"; do
        [[ -n $pair ]] || continue
        if [[ $pair == *=* ]]; then
          k="${pair%%=*}"
          v=$(percent_decode "${pair#*=}") || return 1
        else
          k="$pair"
          v=""
        fi
        case $k in
          host)
            effective_host="$v"
            ;;
          hostaddr)
            [[ -n $v ]] && has_hostaddr=1
            ;;
        esac
      done
    fi

    (( has_hostaddr == 0 )) || return 1
    hosts_all_unix_sockets "$effective_host"
    return $?
  fi

  # Libpq keyword=value conninfo string (e.g. "host=/run/postgresql dbname=localcardboard").
  local conn="$url" k v effective_host="" has_hostaddr=0
  while [[ $conn =~ ^[[:space:]]*([a-zA-Z_][a-zA-Z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$ ]]; do
    k="${BASH_REMATCH[1]}"
    conn="${BASH_REMATCH[2]}"
    if [[ $conn == \'* ]]; then
      conn="${conn#\'}"
      v=""
      local closed=0 c
      while [[ -n $conn ]]; do
        c="${conn:0:1}"
        conn="${conn:1}"
        if [[ $c == \\ && -n $conn ]]; then
          v+="${conn:0:1}"
          conn="${conn:1}"
        elif [[ $c == \' ]]; then
          closed=1
          break
        else
          v+="$c"
        fi
      done
      (( closed )) || return 1
    else
      if [[ $conn =~ ^([^[:space:]]+)(.*)$ ]]; then
        v="${BASH_REMATCH[1]}"
        conn="${BASH_REMATCH[2]}"
      else
        v=""
      fi
    fi
    case $k in
      host) effective_host="$v" ;;
      hostaddr) [[ -n $v ]] && has_hostaddr=1 ;;
    esac
  done
  [[ ! $conn =~ [^[:space:]] ]] || return 1
  (( has_hostaddr == 0 )) || return 1
  hosts_all_unix_sockets "$effective_host"
}

strip_env_quotes() {
  local val=$1
  val=${val%$'\r'}
  if [[ ( $val == \"*\" || $val == \'*\' ) && ${#val} -ge 2 ]]; then
    val="${val:1:${#val}-2}"
  fi
  printf '%s' "$val"
}

# Refuses socket-only cutover BEFORE touching PostgreSQL config or restarting Postgres if
# any retained env file under LCB_ENV_DIR would still attempt a TCP connection.
preflight_existing_env_files() {
  [[ -d $LCB_ENV_DIR ]] || return 0
  if [[ $LCB_REWRITE_ENV_FILES == 1 ]] && ! hosts_all_unix_sockets "$LCB_PG_HOST"; then
    fail "LCB_REWRITE_ENV_FILES=1 requires a Unix-socket LCB_PG_HOST starting with '/', got '${LCB_PG_HOST}'"
  fi

  local file dst line
  local has_db_url db_url has_pghost pghost has_pghostaddr pghostaddr
  for file in \
    database.env \
    database-import.env \
    database-publish.env \
    database-monitor.env \
    database-backup.env; do
    dst="${LCB_ENV_DIR}/${file}"
    if [[ -L $dst ]]; then
      fail "refusing to manage symlinked environment file: ${dst}"
    fi
    [[ -f $dst ]] || continue

    if [[ $LCB_REWRITE_ENV_FILES == 1 ]]; then
      continue
    fi

    has_db_url=0
    db_url=""
    has_pghost=0
    pghost=""
    has_pghostaddr=0
    pghostaddr=""
    while IFS= read -r line || [[ -n $line ]]; do
      line=${line%$'\r'}
      [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
      if [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?DATABASE_URL=(.*)$ ]]; then
        has_db_url=1
        db_url=$(strip_env_quotes "${BASH_REMATCH[2]}")
      elif [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?PGHOST=(.*)$ ]]; then
        has_pghost=1
        pghost=$(strip_env_quotes "${BASH_REMATCH[2]}")
      elif [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?PGHOSTADDR=(.*)$ ]]; then
        has_pghostaddr=1
        pghostaddr=$(strip_env_quotes "${BASH_REMATCH[2]}")
      fi
    done <"$dst"

    if (( has_pghostaddr )) && [[ -n $pghostaddr ]]; then
      fail "existing ${dst} sets PGHOSTADDR (TCP) and will be retained (LCB_REWRITE_ENV_FILES != 1); disabling TCP (listen_addresses = '') would break connections. Switch ${dst} to a Unix-socket DATABASE_URL (?host=${LCB_PG_HOST}) or re-run with LCB_REWRITE_ENV_FILES=1"
    fi
    if (( has_db_url )); then
      if ! database_url_uses_unix_socket "$db_url"; then
        fail "existing ${dst} has a non-Unix-socket DATABASE_URL and will be retained (LCB_REWRITE_ENV_FILES != 1); disabling TCP (listen_addresses = '') would break connections. Switch ${dst} to a Unix-socket URL (?host=${LCB_PG_HOST}) or re-run with LCB_REWRITE_ENV_FILES=1"
      fi
    elif [[ $file == database.env ]]; then
      if (( ! has_pghost )) || ! hosts_all_unix_sockets "$pghost"; then
        fail "existing ${dst} does not specify a Unix-socket DATABASE_URL and will be retained (LCB_REWRITE_ENV_FILES != 1); switch ${dst} to a Unix-socket URL (?host=${LCB_PG_HOST}) or re-run with LCB_REWRITE_ENV_FILES=1"
      fi
    elif (( has_pghost )) && ! hosts_all_unix_sockets "$pghost"; then
      fail "existing ${dst} sets a non-Unix-socket PGHOST and will be retained (LCB_REWRITE_ENV_FILES != 1); switch ${dst} to a Unix-socket URL (?host=${LCB_PG_HOST}) or re-run with LCB_REWRITE_ENV_FILES=1"
    fi
  done
}

# Preflights retained env files plus an existing database's encoding, exact C.UTF-8 locale,
# and application object ownership BEFORE modifying PostgreSQL configs, HBA/ident, restarts,
# roles, or ACLs.
PREFLIGHT_DB_EXISTS=0
preflight_existing_database() {
  preflight_existing_env_files

  PREFLIGHT_DB_EXISTS=$(psql_at postgres -v db="$LCB_PG_DB" \
    <<<"SELECT count(*) FROM pg_catalog.pg_database WHERE datname = :'db'")

  if [[ $PREFLIGHT_DB_EXISTS == 0 ]]; then
    return 0
  fi

  local locale_diag=""
  if ! locale_diag=$(check_db_locale_compatible "$LCB_PG_DB"); then
    fail "existing database '${LCB_PG_DB}' has incompatible encoding/locale (${locale_diag}); expected UTF8 with C.UTF-8 locale. Refusing to mutate."
  fi

  local foreign_objs
  foreign_objs=$(count_foreign_owned_objects "$LCB_PG_DB")
  if [[ $foreign_objs != 0 && $LCB_MIGRATE_OWNERSHIP != 1 ]]; then
    fail "existing database '${LCB_PG_DB}' has ${foreign_objs} application object(s) not owned by lcb_migrate; re-run with LCB_MIGRATE_OWNERSHIP=1 to explicitly transfer ownership"
  fi
}

install_postgres_config() {
  local tuning_src="${SCRIPT_DIR}/postgresql-localcardboard.conf"
  [[ -f $tuning_src ]] || fail "missing tuning config: ${tuning_src}"

  local tmp listen
  tmp=$(mktemp)
  register_cleanup "$tmp"
  cat >"$tmp" <<'EOF'
# Managed by deploy/live/postgres-setup.sh.
# Listen strictly on the local Unix domain socket (/run/postgresql); no TCP sockets.
listen_addresses = ''
EOF
  listen=$(psql_at postgres -c "SELECT current_setting('listen_addresses')")
  if [[ -n $listen ]] || ! cmp -s "$tmp" "${PG_CONF_DIR}/localcardboard-socket.conf"; then
    mark_api_restart_pending needs-grants
  fi

  install -d -m 755 -o postgres -g postgres "$PG_CONF_DIR"
  if [[ -f $PG_MAIN_CONF ]] && ! grep -Eq "^[[:space:]]*include_dir[[:space:]]*=[[:space:]]*'conf\.d'" "$PG_MAIN_CONF"; then
    printf "\ninclude_dir = 'conf.d'\n" >>"$PG_MAIN_CONF"
  fi

  local needs_restart=0 needs_reload=0
  install_file_if_changed "$tuning_src" "${PG_CONF_DIR}/localcardboard.conf" 644 postgres postgres
  (( FILE_CHANGED )) && needs_restart=1
  install_file_if_changed "$tmp" "${PG_CONF_DIR}/localcardboard-socket.conf" 644 postgres postgres
  (( FILE_CHANGED )) && needs_restart=1

  # Peer identity map so Linux user `lcb` can authenticate as each dedicated least-privilege
  # runtime role over Unix socket without passwords and without giving `lcb` backup/admin rights.
  local ident_block hba_block
  ident_block=$(cat <<'EOF'
lcb_peer  lcb       lcb_api
lcb_peer  lcb       lcb_import
lcb_peer  lcb       lcb_publish
lcb_peer  lcb       lcb_monitor
lcb_peer  lcb       lcb_backup
lcb_peer  lcb       lcb
lcb_peer  postgres  lcb_migrate
EOF
  )
  upsert_managed_block "$PG_IDENT_CONF" bottom 640 postgres postgres "$ident_block"
  (( FILE_CHANGED )) && needs_reload=1

  hba_block="local  ${LCB_PG_DB}  lcb_api,lcb_import,lcb_publish,lcb_monitor,lcb_backup,lcb,lcb_migrate  peer  map=lcb_peer"
  upsert_managed_block "$PG_HBA_CONF" top 640 postgres postgres "$hba_block"
  (( FILE_CHANGED )) && needs_reload=1

  local pending
  pending=$(psql_at postgres -c "
    SELECT count(*) FROM pg_settings
    WHERE name IN ('jit', 'shared_buffers', 'work_mem', 'maintenance_work_mem', 'listen_addresses')
      AND pending_restart
  ")
  if [[ $needs_restart == 1 || $pending != 0 || -n $listen ]]; then
    info "Restarting ${PG_SERVICE} to apply configuration"
    systemctl restart "$PG_SERVICE"
    wait_for_postgres
  elif [[ $needs_reload == 1 ]]; then
    info "Reloading PostgreSQL authentication configuration"
    psql_at postgres -c "SELECT pg_reload_conf();" >/dev/null
  fi
}

install_role_env_files() {
  local restart_phase=$1
  if [[ ! -d $LCB_ENV_DIR ]]; then
    install -d -m 755 -o root -g root "$LCB_ENV_DIR"
  fi

  local tmp
  tmp=$(mktemp)
  register_cleanup "$tmp"

  local entry file role dst first_line url
  for entry in \
    "database.env:lcb_api" \
    "database-import.env:lcb_import" \
    "database-publish.env:lcb_publish" \
    "database-monitor.env:lcb_monitor" \
    "database-backup.env:lcb_backup"; do
    file=${entry%%:*}
    role=${entry#*:}
    dst="${LCB_ENV_DIR}/${file}"
    url=$(role_database_url "$role")

    if [[ -L $dst ]]; then
      fail "refusing to manage symlinked environment file: ${dst}"
    fi
    if [[ -f $dst ]]; then
      first_line=$(head -n 1 "$dst" || true)
      if [[ $first_line != "$MANAGED_ENV_HEADER" ]]; then
        if [[ $LCB_REWRITE_ENV_FILES == 1 ]]; then
          info "Rewriting existing ${dst} to canonical Unix-socket DATABASE_URL (LCB_REWRITE_ENV_FILES=1)"
        else
          info "Preserving operator-customized ${dst} (not managed by postgres-setup.sh)"
          continue
        fi
      fi
    fi

    printf '%s\nDATABASE_URL=%s\n' "$MANAGED_ENV_HEADER" "$url" >"$tmp"
    if [[ $file == database.env ]] && ! cmp -s "$tmp" "$dst"; then
      mark_api_restart_pending "$restart_phase" env-files
    fi
    install_file_if_changed "$tmp" "$dst" 600 root root
  done
}

health_response_postgres_ok() {
  local body=$1
  if command -v jq >/dev/null 2>&1; then
    jq -es 'length == 1 and any(.[0].checks[]?; .name == "postgres" and .status == "ok")' <<<"$body" >/dev/null 2>&1
  elif command -v node >/dev/null 2>&1; then
    node -e '
      try {
        const r = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        process.exit(
          Array.isArray(r.checks) &&
            r.checks.some((c) => c && c.name === "postgres" && c.status === "ok")
            ? 0
            : 1,
        );
      } catch {
        process.exit(1);
      }
    ' <<<"$body"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, sys
try:
    r = json.load(sys.stdin)
    checks = r.get("checks")
    sys.exit(0 if isinstance(checks, list) and any(isinstance(c, dict) and c.get("name") == "postgres" and c.get("status") == "ok" for c in checks) else 1)
except Exception:
    sys.exit(1)
' <<<"$body"
  else
    grep -qE '"name"[[:space:]]*:[[:space:]]*"postgres"[^{}]*"status"[[:space:]]*:[[:space:]]*"ok"' <<<"$body"
  fi
}

API_WAS_ACTIVE=0
record_running_api_state() {
  API_WAS_ACTIVE=0
  command -v systemctl >/dev/null 2>&1 || return 0
  local state
  state=$(systemctl is-active "$LCB_API_SERVICE" 2>/dev/null || true)
  case $state in
    active|activating|reloading) API_WAS_ACTIVE=1 ;;
  esac
}

# LCB_ENV_DIR may be a staging directory. Check the selected unit's effective
# EnvironmentFile paths (including drop-ins) without reading any of their values.
api_uses_database_env() {
  local files target path
  files=$(systemctl show --property=EnvironmentFiles --value "$LCB_API_SERVICE") ||
    fail "cannot read EnvironmentFiles for ${LCB_API_SERVICE}"
  target=$(realpath -m -- "${LCB_ENV_DIR}/database.env") || fail "cannot resolve database.env"
  while IFS= read -r path; do
    path=${path%" (ignore_errors="*}
    [[ $path == /* ]] || continue
    [[ $(realpath -m -- "$path") == "$target" ]] && return 0
  done <<<"$files"
  return 1
}

# A short name, an alias and the primary service name must all find the same
# pending restart, including on a retry where no files need to change.
prepare_api_cutover() {
  local command=$1 id
  if [[ $command == verify && ! -d $API_RESTART_DIR ]]; then
    return 0
  fi
  # In a chroot SYSTEMD_OFFLINE=1 can make systemctl succeed without printing an Id.
  if ! id=$(systemctl show --property=Id --value "$LCB_API_SERVICE" 2>/dev/null) || [[ -z $id ]]; then
    # Offline env generation has no service to restart. Never ignore saved state
    # or a manager failure on a running systemd host.
    if [[ $command == env-files && ! -d $SYSTEMD_SYSTEM_DIR && ! -e $API_RESTART_DIR ]]; then
      return 0
    fi
    fail "cannot resolve systemd Id for ${LCB_API_SERVICE}"
  fi
  [[ $id == ?*.service && $id != -* && $id != */* && $id != *[[:space:]]* ]] ||
    fail "invalid systemd Id for ${LCB_API_SERVICE}"
  LCB_API_SERVICE=$id
  API_RESTART_MARKER="${API_RESTART_DIR}/${id}.restart-pending"

  # Serialize marker checks, config writes and restarts across invocations.
  if [[ $command != verify ]]; then
    install -d -m 700 -- "$API_RESTART_DIR"
  fi
  exec 9<"$API_RESTART_DIR"
  flock -n -x 9 || fail "another PostgreSQL cutover is in progress"
  if [[ $command == env-files && -f $API_RESTART_MARKER ]] && api_uses_database_env; then
    require_restart_ready
  fi
}

write_restart_phase() {
  local tmp
  tmp=$(mktemp "${API_RESTART_DIR}/.restart-XXXXXXXX")
  register_cleanup "$tmp"
  printf '%s\n' "$1" >"$tmp"
  sync -- "$tmp"
  mv -T -- "$tmp" "$API_RESTART_MARKER"
  sync -- "$API_RESTART_DIR" "${API_RESTART_DIR%/*}"
}

require_restart_ready() {
  # Empty (legacy) or unrecognized markers also require a full install.
  [[ $(<"$API_RESTART_MARKER") == ready ]] ||
    fail "${LCB_API_SERVICE} is waiting for database grants; rerun install before restarting"
}

# Persist the restart phase before changing either file. Only install can
# advance needs-grants to ready, after the grants transaction has committed.
mark_api_restart_pending() {
  [[ -n $API_RESTART_MARKER && ! -f $API_RESTART_MARKER ]] || return 0
  (( API_WAS_ACTIVE )) || record_running_api_state
  (( API_WAS_ACTIVE )) || return 0
  if [[ ${2:-} == env-files ]]; then
    api_uses_database_env || return 0
  fi
  write_restart_phase "$1"
}

restart_running_api_if_needed() {
  [[ -f $API_RESTART_MARKER ]] || return 0
  # An unrelated staging run must not consume a pending live restart.
  if [[ ${1:-} == env-files ]]; then
    api_uses_database_env || return 0
  fi
  require_restart_ready

  info "Restarting running ${LCB_API_SERVICE} after PostgreSQL/database.env cutover"
  systemctl restart "$LCB_API_SERVICE"
  systemctl is-active --quiet "$LCB_API_SERVICE" ||
    fail "${LCB_API_SERVICE} is not active after cutover restart"

  if ! command -v curl >/dev/null 2>&1; then
    fail "curl is required to verify ${LCB_API_SERVICE} health at ${LCB_API_HEALTH_URL} after cutover restart"
  fi

  local deadline=$((SECONDS + LCB_API_HEALTH_TIMEOUT_SEC))
  local body=""
  while (( SECONDS <= deadline )); do
    if body=$(curl -qfsS --noproxy '*' --max-time 4 "$LCB_API_HEALTH_URL" 2>/dev/null) \
      && health_response_postgres_ok "$body" \
      && systemctl is-active --quiet "$LCB_API_SERVICE"; then
      rm -- "$API_RESTART_MARKER"
      sync -- "$API_RESTART_DIR"
      info "${LCB_API_SERVICE} passed PostgreSQL health check (${LCB_API_HEALTH_URL})"
      return 0
    fi
    sleep 0.25
  done
  fail "${LCB_API_SERVICE} failed PostgreSQL health check at ${LCB_API_HEALTH_URL} within ${LCB_API_HEALTH_TIMEOUT_SEC}s after cutover restart"
}

transfer_object_ownership() {
  local db=$1
  psql_at "$db" <<'SQL'
BEGIN;

DO $$
DECLARE
  obj record;
BEGIN
  FOR obj IN
    SELECT n.nspname AS sch, c.relname AS rel, c.relkind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.objid = c.oid AND d.deptype = 'e'
      )
      -- Exclude owned/identity sequences; altering their owning table transfers them atomically.
      AND NOT (
        c.relkind = 'S' AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_class'::regclass
            AND d.objid = c.oid
            AND d.deptype IN ('a', 'i')
        )
      )
      AND pg_get_userbyid(c.relowner) <> 'lcb_migrate'
    ORDER BY n.nspname, c.relkind, c.relname
  LOOP
    CASE obj.relkind
      WHEN 'm' THEN EXECUTE format('ALTER MATERIALIZED VIEW %I.%I OWNER TO lcb_migrate', obj.sch, obj.rel);
      WHEN 'v' THEN EXECUTE format('ALTER VIEW %I.%I OWNER TO lcb_migrate', obj.sch, obj.rel);
      WHEN 'S' THEN EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO lcb_migrate', obj.sch, obj.rel);
      ELSE          EXECUTE format('ALTER TABLE %I.%I OWNER TO lcb_migrate', obj.sch, obj.rel);
    END CASE;
  END LOOP;

  FOR obj IN
    SELECT n.nspname AS sch, p.proname AS fn, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.objid = p.oid AND d.deptype = 'e'
      )
      AND pg_get_userbyid(p.proowner) <> 'lcb_migrate'
    ORDER BY n.nspname, p.proname, args
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%I(%s) OWNER TO lcb_migrate', obj.sch, obj.fn, obj.args);
  END LOOP;

  FOR obj IN
    SELECT n.nspname AS sch, t.typname AS typ
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND t.typtype IN ('e', 'd')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.objid = t.oid AND d.deptype = 'e'
      )
      AND pg_get_userbyid(t.typowner) <> 'lcb_migrate'
    ORDER BY n.nspname, t.typname
  LOOP
    EXECUTE format('ALTER TYPE %I.%I OWNER TO lcb_migrate', obj.sch, obj.typ);
  END LOOP;
END
$$;

COMMIT;
SQL
}

setup_roles_and_db() {
  info "Preflighting database '${LCB_PG_DB}' and ensuring least-privilege roles"
  preflight_existing_database

  psql_at postgres <<'SQL'
BEGIN;

-- BEGIN LCB_RECONCILE_ROLES_SQL
DO $$
DECLARE
  migrate_role   text := COALESCE(NULLIF(current_setting('lcb.migrate_role', true), ''), 'lcb_migrate');
  api_role       text := COALESCE(NULLIF(current_setting('lcb.api_role', true), ''), 'lcb_api');
  import_role    text := COALESCE(NULLIF(current_setting('lcb.import_role', true), ''), 'lcb_import');
  publisher_role text := COALESCE(NULLIF(current_setting('lcb.publisher_role', true), ''), 'lcb_publish');
  monitor_role   text := COALESCE(NULLIF(current_setting('lcb.monitor_role', true), ''), 'lcb_monitor');
  backup_role    text := COALESCE(NULLIF(current_setting('lcb.backup_role', true), ''), 'lcb_backup');
  service_login  text := COALESCE(NULLIF(current_setting('lcb.service_login', true), ''), 'lcb');
  managed_roles  text[] := ARRAY[
    migrate_role,
    api_role,
    import_role,
    publisher_role,
    monitor_role,
    backup_role,
    service_login
  ];
  r              text;
  grp            text;
  grantee        text;
BEGIN
  FOREACH r IN ARRAY managed_roles LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT',
        r
      );
    ELSE
      EXECUTE format(
        'ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT',
        r
      );
    END IF;
  END LOOP;

  -- Reconcile role memberships across ALL 7 managed roles: strip every membership in any
  -- other role except the two intended edges (api_role -> service_login, pg_read_all_data -> backup_role).
  FOR grp, grantee IN
    SELECT g.rolname, m.rolname
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles g ON g.oid = am.roleid
    JOIN pg_catalog.pg_roles m ON m.oid = am.member
    WHERE m.rolname = ANY(managed_roles)
      AND NOT (g.rolname = api_role AND m.rolname = service_login)
      AND NOT (g.rolname = 'pg_read_all_data' AND m.rolname = backup_role)
    ORDER BY g.rolname, m.rolname
  LOOP
    EXECUTE format('REVOKE %I FROM %I', grp, grantee);
  END LOOP;

  EXECUTE format('GRANT pg_read_all_data TO %I', backup_role);
  EXECUTE format('GRANT %I TO %I', api_role, service_login);
END
$$;
-- END LCB_RECONCILE_ROLES_SQL

COMMIT;
SQL

  if [[ $PREFLIGHT_DB_EXISTS == 0 ]]; then
    info "Creating database '${LCB_PG_DB}' (UTF8 / PG 18 builtin C.UTF-8, owner lcb_migrate)"
    psql_at postgres -v db="$LCB_PG_DB" <<'SQL'
CREATE DATABASE :"db"
  WITH OWNER = lcb_migrate
       TEMPLATE = template0
       ENCODING = 'UTF8'
       LOCALE_PROVIDER = builtin
       BUILTIN_LOCALE = 'C.UTF-8';
SQL
  else
    psql_at postgres -v db="$LCB_PG_DB" <<<'ALTER DATABASE :"db" OWNER TO lcb_migrate;'
  fi

  psql_at postgres -v db="$LCB_PG_DB" <<'SQL'
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT ALL ON DATABASE :"db" TO lcb_migrate;
-- Grant CONNECT to all runtime roles immediately so fresh installs (prior to db:migrate
-- and grants.sql) pass socket peer-auth probes without opening TEMP or table access.
GRANT CONNECT ON DATABASE :"db"
  TO lcb, lcb_api, lcb_import, lcb_publish, lcb_monitor, lcb_backup;
SQL

  psql_at "$LCB_PG_DB" <<'SQL'
BEGIN;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO lcb_migrate;
GRANT USAGE, CREATE ON SCHEMA public TO lcb_migrate;

CREATE SCHEMA IF NOT EXISTS drizzle AUTHORIZATION lcb_migrate;
ALTER SCHEMA drizzle OWNER TO lcb_migrate;
REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA drizzle TO lcb_migrate;

CREATE EXTENSION IF NOT EXISTS postgis SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;

GRANT EXECUTE ON FUNCTION pg_catalog.pg_logical_emit_message(boolean, text, text, boolean)
  TO lcb_migrate;

COMMIT;
SQL

  if [[ $PREFLIGHT_DB_EXISTS != 0 && $LCB_MIGRATE_OWNERSHIP == 1 ]]; then
    info "Transferring existing non-extension application objects in '${LCB_PG_DB}' to lcb_migrate"
    transfer_object_ownership "$LCB_PG_DB"
  fi
}

apply_grants() {
  local grants_sql="${SCRIPT_DIR}/grants.sql"
  [[ -f $grants_sql ]] || fail "missing grants file: ${grants_sql}"

  local vars=()
  if [[ -n ${LCB_API_ROLE:-} ]]; then
    validate_ident "api_role" "$LCB_API_ROLE"
    vars+=(-v "api_role=${LCB_API_ROLE}")
  fi
  if [[ -n ${LCB_IMPORT_ROLE:-} ]]; then
    validate_ident "import_role" "$LCB_IMPORT_ROLE"
    vars+=(-v "import_role=${LCB_IMPORT_ROLE}")
  fi
  if [[ -n ${LCB_PUBLISHER_ROLE:-} ]]; then
    validate_ident "publisher_role" "$LCB_PUBLISHER_ROLE"
    vars+=(-v "publisher_role=${LCB_PUBLISHER_ROLE}")
  fi
  if [[ -n ${LCB_MONITOR_ROLE:-} ]]; then
    validate_ident "monitor_role" "$LCB_MONITOR_ROLE"
    vars+=(-v "monitor_role=${LCB_MONITOR_ROLE}")
  fi
  if [[ -n ${LCB_BACKUP_ROLE:-} ]]; then
    validate_ident "backup_role" "$LCB_BACKUP_ROLE"
    vars+=(-v "backup_role=${LCB_BACKUP_ROLE}")
  fi
  if [[ -n ${LCB_SERVICE_LOGIN:-} ]]; then
    validate_ident "service_login" "$LCB_SERVICE_LOGIN"
    vars+=(-v "service_login=${LCB_SERVICE_LOGIN}")
  fi

  info "Applying least-privilege grants from ${grants_sql} to '${LCB_PG_DB}'"
  pg_exec psql -X -v ON_ERROR_STOP=1 -d "$LCB_PG_DB" "${vars[@]}" <"$grants_sql"
}

verify_setup() {
  [[ ! -f $API_RESTART_MARKER ]] ||
    fail "${LCB_API_SERVICE} restart and PostgreSQL health check still pending; rerun install"
  local failures=0
  check_eq() {
    local label=$1 actual=$2 expected=$3
    if [[ $actual == "$expected" ]]; then
      printf '  OK   %s (%s)\n' "$label" "$actual"
    else
      printf '  FAIL %s: got %q, expected %q\n' "$label" "$actual" "$expected" >&2
      failures=$((failures + 1))
    fi
  }

  info "Verifying PostgreSQL 18 + PostGIS setup on database '${LCB_PG_DB}'"

  local version_num
  version_num=$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('server_version_num')::int")
  if (( version_num >= 180000 && version_num < 190000 )); then
    printf '  OK   PostgreSQL major version 18 (server_version_num=%s)\n' "$version_num"
  else
    printf '  FAIL PostgreSQL major version 18: got server_version_num=%s\n' "$version_num" >&2
    failures=$((failures + 1))
  fi

  local locale_diag="ok"
  if ! locale_diag=$(check_db_locale_compatible "$LCB_PG_DB"); then
    printf '  FAIL UTF8 + C.UTF-8 locale: %s\n' "$locale_diag" >&2
    failures=$((failures + 1))
  else
    printf '  OK   UTF8 encoding and C.UTF-8 locale (lower(Ω)=ω)\n'
  fi

  check_eq "postgis extension" "$(psql_at "$LCB_PG_DB" -c "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis')")" "t"
  check_eq "pg_trgm extension" "$(psql_at "$LCB_PG_DB" -c "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm')")" "t"
  check_eq "Unix socket connection (inet_server_addr() IS NULL)" "$(psql_at "$LCB_PG_DB" -c "SELECT inet_server_addr() IS NULL")" "t"
  check_eq "listen_addresses socket-only" "$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('listen_addresses')")" ""
  check_eq "jit" "$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('jit')")" "off"
  check_eq "shared_buffers" "$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('shared_buffers')")" "2GB"
  check_eq "work_mem" "$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('work_mem')")" "16MB"
  check_eq "maintenance_work_mem" "$(psql_at "$LCB_PG_DB" -c "SELECT current_setting('maintenance_work_mem')")" "128MB"
  check_eq "no pending_restart on tuned settings" "$(psql_at "$LCB_PG_DB" -c "
    SELECT count(*) FROM pg_settings
    WHERE name IN ('jit', 'shared_buffers', 'work_mem', 'maintenance_work_mem', 'listen_addresses')
      AND pending_restart
  ")" "0"

  check_eq "database owner" "$(psql_at "$LCB_PG_DB" -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()")" "lcb_migrate"
  check_eq "public schema owner" "$(psql_at "$LCB_PG_DB" -c "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public'")" "lcb_migrate"
  check_eq "drizzle schema owner" "$(psql_at "$LCB_PG_DB" -c "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'drizzle'")" "lcb_migrate"
  check_eq "zero foreign-owned application objects" "$(count_foreign_owned_objects "$LCB_PG_DB")" "0"
  check_eq "lcb_migrate pg_logical_emit_message execute" "$(psql_at "$LCB_PG_DB" -c "SELECT has_function_privilege('lcb_migrate', 'pg_catalog.pg_logical_emit_message(boolean, text, text, boolean)', 'EXECUTE')")" "t"
  check_eq "lcb_backup pg_read_all_data membership" "$(psql_at "$LCB_PG_DB" -c "SELECT pg_has_role('lcb_backup', 'pg_read_all_data', 'MEMBER')")" "t"
  check_eq "lcb inherits lcb_api" "$(psql_at "$LCB_PG_DB" -c "SELECT pg_has_role('lcb', 'lcb_api', 'USAGE')")" "t"
  check_eq "zero unauthorized role memberships across all 7 managed roles" "$(psql_at "$LCB_PG_DB" -c "
    SELECT count(*) = 0
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles g ON g.oid = am.roleid
    JOIN pg_catalog.pg_roles m ON m.oid = am.member
    WHERE m.rolname IN ('lcb_migrate', 'lcb_api', 'lcb_import', 'lcb_publish', 'lcb_monitor', 'lcb_backup', 'lcb')
      AND NOT (g.rolname = 'lcb_api' AND m.rolname = 'lcb')
      AND NOT (g.rolname = 'pg_read_all_data' AND m.rolname = 'lcb_backup')
  ")" "t"

  # Effective privilege checks: ensure non-import roles & default `lcb` lack DB TEMP,
  # and (once migrated) verify strict effective privilege boundaries for every runtime role.
  local r_temp
  for r_temp in lcb lcb_api lcb_publish lcb_monitor lcb_backup; do
    check_eq "${r_temp} lacks DB TEMP" "$(psql_at "$LCB_PG_DB" -v r="$r_temp" <<<"SELECT NOT has_database_privilege(:'r', current_database(), 'TEMP')")" "t"
  done

  if [[ $(psql_at "$LCB_PG_DB" -c "SELECT to_regclass('public.shop') IS NOT NULL") == t ]]; then
    local player_role
    for player_role in lcb lcb_api; do
      check_eq "${player_role} effective privileges exclude import_run/shop_click read & stock writes" "$(psql_at "$LCB_PG_DB" -v r="$player_role" <<'SQL'
SELECT NOT (
  has_table_privilege(:'r', 'public.import_run', 'SELECT')
  OR has_table_privilege(:'r', 'public.shop_click', 'SELECT')
  OR has_table_privilege(:'r', 'public.stock_line', 'INSERT')
  OR has_table_privilege(:'r', 'public.stock_line', 'UPDATE')
  OR has_table_privilege(:'r', 'public.stock_line', 'DELETE')
);
SQL
      )" "t"
    done

    check_eq "lcb_monitor effective privileges are strictly read-only and exclude import_run.error" "$(psql_at "$LCB_PG_DB" <<'SQL'
SELECT NOT (
  has_table_privilege('lcb_monitor', 'public.search_publication', 'INSERT')
  OR has_table_privilege('lcb_monitor', 'public.search_publication', 'UPDATE')
  OR has_column_privilege('lcb_monitor', 'public.search_publication', 'published_revision', 'UPDATE')
  OR has_column_privilege('lcb_monitor', 'public.search_publication', 'generation', 'UPDATE')
  OR has_table_privilege('lcb_monitor', 'public.search_publication', 'DELETE')
  OR has_table_privilege('lcb_monitor', 'public.import_run', 'INSERT')
  OR has_table_privilege('lcb_monitor', 'public.import_run', 'UPDATE')
  OR has_column_privilege('lcb_monitor', 'public.import_run', 'published_at', 'UPDATE')
  OR has_table_privilege('lcb_monitor', 'public.stock_line', 'INSERT')
  OR has_table_privilege('lcb_monitor', 'public.shop_click', 'INSERT')
  OR has_column_privilege('lcb_monitor', 'public.import_run', 'error', 'SELECT')
);
SQL
    )" "t"

    check_eq "lcb_backup effective privileges are strictly read-only" "$(psql_at "$LCB_PG_DB" <<'SQL'
SELECT NOT (
  has_table_privilege('lcb_backup', 'public.search_publication', 'UPDATE')
  OR has_column_privilege('lcb_backup', 'public.search_publication', 'published_revision', 'UPDATE')
  OR has_table_privilege('lcb_backup', 'public.stock_line', 'INSERT')
  OR has_table_privilege('lcb_backup', 'public.shop_click', 'INSERT')
  OR has_table_privilege('lcb_backup', 'public.import_run', 'INSERT')
  OR has_column_privilege('lcb_backup', 'public.import_run', 'published_at', 'UPDATE')
  OR has_table_privilege('lcb_backup', 'public.deck_submission', 'DELETE')
);
SQL
    )" "t"

    check_eq "lcb_publish effective privileges exclude stock/click writes and import_run.error" "$(psql_at "$LCB_PG_DB" <<'SQL'
SELECT NOT (
  has_table_privilege('lcb_publish', 'public.stock_line', 'INSERT')
  OR has_table_privilege('lcb_publish', 'public.stock_line', 'UPDATE')
  OR has_table_privilege('lcb_publish', 'public.shop_click', 'INSERT')
  OR has_column_privilege('lcb_publish', 'public.import_run', 'error', 'SELECT')
);
SQL
    )" "t"

    check_eq "lcb_import effective privileges exclude shop_click/deck_submission/moxfield_pace and import_run.error update" "$(psql_at "$LCB_PG_DB" <<'SQL'
SELECT NOT (
  has_table_privilege('lcb_import', 'public.shop_click', 'SELECT')
  OR has_table_privilege('lcb_import', 'public.shop_click', 'INSERT')
  OR has_table_privilege('lcb_import', 'public.deck_submission', 'SELECT')
  OR has_table_privilege('lcb_import', 'public.moxfield_pace', 'SELECT')
  OR has_column_privilege('lcb_import', 'public.import_run', 'error', 'UPDATE')
);
SQL
    )" "t"
  fi

  local role
  for role in lcb_migrate lcb_api lcb_import lcb_publish lcb_monitor lcb_backup lcb; do
    local flags
    flags=$(psql_at "$LCB_PG_DB" -v r="$role" <<'SQL'
SELECT CASE
  WHEN count(*) = 0 THEN 'missing'
  WHEN bool_and(
    NOT rolsuper
    AND NOT rolcreatedb
    AND NOT rolcreaterole
    AND NOT rolreplication
    AND NOT rolbypassrls
  ) THEN 'least-privilege'
  ELSE 'over-privileged'
END
FROM pg_roles WHERE rolname = :'r';
SQL
    )
    check_eq "role ${role}" "$flags" "least-privilege"
  done

  if [[ -f $PG_IDENT_CONF ]]; then
    check_eq "lcb_peer ident map loaded cleanly" "$(psql_at "$LCB_PG_DB" <<'SQL'
-- BEGIN LCB_VERIFY_IDENT_SQL
SELECT count(*) = 7
FROM pg_ident_file_mappings
WHERE map_name = 'lcb_peer'
  AND error IS NULL
  AND (
    (sys_name = 'lcb' AND pg_username IN ('lcb_api', 'lcb_import', 'lcb_publish', 'lcb_monitor', 'lcb_backup', 'lcb'))
    OR (sys_name = 'postgres' AND pg_username = 'lcb_migrate')
  );
-- END LCB_VERIFY_IDENT_SQL
SQL
    )" "t"
  fi

  if [[ -f $PG_HBA_CONF ]]; then
    check_eq "lcb_peer hba rule loaded cleanly" "$(psql_at "$LCB_PG_DB" <<'SQL'
-- BEGIN LCB_VERIFY_HBA_SQL
SELECT EXISTS (
  SELECT 1 FROM pg_hba_file_rules
  WHERE type = 'local'
    AND current_database() = ANY(database)
    AND auth_method = 'peer'
    AND 'map=lcb_peer' = ANY(options)
    AND error IS NULL
);
-- END LCB_VERIFY_HBA_SQL
SQL
    )" "t"
  fi

  if [[ -d $LCB_ENV_DIR ]]; then
    local env_file env_path uid mode_oct
    for env_file in database.env database-import.env database-publish.env database-monitor.env database-backup.env; do
      env_path="${LCB_ENV_DIR}/${env_file}"
      if [[ -f $env_path && ! -L $env_path && -s $env_path ]]; then
        uid=$(stat -c '%u' "$env_path")
        mode_oct=$(stat -c '%a' "$env_path")
        if [[ $uid == 0 ]] && (( (8#$mode_oct & 077) == 0 )) && grep -q '^DATABASE_URL=' "$env_path"; then
          printf '  OK   env file %s (root, 0%s)\n' "$env_path" "$mode_oct"
        else
          printf '  FAIL env file %s: uid=%s mode=0%s (expected root, mode <= 0600, DATABASE_URL=)\n' "$env_path" "$uid" "$mode_oct" >&2
          failures=$((failures + 1))
        fi
      else
        printf '  FAIL missing or invalid env file %s\n' "$env_path" >&2
        failures=$((failures + 1))
      fi
    done
  fi

  # Live socket peer authentication probe when running as root with OS user `lcb` present.
  if [[ $EUID -eq 0 && -f $PG_IDENT_CONF && -f $PG_HBA_CONF ]] && id -u lcb >/dev/null 2>&1; then
    local auth_role actual_user
    for auth_role in lcb_api lcb_import lcb_publish lcb_monitor lcb_backup lcb; do
      actual_user=$(runuser -u lcb -- env -i \
        PATH=/usr/sbin:/usr/bin:/bin \
        PGHOST="$LCB_PG_HOST" \
        PGPORT="$LCB_PG_PORT" \
        PGUSER="$auth_role" \
        PGDATABASE="$LCB_PG_DB" \
        psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT current_user" 2>/dev/null || echo "AUTH_FAILED")
      check_eq "socket peer auth (os=lcb -> pg=${auth_role})" "$actual_user" "$auth_role"
    done
    actual_user=$(runuser -u postgres -- env -i \
      PATH=/usr/sbin:/usr/bin:/bin \
      PGHOST="$LCB_PG_HOST" \
      PGPORT="$LCB_PG_PORT" \
      PGUSER=lcb_migrate \
      PGDATABASE="$LCB_PG_DB" \
      psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT current_user" 2>/dev/null || echo "AUTH_FAILED")
    check_eq "socket peer auth (os=postgres -> pg=lcb_migrate)" "$actual_user" "lcb_migrate"
  fi

  if (( failures > 0 )); then
    fail "verification failed (${failures} check(s) failed)"
  fi
  info "All verification checks passed"
}

usage() {
  cat >&2 <<'EOF'
Usage: deploy/live/postgres-setup.sh <install|roles|grants|env-files|verify>

Subcommands:
  install    Full bare-box Ubuntu 26.04 PG 18 + PostGIS install, preflight check,
             socket-only & tuning config, peer identity map, roles, DB, extensions,
             and /etc/lcb/database*.env role env files
  roles      Idempotent preflight, roles, database, schemas, and extensions only
  grants     Apply deploy/live/grants.sql idempotently
  env-files  Write/refresh root-owned 0600 /etc/lcb/database*.env role env files.
             If install stopped before applying grants, rerun install first.
  verify     Verify PG 18, UTF8/C.UTF-8 locale, extensions, socket-only, tuning,
             object ownership, peer map, env files, effective privileges, and roles

Environment overrides:
  LCB_PG_DB              Target database name (default: localcardboard)
  LCB_PG_HOST            Unix socket directory (default: /run/postgresql)
  LCB_PG_PORT            PostgreSQL port (default: 5432)
  LCB_ENV_DIR            Role env file directory (default: /etc/lcb)
  LCB_API_SERVICE        API unit to restart after a live cutover (default: lcb-player-api.service)
  LCB_MIGRATE_OWNERSHIP  Set to 1 to transfer existing foreign-owned application objects
  LCB_REWRITE_ENV_FILES  Set to 1 to rewrite existing database*.env files to Unix-socket URLs
EOF
  exit 2
}

main() {
  case ${1:-} in
    install)
      require_root install
      install_pins
      install_packages
      ensure_cluster_running
      prepare_api_cutover install
      preflight_existing_database
      # Even a pending health retry must wait for this install's grants.
      if [[ -f $API_RESTART_MARKER ]]; then
        write_restart_phase needs-grants
      fi
      record_running_api_state
      install_postgres_config
      setup_roles_and_db
      install_role_env_files needs-grants
      local migrated
      migrated=$(psql_at "$LCB_PG_DB" -c "SELECT to_regclass('public.shop') IS NOT NULL")
      if [[ $migrated == t ]]; then
        apply_grants
        if [[ -f $API_RESTART_MARKER ]]; then
          write_restart_phase ready
        fi
      elif [[ -f $API_RESTART_MARKER ]]; then
        fail "schema not migrated yet; run db:migrate as lcb_migrate, then rerun install"
      else
        info "Schema not migrated yet; run db:migrate as lcb_migrate, then run '$0 grants'"
      fi
      restart_running_api_if_needed
      verify_setup
      ;;
    roles)
      setup_roles_and_db
      ;;
    grants)
      apply_grants
      ;;
    env-files)
      require_root env-files
      prepare_api_cutover env-files
      install_role_env_files ready
      restart_running_api_if_needed env-files
      ;;
    verify)
      prepare_api_cutover verify
      verify_setup
      ;;
    *)
      usage
      ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
