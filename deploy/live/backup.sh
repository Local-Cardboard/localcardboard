#!/usr/bin/env bash
# Parallel zstd directory-format PostgreSQL 18 backup, verification, restore,
# and retention pruning for Local Cardboard.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

LCB_BACKUP_DIR="${LCB_BACKUP_DIR:-/var/lib/lcb-backup}"
LCB_PG_DB="${LCB_PG_DB:-localcardboard}"
LCB_BACKUP_KEEP_DAILY="${LCB_BACKUP_KEEP_DAILY:-7}"
LCB_BACKUP_COMPRESS="${LCB_BACKUP_COMPRESS:-zstd:3}"
LCB_RESTORE_TEMPLATE="${LCB_RESTORE_TEMPLATE:-template0}"
LCB_MIGRATIONS_DIR="${LCB_MIGRATIONS_DIR:-${SCRIPT_DIR}/../../apps/api/drizzle}"
LCB_BACKUP_ROLE="${LCB_BACKUP_ROLE:-}"
LCB_MIGRATE_ROLE="${LCB_MIGRATE_ROLE:-lcb_migrate}"
LCB_API_ROLE="${LCB_API_ROLE:-lcb_api}"
LCB_IMPORT_ROLE="${LCB_IMPORT_ROLE:-lcb_import}"
LCB_PUBLISHER_ROLE="${LCB_PUBLISHER_ROLE:-lcb_publish}"
LCB_MONITOR_ROLE="${LCB_MONITOR_ROLE:-lcb_monitor}"
LCB_GRANT_BACKUP_ROLE="${LCB_GRANT_BACKUP_ROLE:-lcb_backup}"
LCB_SERVICE_LOGIN="${LCB_SERVICE_LOGIN:-}"
LCB_RESTORE_SKIP_OWNERSHIP_REPAIR="${LCB_RESTORE_SKIP_OWNERSHIP_REPAIR:-0}"
LCB_RESTORE_SKIP_GRANTS="${LCB_RESTORE_SKIP_GRANTS:-0}"

default_jobs() {
  local cpus
  cpus=$(nproc 2>/dev/null || echo 2)
  if (( cpus > 4 )); then
    echo 4
  elif (( cpus < 1 )); then
    echo 1
  else
    echo "$cpus"
  fi
}

LCB_BACKUP_JOBS="${LCB_BACKUP_JOBS:-$(default_jobs)}"

fail() {
  printf 'backup: %s\n' "$*" >&2
  exit 1
}

warn() {
  printf 'backup: warning: %s\n' "$*" >&2
}

info() {
  printf 'backup: %s\n' "$*"
}

validate_bounded_int() {
  local label=$1 value=$2 regex=$3 min=$4 max=$5
  [[ $value =~ $regex ]] ||
    fail "${label} must be an integer between ${min} and ${max}, got '${value}'"
  (( value >= min && value <= max )) ||
    fail "${label} must be an integer between ${min} and ${max}, got '${value}'"
}

validate_ident() {
  local label=$1 value=$2
  [[ $value =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] ||
    fail "invalid ${label} identifier: ${value}"
}

validate_backup_name() {
  local name=$1
  [[ $name =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] ||
    fail "invalid backup name: ${name}"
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

unregister_cleanup() {
  local target=$1
  local kept=()
  local p
  for p in "${CLEANUP_PATHS[@]}"; do
    [[ $p == "$target" ]] || kept+=("$p")
  done
  CLEANUP_PATHS=("${kept[@]}")
}

# Parse optional leading flags (`--role`, `--stamp-file`, `--skip-ownership-repair`, `--skip-grants`)
# before the subcommand.
CLI_BACKUP_ROLE=""
CLI_STAMP_FILE=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --role)
      [[ $# -ge 2 ]] || fail "--role requires a role name"
      CLI_BACKUP_ROLE=$2
      shift 2
      ;;
    --stamp-file)
      [[ $# -ge 2 && -n $2 ]] || fail "--stamp-file requires a file path"
      CLI_STAMP_FILE=$2
      shift 2
      ;;
    --skip-ownership-repair)
      LCB_RESTORE_SKIP_OWNERSHIP_REPAIR=1
      shift
      ;;
    --skip-grants)
      LCB_RESTORE_SKIP_GRANTS=1
      shift
      ;;
    *)
      break
      ;;
  esac
done
if [[ -n $CLI_BACKUP_ROLE ]]; then
  LCB_BACKUP_ROLE=$CLI_BACKUP_ROLE
fi
if [[ -n $CLI_STAMP_FILE ]]; then
  [[ $CLI_STAMP_FILE != */ && ! $CLI_STAMP_FILE =~ [$'\r\n'] ]] ||
    fail "invalid --stamp-file path"
fi

validate_bounded_int "LCB_BACKUP_JOBS" "$LCB_BACKUP_JOBS" '^[1-9][0-9]{0,1}$' 1 64
validate_bounded_int "LCB_BACKUP_KEEP_DAILY" "$LCB_BACKUP_KEEP_DAILY" '^[1-9][0-9]{0,3}$' 1 3650
validate_ident "LCB_PG_DB" "$LCB_PG_DB"
validate_ident "LCB_MIGRATE_ROLE" "$LCB_MIGRATE_ROLE"
validate_ident "LCB_API_ROLE" "$LCB_API_ROLE"
validate_ident "LCB_IMPORT_ROLE" "$LCB_IMPORT_ROLE"
validate_ident "LCB_PUBLISHER_ROLE" "$LCB_PUBLISHER_ROLE"
validate_ident "LCB_MONITOR_ROLE" "$LCB_MONITOR_ROLE"
validate_ident "LCB_GRANT_BACKUP_ROLE" "$LCB_GRANT_BACKUP_ROLE"
if [[ -n $LCB_SERVICE_LOGIN ]]; then
  validate_ident "LCB_SERVICE_LOGIN" "$LCB_SERVICE_LOGIN"
fi
if [[ -n $LCB_BACKUP_ROLE ]]; then
  validate_ident "role" "$LCB_BACKUP_ROLE"
fi
[[ $LCB_BACKUP_COMPRESS =~ ^[a-z0-9]+(:[0-9a-zA-Z=,_-]+)?$ ]] ||
  fail "invalid LCB_BACKUP_COMPRESS: ${LCB_BACKUP_COMPRESS}"

# Connection environment parsed once from DATABASE_URL (if set) strictly via environment
# variables (NEVER argv). Supports libpq Unix-socket URIs (`postgresql://user@/db?host=...`),
# never logs raw URIs or passwords on parse errors, validates against CR/LF/NUL, and writes
# passwords directly to a mode-0600 PGPASSFILE using the effective PGUSER (post --role).
PG_ENV_INITIALIZED=0
PG_USE_POSTGRES_USER=0
PARSED_PGHOST=""
PARSED_PGHOSTADDR=""
PARSED_PGPORT=""
PARSED_PGUSER=""
PARSED_PGDATABASE=""
PARSED_PGPASSFILE=""
PARSED_PGSSLMODE=""
PARSED_PGSSLROOTCERT=""
PARSED_PGSSLCERT=""
PARSED_PGSSLKEY=""
PARSED_PGSSLCRL=""
PARSED_PGAPPNAME=""
PARSED_PGCONNECT_TIMEOUT=""
PARSED_PGOPTIONS=""
PARSED_PGCHANNELBINDING=""

load_pg_connection_env() {
  (( PG_ENV_INITIALIZED )) && return 0
  PG_ENV_INITIALIZED=1

  # libpq gives pg_service.conf entries precedence over PGDATABASE/PGHOST/PGUSER, which can
  # redirect restore SQL (ownership repair, grants, validation) to the live source database.
  # Reject ambient PGSERVICE and URI ?service= upfront instead of connecting ambiguously.
  if [[ -n ${PGSERVICE:-} ]]; then
    fail "PGSERVICE is not supported by backup.sh; pass explicit host/port/database via DATABASE_URL or PGHOST/PGPORT/LCB_PG_DB"
  fi
  unset PGSERVICE PGSERVICEFILE

  if [[ -n ${DATABASE_URL:-} ]]; then
    local pass_file
    pass_file=$(mktemp)
    chmod 0600 "$pass_file"
    register_cleanup "$pass_file"

    local parsed=""
    if command -v node >/dev/null 2>&1; then
      # shellcheck disable=SC2016 # JavaScript template literals interpolated by node
      if ! parsed=$(LCB_PGPASS_OUT="$pass_file" LCB_EFFECTIVE_ROLE="$LCB_BACKUP_ROLE" node -e '
        const fs = require("node:fs");
        const ALLOWED_PARAMS = new Set([
          "host",
          "hostaddr",
          "port",
          "user",
          "dbname",
          "password",
          "sslmode",
          "sslrootcert",
          "sslcert",
          "sslkey",
          "sslcrl",
          "application_name",
          "connect_timeout",
          "options",
          "channel_binding",
        ]);
        try {
          const raw = process.env.DATABASE_URL ?? "";
          const m = /^postgres(?:ql)?:\/\//i.exec(raw);
          if (!m) throw new Error("scheme");
          const rest = raw.slice(m[0].length);
          const hashIdx = rest.indexOf("#");
          const beforeHash = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
          const qIdx = beforeHash.indexOf("?");
          const authAndPath = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
          const queryStr = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : "";
          const slashIdx = authAndPath.indexOf("/");
          const authority = slashIdx >= 0 ? authAndPath.slice(0, slashIdx) : authAndPath;
          const pathPart = slashIdx >= 0 ? authAndPath.slice(slashIdx + 1) : "";
          const atIdx = authority.lastIndexOf("@");
          const userinfo = atIdx >= 0 ? authority.slice(0, atIdx) : "";
          const hostport = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
          let user = "";
          let password = "";
          if (userinfo !== "") {
            const c = userinfo.indexOf(":");
            if (c >= 0) {
              user = decodeURIComponent(userinfo.slice(0, c));
              password = decodeURIComponent(userinfo.slice(c + 1));
            } else {
              user = decodeURIComponent(userinfo);
            }
          }
          let host = "";
          let port = "";
          if (hostport.startsWith("[")) {
            const closeIdx = hostport.indexOf("]");
            if (closeIdx < 0) throw new Error("ipv6");
            host = decodeURIComponent(hostport.slice(1, closeIdx));
            const after = hostport.slice(closeIdx + 1);
            if (after.startsWith(":")) port = after.slice(1);
            else if (after !== "") throw new Error("ipv6-port");
          } else if (hostport !== "") {
            const c = hostport.lastIndexOf(":");
            if (c >= 0) {
              host = decodeURIComponent(hostport.slice(0, c));
              port = hostport.slice(c + 1);
            } else {
              host = decodeURIComponent(hostport);
            }
          }
          const q = new URLSearchParams(queryStr);
          for (const key of q.keys()) {
            if (!ALLOWED_PARAMS.has(key)) {
              const err = new Error("unsupported-param");
              err.code = "UNSUPPORTED_PARAM";
              throw err;
            }
          }
          if (q.has("host")) host = q.get("host") ?? "";
          if (q.has("port")) port = q.get("port") ?? "";
          if (q.has("user")) user = q.get("user") ?? "";
          if (q.has("password")) password = q.get("password") ?? "";
          const hostaddr = q.get("hostaddr") || "";
          const dbname = q.get("dbname") || (pathPart ? decodeURIComponent(pathPart) : "");
          const connectTimeout = q.get("connect_timeout") || "";
          if (port !== "" && !/^[1-9][0-9]{0,4}$/.test(port)) throw new Error("port");
          if (dbname !== "" && !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(dbname)) throw new Error("dbname");
          if (connectTimeout !== "" && !/^[0-9]{1,5}$/.test(connectTimeout)) {
            throw new Error("connect-timeout");
          }
          const effectiveUser = process.env.LCB_EFFECTIVE_ROLE || user;
          if (effectiveUser !== "" && !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(effectiveUser)) {
            throw new Error("user");
          }
          const pairs = [
            ["PGHOST", host],
            ["PGHOSTADDR", hostaddr],
            ["PGPORT", port],
            ["PGUSER", effectiveUser],
            ["PGDATABASE", dbname],
            ["PGSSLMODE", q.get("sslmode") || ""],
            ["PGSSLROOTCERT", q.get("sslrootcert") || ""],
            ["PGSSLCERT", q.get("sslcert") || ""],
            ["PGSSLKEY", q.get("sslkey") || ""],
            ["PGSSLCRL", q.get("sslcrl") || ""],
            ["PGAPPNAME", q.get("application_name") || ""],
            ["PGCONNECT_TIMEOUT", connectTimeout],
            ["PGOPTIONS", q.get("options") || ""],
            ["PGCHANNELBINDING", q.get("channel_binding") || ""],
          ];
          for (const v of [password, ...pairs.map(([, val]) => val)]) {
            if (/[\r\n\0]/.test(v)) throw new Error("control-char");
          }
          if (password !== "") {
            const esc = (v) => v.replaceAll("\\", "\\\\").replaceAll(":", "\\:");
            const pField = port ? esc(port) : "*";
            const uField = effectiveUser ? esc(effectiveUser) : "*";
            const line = `*:${pField}:*:${uField}:${esc(password)}\n`;
            fs.writeFileSync(process.env.LCB_PGPASS_OUT, line, { mode: 0o600 });
          }
          for (const [k, v] of [...pairs, ["HAS_PASS", password !== "" ? "1" : "0"]]) {
            process.stdout.write(`${k}=${v}\n`);
          }
        } catch (err) {
          if (err && err.code === "UNSUPPORTED_PARAM") {
            process.stderr.write(
              "backup: invalid DATABASE_URL: unsupported connection parameter (credentials redacted)\n",
            );
          } else {
            process.stderr.write("backup: invalid DATABASE_URL (credentials redacted)\n");
          }
          process.exit(2);
        }
      '); then
        fail "failed to parse DATABASE_URL"
      fi
    elif command -v python3 >/dev/null 2>&1; then
      if ! parsed=$(LCB_PGPASS_OUT="$pass_file" LCB_EFFECTIVE_ROLE="$LCB_BACKUP_ROLE" python3 -c '
import os, re, sys, urllib.parse as p
ALLOWED_PARAMS = {
    "host", "hostaddr", "port", "user", "dbname", "password",
    "sslmode", "sslrootcert", "sslcert", "sslkey", "sslcrl",
    "application_name", "connect_timeout", "options", "channel_binding",
}
class UnsupportedParamError(Exception):
    pass
try:
    raw = os.environ.get("DATABASE_URL", "")
    m = re.match(r"^postgres(?:ql)?://", raw, re.I)
    if not m:
        raise ValueError("scheme")
    rest = raw[m.end():]
    before_hash = rest.split("#", 1)[0]
    auth_and_path, query_str = (before_hash.split("?", 1) + [""])[:2]
    authority, path_part = (auth_and_path.split("/", 1) + [""])[:2]
    if "@" in authority:
        userinfo, hostport = authority.rsplit("@", 1)
    else:
        userinfo, hostport = "", authority
    user = password = ""
    if userinfo:
        if ":" in userinfo:
            u_raw, pw_raw = userinfo.split(":", 1)
            user, password = p.unquote(u_raw), p.unquote(pw_raw)
        else:
            user = p.unquote(userinfo)
    host = port = ""
    if hostport.startswith("["):
        end = hostport.find("]")
        if end < 0:
            raise ValueError("ipv6")
        host = p.unquote(hostport[1:end])
        after = hostport[end + 1:]
        if after.startswith(":"):
            port = after[1:]
        elif after:
            raise ValueError("ipv6-port")
    elif hostport:
        if ":" in hostport:
            h_raw, port = hostport.rsplit(":", 1)
            host = p.unquote(h_raw)
        else:
            host = p.unquote(hostport)
    q_items = p.parse_qsl(query_str, keep_blank_values=True)
    for k, _ in q_items:
        if k not in ALLOWED_PARAMS:
            raise UnsupportedParamError()
    q = dict(q_items)
    if "host" in q: host = q["host"]
    if "port" in q: port = q["port"]
    if "user" in q: user = q["user"]
    if "password" in q: password = q["password"]
    hostaddr = q.get("hostaddr", "")
    dbname = q.get("dbname") or (p.unquote(path_part) if path_part else "")
    connect_timeout = q.get("connect_timeout", "")
    if port and not re.match(r"^[1-9][0-9]{0,4}$", port):
        raise ValueError("port")
    if dbname and not re.match(r"^[a-zA-Z_][a-zA-Z0-9_]{0,62}$", dbname):
        raise ValueError("dbname")
    if connect_timeout and not re.match(r"^[0-9]{1,5}$", connect_timeout):
        raise ValueError("connect-timeout")
    effective_user = os.environ.get("LCB_EFFECTIVE_ROLE") or user
    if effective_user and not re.match(r"^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$", effective_user):
        raise ValueError("user")
    pairs = [
        ("PGHOST", host), ("PGHOSTADDR", hostaddr), ("PGPORT", port),
        ("PGUSER", effective_user), ("PGDATABASE", dbname),
        ("PGSSLMODE", q.get("sslmode", "")), ("PGSSLROOTCERT", q.get("sslrootcert", "")),
        ("PGSSLCERT", q.get("sslcert", "")), ("PGSSLKEY", q.get("sslkey", "")),
        ("PGSSLCRL", q.get("sslcrl", "")), ("PGAPPNAME", q.get("application_name", "")),
        ("PGCONNECT_TIMEOUT", connect_timeout), ("PGOPTIONS", q.get("options", "")),
        ("PGCHANNELBINDING", q.get("channel_binding", "")),
    ]
    for v in [password] + [v for _, v in pairs]:
        if "\n" in v or "\r" in v or "\0" in v:
            raise ValueError("control-char")
    if password != "":
        esc = lambda v: v.replace("\\", "\\\\").replace(":", "\\:")
        p_field = esc(port) if port else "*"
        u_field = esc(effective_user) if effective_user else "*"
        line = f"*:{p_field}:*:{u_field}:{esc(password)}\n"
        fd = os.open(os.environ["LCB_PGPASS_OUT"], os.O_WRONLY | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(line)
    for k, v in pairs + [("HAS_PASS", "1" if password != "" else "0")]:
        sys.stdout.write(f"{k}={v}\n")
except UnsupportedParamError:
    sys.stderr.write("backup: invalid DATABASE_URL: unsupported connection parameter (credentials redacted)\n")
    sys.exit(2)
except Exception:
    sys.stderr.write("backup: invalid DATABASE_URL (credentials redacted)\n")
    sys.exit(2)
'); then
        fail "failed to parse DATABASE_URL"
      fi
    else
      fail "node or python3 is required to parse DATABASE_URL safely"
    fi

    local has_pass=0 line key val
    while IFS= read -r line; do
      [[ -n $line ]] || continue
      key=${line%%=*}
      val=${line#*=}
      case $key in
        PGHOST) PARSED_PGHOST=$val ;;
        PGHOSTADDR) PARSED_PGHOSTADDR=$val ;;
        PGPORT) PARSED_PGPORT=$val ;;
        PGUSER) PARSED_PGUSER=$val ;;
        PGDATABASE) PARSED_PGDATABASE=$val ;;
        PGSSLMODE) PARSED_PGSSLMODE=$val ;;
        PGSSLROOTCERT) PARSED_PGSSLROOTCERT=$val ;;
        PGSSLCERT) PARSED_PGSSLCERT=$val ;;
        PGSSLKEY) PARSED_PGSSLKEY=$val ;;
        PGSSLCRL) PARSED_PGSSLCRL=$val ;;
        PGAPPNAME) PARSED_PGAPPNAME=$val ;;
        PGCONNECT_TIMEOUT) PARSED_PGCONNECT_TIMEOUT=$val ;;
        PGOPTIONS) PARSED_PGOPTIONS=$val ;;
        PGCHANNELBINDING) PARSED_PGCHANNELBINDING=$val ;;
        HAS_PASS) has_pass=$val ;;
      esac
    done <<<"$parsed"

    if [[ $has_pass == 1 ]]; then
      PARSED_PGPASSFILE=$pass_file
    else
      rm -f "$pass_file"
      unregister_cleanup "$pass_file"
    fi

    # Scrub URI and ambient connection vars so parsed DATABASE_URL fields take full precedence.
    unset DATABASE_URL PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE \
      PGSSLMODE PGSSLROOTCERT PGSSLCERT PGSSLKEY PGSSLCRL PGAPPNAME \
      PGCONNECT_TIMEOUT PGCHANNELBINDING
    PG_USE_POSTGRES_USER=0
  else
    PARSED_PGHOSTADDR="${PGHOSTADDR:-}"
    if [[ -n $PARSED_PGHOSTADDR ]]; then
      PARSED_PGHOST="${PGHOST:-}"
    else
      PARSED_PGHOST="${PGHOST:-/run/postgresql}"
    fi
    PARSED_PGPORT="${PGPORT:-5432}"
    PARSED_PGDATABASE="$LCB_PG_DB"
    PARSED_PGUSER="${PGUSER:-}"
    PARSED_PGPASSFILE="${PGPASSFILE:-}"
    PARSED_PGSSLMODE="${PGSSLMODE:-}"
    PARSED_PGSSLROOTCERT="${PGSSLROOTCERT:-}"
    PARSED_PGSSLCERT="${PGSSLCERT:-}"
    PARSED_PGSSLKEY="${PGSSLKEY:-}"
    PARSED_PGSSLCRL="${PGSSLCRL:-}"
    PARSED_PGAPPNAME="${PGAPPNAME:-}"
    PARSED_PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-}"
    PARSED_PGOPTIONS=""
    PARSED_PGCHANNELBINDING="${PGCHANNELBINDING:-}"
    if [[ $EUID -eq 0 && ( -z $PARSED_PGUSER || $PARSED_PGUSER == postgres ) && ( -z $LCB_BACKUP_ROLE || $LCB_BACKUP_ROLE == postgres ) ]]; then
      PG_USE_POSTGRES_USER=1
    fi
    if [[ -n $LCB_BACKUP_ROLE ]]; then
      PARSED_PGUSER="$LCB_BACKUP_ROLE"
    fi
  fi

  if [[ -z $PARSED_PGDATABASE ]]; then
    PARSED_PGDATABASE="$LCB_PG_DB"
  fi
  # Redact parsed value on failure so a malformed DATABASE_URL can never leak authority text.
  [[ $PARSED_PGDATABASE =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] ||
    fail "DATABASE_URL contains an invalid database name"
  if [[ -n $PARSED_PGUSER ]]; then
    [[ $PARSED_PGUSER =~ ^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$ ]] ||
      fail "DATABASE_URL contains an invalid role name"
  fi
}

# Run a PostgreSQL client command targeting $1 (plain validated database identifier)
# using individual libpq env vars and zero credentials in argv.
pg_run() {
  local target_db=$1
  shift
  load_pg_connection_env
  validate_ident "database" "$target_db"

  local env_args=("PGDATABASE=${target_db}")

  [[ -n $PARSED_PGHOST ]] && env_args+=("PGHOST=${PARSED_PGHOST}")
  [[ -n $PARSED_PGHOSTADDR ]] && env_args+=("PGHOSTADDR=${PARSED_PGHOSTADDR}")
  [[ -n $PARSED_PGPORT ]] && env_args+=("PGPORT=${PARSED_PGPORT}")
  [[ -n $PARSED_PGUSER ]] && env_args+=("PGUSER=${PARSED_PGUSER}")
  [[ -n $PARSED_PGPASSFILE ]] && env_args+=("PGPASSFILE=${PARSED_PGPASSFILE}")
  [[ -n $PARSED_PGSSLMODE ]] && env_args+=("PGSSLMODE=${PARSED_PGSSLMODE}")
  [[ -n $PARSED_PGSSLROOTCERT ]] && env_args+=("PGSSLROOTCERT=${PARSED_PGSSLROOTCERT}")
  [[ -n $PARSED_PGSSLCERT ]] && env_args+=("PGSSLCERT=${PARSED_PGSSLCERT}")
  [[ -n $PARSED_PGSSLKEY ]] && env_args+=("PGSSLKEY=${PARSED_PGSSLKEY}")
  [[ -n $PARSED_PGSSLCRL ]] && env_args+=("PGSSLCRL=${PARSED_PGSSLCRL}")
  [[ -n $PARSED_PGAPPNAME ]] && env_args+=("PGAPPNAME=${PARSED_PGAPPNAME}")
  [[ -n $PARSED_PGCONNECT_TIMEOUT ]] && env_args+=("PGCONNECT_TIMEOUT=${PARSED_PGCONNECT_TIMEOUT}")
  [[ -n $PARSED_PGCHANNELBINDING ]] && env_args+=("PGCHANNELBINDING=${PARSED_PGCHANNELBINDING}")

  local effective_pgoptions=""
  if [[ -n $PARSED_PGOPTIONS && -n ${PGOPTIONS:-} ]]; then
    effective_pgoptions="${PARSED_PGOPTIONS} ${PGOPTIONS}"
  elif [[ -n ${PGOPTIONS:-} ]]; then
    effective_pgoptions="$PGOPTIONS"
  elif [[ -n $PARSED_PGOPTIONS ]]; then
    effective_pgoptions="$PARSED_PGOPTIONS"
  fi
  [[ -n $effective_pgoptions ]] && env_args+=("PGOPTIONS=${effective_pgoptions}")

  [[ -n ${LCB_DUMP_DIR:-} ]] && env_args+=("LCB_DUMP_DIR=${LCB_DUMP_DIR}")
  [[ -n ${LCB_DUMP_JOBS:-} ]] && env_args+=("LCB_DUMP_JOBS=${LCB_DUMP_JOBS}")
  [[ -n ${LCB_DUMP_COMPRESS:-} ]] && env_args+=("LCB_DUMP_COMPRESS=${LCB_DUMP_COMPRESS}")
  [[ -n ${LCB_DUMP_STATS:-} ]] && env_args+=("LCB_DUMP_STATS=${LCB_DUMP_STATS}")

  if [[ $PG_USE_POSTGRES_USER == 1 ]]; then
    runuser -u postgres -- env \
      PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin \
      LANG=C.UTF-8 \
      LC_ALL=C.UTF-8 \
      "${env_args[@]}" \
      "$@"
  else
    env "${env_args[@]}" "$@"
  fi
}

fsync_path() {
  local target=$1
  if command -v python3 >/dev/null 2>&1; then
    python3 -c '
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
' "$target"
  elif command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const fd = fs.openSync(process.argv[1], "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    ' "$target"
  else
    sync
  fi
}

# Fsync every file and directory inside a staged backup tree bottom-up before publication.
fsync_tree() {
  local root=$1
  if command -v python3 >/dev/null 2>&1; then
    python3 -c '
import os, sys
root = sys.argv[1]
def fsync_one(p):
    fd = os.open(p, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
for dirpath, dirnames, filenames in os.walk(root, topdown=False, followlinks=False):
    for fn in filenames:
        fsync_one(os.path.join(dirpath, fn))
    fsync_one(dirpath)
' "$root"
  elif command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const path = require("node:path");
      function syncOne(p) {
        const fd = fs.openSync(p, "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile()) syncOne(full);
        }
        syncOne(dir);
      }
      walk(process.argv[1]);
    ' "$root"
  else
    sync
  fi
}

pg_dump_stats_flag() {
  local help
  help=$(pg_dump --help 2>/dev/null || true)
  if grep -q -- '--statistics' <<<"$help"; then
    printf '%s' '--statistics'
  fi
}

pg_restore_stats_flag() {
  local help
  help=$(pg_restore --help 2>/dev/null || true)
  if grep -q -- '--statistics' <<<"$help"; then
    printf '%s' '--statistics'
  fi
}

# Reusable SQL snippet that emits deterministic `schema.table|row_count` lines for
# every user table in public (excluding extension tables like spatial_ref_sys) plus
# drizzle.__drizzle_migrations. Runs cleanly inside a REPEATABLE READ READ ONLY txn.
manifest_sql() {
  cat <<'SQL'
SELECT COALESCE(
  string_agg(
    format(
      'SELECT %L AS tbl, count(*)::bigint AS n FROM %I.%I',
      n.nspname || '.' || c.relname,
      n.nspname,
      c.relname
    ),
    ' UNION ALL '
    ORDER BY n.nspname, c.relname
  ) || ' ORDER BY 1',
  'SELECT NULL::text, NULL::bigint WHERE false'
)
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND (
    (n.nspname = 'public' AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = c.oid AND d.deptype = 'e'
    ))
    OR (n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations')
  )
\gexec
SQL
}

write_checksums() {
  local dir=$1
  (
    cd "$dir"
    {
      find dump -maxdepth 1 -type f -print0 | LC_ALL=C sort -z
      printf '%s\0' epoch manifest migrations
    } | xargs -0 -n 1 -P "$LCB_BACKUP_JOBS" sha256sum | LC_ALL=C sort -k2
  ) >"${dir}/checksums.sha256"
}

# Non-exiting backup verification suitable for both CLI `verify` and resilient `prune`.
# Returns 0 on valid backup, 1 on any corruption, symlink, missing file, or invalid TOC.
check_backup() {
  local dir=$1
  if [[ -L $dir || ! -d $dir ]]; then
    printf 'backup: invalid backup directory (missing or symlink): %s\n' "$dir" >&2
    return 1
  fi
  local req
  for req in checksums.sha256 epoch migrations manifest dump/toc.dat; do
    if [[ -L ${dir}/${req} || ! -f ${dir}/${req} ]]; then
      printf 'backup: missing or symlinked %s in %s\n' "$req" "$dir" >&2
      return 1
    fi
  done
  if [[ -L ${dir}/dump || ! -d ${dir}/dump ]]; then
    printf 'backup: invalid dump directory in %s\n' "$dir" >&2
    return 1
  fi

  local epoch
  epoch=$(<"${dir}/epoch") || return 1
  if [[ ! $epoch =~ ^[0-9]{10,}$ ]]; then
    printf 'backup: invalid epoch in %s: %s\n' "$dir" "$epoch" >&2
    return 1
  fi
  if [[ ! -s ${dir}/migrations ]]; then
    printf 'backup: empty migrations file in %s\n' "$dir" >&2
    return 1
  fi

  # Reject any symlinks inside dump/.
  local symlinks
  symlinks=$(find "${dir}/dump" -maxdepth 1 -type l) || return 1
  if [[ -n $symlinks ]]; then
    printf 'backup: unexpected symlink inside %s/dump\n' "$dir" >&2
    return 1
  fi

  local tmp_expected tmp_actual tmp_listed tmp_present
  tmp_expected=$(mktemp) || return 1
  tmp_actual=$(mktemp) || { rm -f "$tmp_expected"; return 1; }
  tmp_listed=$(mktemp) || { rm -f "$tmp_expected" "$tmp_actual"; return 1; }
  tmp_present=$(mktemp) || { rm -f "$tmp_expected" "$tmp_actual" "$tmp_listed"; return 1; }
  register_cleanup "$tmp_expected"
  register_cleanup "$tmp_actual"
  register_cleanup "$tmp_listed"
  register_cleanup "$tmp_present"

  local status=0
  while true; do
    if ! LC_ALL=C sort -k2 "${dir}/checksums.sha256" >"$tmp_expected"; then
      status=1; break
    fi
    if [[ ! -s $tmp_expected ]]; then
      printf 'backup: empty checksums.sha256 in %s\n' "$dir" >&2
      status=1; break
    fi
    if ! awk '{ print $2 }' "$tmp_expected" | LC_ALL=C sort >"$tmp_listed"; then
      status=1; break
    fi
    if ! (
      set -euo pipefail
      cd "$dir"
      {
        find dump -maxdepth 1 -type f
        printf '%s\n' epoch manifest migrations
      } | LC_ALL=C sort
    ) >"$tmp_present"; then
      status=1; break
    fi
    if ! diff -u "$tmp_listed" "$tmp_present" >/dev/null 2>&1; then
      printf 'backup: checksums.sha256 file inventory mismatch in %s\n' "$dir" >&2
      status=1; break
    fi
    if ! (
      set -euo pipefail
      cd "$dir"
      awk '{ print $2 }' "$tmp_expected" | tr '\n' '\0' |
        xargs -0 -n 1 -P "$LCB_BACKUP_JOBS" sha256sum | LC_ALL=C sort -k2
    ) >"$tmp_actual"; then
      status=1; break
    fi
    if ! diff -u "$tmp_expected" "$tmp_actual" >/dev/null 2>&1; then
      printf 'backup: SHA-256 checksum verification failed in %s\n' "$dir" >&2
      status=1; break
    fi
    if ! pg_restore --list "${dir}/dump" >/dev/null 2>&1; then
      printf 'backup: pg_restore --list failed on %s/dump\n' "$dir" >&2
      status=1; break
    fi
    break
  done

  rm -f "$tmp_expected" "$tmp_actual" "$tmp_listed" "$tmp_present"
  unregister_cleanup "$tmp_expected"
  unregister_cleanup "$tmp_actual"
  unregister_cleanup "$tmp_listed"
  unregister_cleanup "$tmp_present"
  return "$status"
}

verify_backup() {
  local dir=$1
  check_backup "$dir" || fail "backup verification failed for ${dir}"
}

# Computes the checkout's expected drizzle migrations in the same format as backup/migrations:
# `<sha256>  drizzle/<name>/migration.sql` sorted chronologically by folder name.
checkout_migrations() {
  [[ -d $LCB_MIGRATIONS_DIR ]] ||
    fail "missing checkout migrations directory: ${LCB_MIGRATIONS_DIR}"
  local parent base
  parent=$(dirname "$LCB_MIGRATIONS_DIR")
  base=$(basename "$LCB_MIGRATIONS_DIR")
  (
    set -euo pipefail
    cd "$parent"
    local rel h
    while IFS= read -r rel; do
      [[ -n $rel ]] || continue
      h=$(sha256sum "$rel" | awk '{ print $1 }')
      printf '%s  drizzle/%s\n' "$h" "${rel#"${base}/"}"
    done < <(LC_ALL=C find "$base" -mindepth 2 -maxdepth 2 -type f -name 'migration.sql' | LC_ALL=C sort)
  )
}

check_migrations_compatible() {
  local backup_dir=$1
  local tmp_checkout
  tmp_checkout=$(mktemp)
  register_cleanup "$tmp_checkout"

  checkout_migrations >"$tmp_checkout"
  [[ -s $tmp_checkout ]] ||
    fail "no drizzle/*/migration.sql files found under ${LCB_MIGRATIONS_DIR}"

  if ! diff -u "$tmp_checkout" "${backup_dir}/migrations" >&2; then
    fail "backup migrations in ${backup_dir}/migrations do not match checkout migrations in ${LCB_MIGRATIONS_DIR}; refusing restore before creating target database"
  fi

  rm -f "$tmp_checkout"
  unregister_cleanup "$tmp_checkout"
}

# Canonicalizes and validates LCB_BACKUP_DIR (supporting symlinked volume mounts while
# rejecting broken symlinks or non-directories) BEFORE locking, archiving, or pruning.
BACKUP_ROOT_PREPARED=0
prepare_backup_root() {
  local create=${1:-1}
  (( BACKUP_ROOT_PREPARED )) && return 0
  if [[ -L $LCB_BACKUP_DIR && ! -d $LCB_BACKUP_DIR ]]; then
    fail "LCB_BACKUP_DIR is a broken symlink: ${LCB_BACKUP_DIR}"
  fi
  if [[ -e $LCB_BACKUP_DIR && ! -d $LCB_BACKUP_DIR ]]; then
    fail "LCB_BACKUP_DIR is not a directory: ${LCB_BACKUP_DIR}"
  fi
  if [[ ! -d $LCB_BACKUP_DIR ]]; then
    if [[ $create != 1 ]]; then
      return 0
    fi
    mkdir -p "$LCB_BACKUP_DIR"
    chmod 0700 "$LCB_BACKUP_DIR"
  fi
  LCB_BACKUP_DIR=$(realpath -e -- "$LCB_BACKUP_DIR") ||
    fail "cannot resolve LCB_BACKUP_DIR: ${LCB_BACKUP_DIR}"
  [[ -d $LCB_BACKUP_DIR && ! -L $LCB_BACKUP_DIR ]] ||
    fail "LCB_BACKUP_DIR is not a directory: ${LCB_BACKUP_DIR}"
  BACKUP_ROOT_PREPARED=1
}

# Validates and canonicalizes a stamp file path BEFORE committing any archive (or right
# before writing). Allows symlinked parent directories (e.g. a symlinked backup volume
# mount) after resolving their canonical directory path, while rejecting symlinks or
# directories at the stamp file itself and broken/non-directory parents.
resolve_stamp_target() {
  local raw_target=$1
  [[ -n $raw_target && $raw_target != */ && ! $raw_target =~ [$'\r\n'] ]] ||
    fail "invalid stamp file path: ${raw_target}"
  [[ ! -L $raw_target && ! -d $raw_target ]] ||
    fail "refusing to write stamp file to symlink or directory: ${raw_target}"
  local raw_parent base canonical_parent resolved
  raw_parent=$(dirname -- "$raw_target")
  base=$(basename -- "$raw_target")
  [[ -n $base && $base != "." && $base != ".." ]] ||
    fail "invalid stamp file path: ${raw_target}"
  if [[ -L $raw_parent && ! -d $raw_parent ]]; then
    fail "stamp file parent is a broken symlink: ${raw_parent}"
  fi
  if [[ -e $raw_parent && ! -d $raw_parent ]]; then
    fail "stamp file parent is not a directory: ${raw_parent}"
  fi
  if [[ ! -d $raw_parent ]]; then
    mkdir -p "$raw_parent"
    chmod 0700 "$raw_parent"
  fi
  canonical_parent=$(realpath -e -- "$raw_parent") ||
    fail "cannot resolve stamp file parent directory: ${raw_parent}"
  [[ -d $canonical_parent && ! -L $canonical_parent ]] ||
    fail "stamp file parent is not a directory: ${raw_parent}"
  resolved="${canonical_parent}/${base}"
  [[ ! -L $resolved && ! -d $resolved ]] ||
    fail "refusing to write stamp file to symlink or directory: ${raw_target}"
  printf '%s' "$resolved"
}

write_stamp_file() {
  local target=$1 content=$2
  local resolved parent base tmp owner=""
  resolved=$(resolve_stamp_target "$target")
  parent=$(dirname -- "$resolved")
  base=$(basename -- "$resolved")
  tmp="${parent}/.${base}.$$.tmp"
  register_cleanup "$tmp"
  printf '%s' "$content" >"$tmp"
  chmod 0600 "$tmp"
  if [[ $EUID -eq 0 ]]; then
    owner=$(stat -c '%u:%g' "$parent")
    chown "$owner" "$tmp"
  fi
  fsync_path "$tmp"
  mv -f "$tmp" "$resolved"
  unregister_cleanup "$tmp"
  fsync_path "$parent"
}
BACKUP_LOCK_HELD=0
acquire_backup_lock() {
  (( BACKUP_LOCK_HELD )) && return 0
  prepare_backup_root 1
  chmod 0700 "$LCB_BACKUP_DIR"
  # Lock the canonical backup root directory itself via O_RDONLY FD so root-first export/prune
  # never leaves a root-owned lock file inside an lcb-owned backup root.
  exec 9<"$LCB_BACKUP_DIR"
  flock -x 9
  BACKUP_LOCK_HELD=1
}

prune_backups() {
  prepare_backup_root 0
  [[ -d $LCB_BACKUP_DIR ]] || return 0
  acquire_backup_lock

  # Remove abandoned staging directories older than 1 day (1440 minutes).
  find "$LCB_BACKUP_DIR" -maxdepth 1 -mindepth 1 -type d -name '.backup_*.tmp' \
    -mmin +1440 -exec rm -rf -- {} +

  # Collect completed non-hidden, non-symlink backup directories sorted newest-first.
  local candidates=()
  local line d e
  while IFS= read -r line; do
    [[ -n $line ]] && candidates+=("$line")
  done < <(
    for d in "$LCB_BACKUP_DIR"/*; do
      if [[ -L $d ]]; then
        warn "ignoring symlink in backup root during prune: ${d}"
        continue
      fi
      [[ -d $d && -f ${d}/checksums.sha256 && -f ${d}/epoch && -d ${d}/dump ]] || continue
      e=$(cat "${d}/epoch" 2>/dev/null || echo 0)
      [[ $e =~ ^[0-9]{10,}$ ]] || e=0
      printf '%s\t%s\n' "$e" "$d"
    done | LC_ALL=C sort -t$'\t' -k1,1nr -k2,2r | cut -f2-
  )

  local valid=()
  local -A seen_inodes=()
  local dir inode
  for dir in "${candidates[@]}"; do
    inode=$(stat -c '%d:%i' "$dir" 2>/dev/null || true)
    if [[ -n $inode && -n ${seen_inodes[$inode]:-} ]]; then
      warn "skipping duplicate backup directory reference: ${dir}"
      continue
    fi
    if check_backup "$dir" 2>/dev/null; then
      [[ -n $inode ]] && seen_inodes[$inode]=1
      valid+=("$dir")
    else
      warn "skipping damaged backup candidate during prune: ${dir}"
    fi
  done

  # Never prune completed backups unless strictly more than KEEP_DAILY valid checksummed backups remain.
  if (( ${#valid[@]} <= LCB_BACKUP_KEEP_DAILY )); then
    return 0
  fi

  local idx
  for (( idx = LCB_BACKUP_KEEP_DAILY; idx < ${#valid[@]}; idx++ )); do
    info "Pruning old backup ${valid[$idx]}"
    rm -rf -- "${valid[$idx]}"
  done
  fsync_path "$LCB_BACKUP_DIR"
}

export_backup() {
  local name=${1:-"backup_$(date -u +%Y%m%dT%H%M%SZ)"}
  validate_backup_name "$name"
  load_pg_connection_env
  acquire_backup_lock

  local status_file extra_stamp=""
  status_file=$(resolve_stamp_target "${LCB_BACKUP_DIR}/last-success.json")
  if [[ $EUID -ne 0 && ! -w $(dirname -- "$status_file") ]]; then
    fail "stamp directory is not writable: $(dirname -- "$status_file")"
  fi
  if [[ -n $CLI_STAMP_FILE ]]; then
    extra_stamp=$(resolve_stamp_target "$CLI_STAMP_FILE")
    if [[ $EUID -ne 0 && ! -w $(dirname -- "$extra_stamp") ]]; then
      fail "stamp directory is not writable: $(dirname -- "$extra_stamp")"
    fi
  fi

  local final="${LCB_BACKUP_DIR}/${name}"
  [[ ! -e $final && ! -L $final ]] || fail "backup already exists: ${final}"

  local start_ms ts stage work_dir
  if [[ -r /proc/uptime ]]; then
    start_ms=$(awk '{ printf "%.0f", $1 * 1000 }' /proc/uptime)
  else
    start_ms=$(date +%s%3N)
  fi
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  stage="${LCB_BACKUP_DIR}/.backup_${ts}_$$.tmp"
  mkdir -m 0700 "$stage"
  register_cleanup "$stage"

  # When root runs pg_dump via `runuser -u postgres`, stage PG output in a private 0700
  # directory owned by postgres outside LCB_BACKUP_DIR (which may be owned by lcb:0700).
  local pg_work=""
  if [[ $PG_USE_POSTGRES_USER == 1 ]]; then
    pg_work=$(mktemp -d "${TMPDIR:-/tmp}/lcb-backup-export-XXXXXX")
    chmod 0700 "$pg_work"
    chown postgres:postgres "$pg_work"
    register_cleanup "$pg_work"
    work_dir="$pg_work"
  else
    work_dir="$stage"
  fi

  local stats_flag
  stats_flag=$(pg_dump_stats_flag)

  export LCB_DUMP_DIR="${work_dir}/dump"
  export LCB_DUMP_JOBS="$LCB_BACKUP_JOBS"
  export LCB_DUMP_COMPRESS="$LCB_BACKUP_COMPRESS"
  export LCB_DUMP_STATS="$stats_flag"

  pg_run "$PARSED_PGDATABASE" psql -XqAt -v ON_ERROR_STOP=1 \
    -v epoch_file="${work_dir}/epoch" \
    -v migrations_file="${work_dir}/migrations" \
    -v manifest_file="${work_dir}/manifest" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
SELECT floor(extract(epoch FROM transaction_timestamp()))::bigint \g :epoch_file
SELECT hash || '  drizzle/' || name || '/migration.sql'
  FROM drizzle.__drizzle_migrations ORDER BY id \g :migrations_file
\o :manifest_file
$(manifest_sql)
\o
\setenv SNAPSHOT :snapshot
\! pg_dump -Fd -j "\$LCB_DUMP_JOBS" --compress="\$LCB_DUMP_COMPRESS" --no-owner --no-acl --no-comments \${LCB_DUMP_STATS:+\$LCB_DUMP_STATS} --snapshot="\$SNAPSHOT" -f "\$LCB_DUMP_DIR"
\if :SHELL_ERROR
  DO \$\$ BEGIN RAISE EXCEPTION 'pg_dump failed'; END \$\$;
\endif
COMMIT;
SQL

  if [[ -n $pg_work ]]; then
    cp -R "${pg_work}/dump" "${stage}/dump"
    cp "${pg_work}/epoch" "${pg_work}/migrations" "${pg_work}/manifest" "${stage}/"
    rm -rf -- "$pg_work"
    unregister_cleanup "$pg_work"
  fi

  write_checksums "$stage"
  verify_backup "$stage"

  # Preserve restrictive 0700/0600 permissions and match backup root ownership when run as root.
  chmod 0700 "$stage" "${stage}/dump"
  chmod 0600 "${stage}/epoch" "${stage}/migrations" "${stage}/manifest" "${stage}/checksums.sha256"
  find "${stage}/dump" -maxdepth 1 -type f -exec chmod 0600 -- {} +
  local root_owner=""
  if [[ $EUID -eq 0 ]]; then
    root_owner=$(stat -c '%u:%g' "$LCB_BACKUP_DIR")
    chown -R "$root_owner" "$stage"
  fi

  # Make all staged files and metadata durable BEFORE publishing final backup and success stamp.
  fsync_tree "$stage"

  [[ ! -e $final && ! -L $final ]] || fail "backup already exists: ${final}"
  mv -T "$stage" "$final"
  unregister_cleanup "$stage"
  fsync_path "$LCB_BACKUP_DIR"

  local end_ms duration_ms total_bytes completed_at stamp_json
  if [[ -r /proc/uptime ]]; then
    end_ms=$(awk '{ printf "%.0f", $1 * 1000 }' /proc/uptime)
  else
    end_ms=$(date +%s%3N)
  fi
  duration_ms=$(( end_ms - start_ms ))
  if (( duration_ms < 0 )); then
    duration_ms=0
  fi
  total_bytes=$(du -sb "$final" | awk '{ print $1 }')
  completed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf -v stamp_json '{\n  "completedAt": "%s",\n  "backup": "%s",\n  "bytes": %s,\n  "durationMs": %s\n}\n' \
    "$completed_at" "$name" "$total_bytes" "$duration_ms"
  write_stamp_file "$status_file" "$stamp_json"
  if [[ -n $extra_stamp && $extra_stamp != "$status_file" ]]; then
    write_stamp_file "$extra_stamp" "$stamp_json"
  fi

  prune_backups
  info "Exported ${name} (${total_bytes} bytes in ${duration_ms} ms)"
}

restore_backup() {
  local backup_dir=${1%/} target_db=$2
  [[ -n $backup_dir ]] || fail "invalid backup directory: ${1}"
  validate_ident "target database" "$target_db"
  [[ ! -L $backup_dir ]] || fail "invalid backup directory (missing or symlink): ${backup_dir}"

  local backup_root
  backup_root=$(dirname -- "$backup_dir")
  if [[ -L $backup_root && ! -d $backup_root ]]; then
    fail "backup root directory is a broken symlink: ${backup_root}"
  fi
  [[ -d $backup_root ]] || fail "backup root directory does not exist: ${backup_root}"
  backup_root=$(realpath -e -- "$backup_root") ||
    fail "cannot resolve backup root directory: ${backup_root}"
  backup_dir="${backup_root}/$(basename -- "$backup_dir")"

  local restore_stage
  restore_stage=$(mktemp -d "${TMPDIR:-/tmp}/lcb-backup-restore-XXXXXX")
  chmod 0700 "$restore_stage"
  register_cleanup "$restore_stage"

  # Hold a shared lock on dirname "$backup_dir" from before validation through copying the
  # entire backup into our private staging directory and verifying that copy, so a concurrent
  # export/prune cannot delete or modify files under a running restore.
  exec 8<"$backup_root"
  flock -s 8

  if [[ -L $backup_dir || ! -d $backup_dir ]]; then
    flock -u 8
    exec 8<&-
    fail "invalid backup directory (missing or symlink): ${backup_dir}"
  fi
  if [[ -L ${backup_dir}/dump || ! -d ${backup_dir}/dump ]]; then
    flock -u 8
    exec 8<&-
    fail "invalid dump directory in ${backup_dir}"
  fi
  local req bad_dump_entries
  for req in checksums.sha256 epoch migrations manifest dump/toc.dat; do
    if [[ -L ${backup_dir}/${req} || ! -f ${backup_dir}/${req} ]]; then
      flock -u 8
      exec 8<&-
      fail "missing or symlinked ${req} in ${backup_dir}"
    fi
  done
  bad_dump_entries=$(find "${backup_dir}/dump" -maxdepth 1 -mindepth 1 ! -type f)
  if [[ -n $bad_dump_entries ]]; then
    flock -u 8
    exec 8<&-
    fail "unexpected non-regular file or symlink inside ${backup_dir}/dump"
  fi

  cp -P -R "${backup_dir}/dump" "${restore_stage}/dump"
  cp -P "${backup_dir}/migrations" "${backup_dir}/manifest" \
    "${backup_dir}/epoch" "${backup_dir}/checksums.sha256" "${restore_stage}/"
  chmod 0700 "${restore_stage}/dump"
  chmod 0600 "${restore_stage}/epoch" "${restore_stage}/migrations" \
    "${restore_stage}/manifest" "${restore_stage}/checksums.sha256"
  find "${restore_stage}/dump" -maxdepth 1 -type f -exec chmod 0600 -- {} +

  verify_backup "$restore_stage"
  flock -u 8
  exec 8<&-

  check_migrations_compatible "$restore_stage"
  load_pg_connection_env

  local grants_sql="${SCRIPT_DIR}/grants.sql"
  if [[ $LCB_RESTORE_SKIP_GRANTS != 1 ]]; then
    [[ -f $grants_sql ]] || fail "missing grants file: ${grants_sql}"
  fi

  # Preflight target DB absence, required superuser/roles BEFORE creating target database.
  local preflight_err
  preflight_err=$(pg_run postgres psql -XqAt -v ON_ERROR_STOP=1 \
    -v db="$target_db" \
    -v skip_own="$LCB_RESTORE_SKIP_OWNERSHIP_REPAIR" \
    -v skip_grants="$LCB_RESTORE_SKIP_GRANTS" \
    -v migrate_role="$LCB_MIGRATE_ROLE" \
    -v api_role="$LCB_API_ROLE" \
    -v import_role="$LCB_IMPORT_ROLE" \
    -v publisher_role="$LCB_PUBLISHER_ROLE" \
    -v monitor_role="$LCB_MONITOR_ROLE" \
    -v backup_role="$LCB_GRANT_BACKUP_ROLE" \
    -v service_login="$LCB_SERVICE_LOGIN" <<'SQL'
WITH checks AS (
  SELECT
    EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = :'db') AS db_exists,
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) AS is_super,
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = :'migrate_role') AS has_migrate,
    (
      SELECT string_agg(r, ', ' ORDER BY r)
      FROM unnest(ARRAY[:'api_role', :'import_role', :'publisher_role', :'monitor_role', :'backup_role']) AS r
      WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r)
    ) AS missing_runtime_roles,
    (
      :'service_login' <> ''
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = :'service_login')
    ) AS missing_service_login
)
SELECT CASE
  WHEN db_exists THEN format('target database already exists: %s', :'db')
  WHEN :'skip_own' <> '1' AND NOT is_super THEN
    format('ownership repair requires PostgreSQL superuser (connected as %s); pass --skip-ownership-repair only for non-production scratch tests', current_user)
  WHEN :'skip_own' <> '1' AND NOT has_migrate THEN
    format('required migration owner role %I does not exist; run postgres-setup.sh roles first', :'migrate_role')
  WHEN :'skip_grants' <> '1' AND missing_runtime_roles IS NOT NULL THEN
    format('required runtime role(s) missing (%s); run postgres-setup.sh roles first', missing_runtime_roles)
  WHEN :'skip_grants' <> '1' AND missing_service_login THEN
    format('required service_login role %I does not exist; run postgres-setup.sh roles first', :'service_login')
  ELSE 'ok'
END
FROM checks;
SQL
  )
  [[ $preflight_err == ok ]] || fail "$preflight_err"

  # When root runs pg_restore as `postgres`, move the staged dump/ into a private
  # postgres-owned directory so `postgres` never needs traversal into a root-owned staging dir
  # and cannot modify our reference migrations/manifest copies.
  local dump_source="${restore_stage}/dump"
  local pg_work=""
  if [[ $PG_USE_POSTGRES_USER == 1 ]]; then
    pg_work=$(mktemp -d "${TMPDIR:-/tmp}/lcb-backup-restore-pg-XXXXXX")
    chmod 0700 "$pg_work"
    register_cleanup "$pg_work"
    mv "${restore_stage}/dump" "${pg_work}/dump"
    chmod 0700 "${pg_work}/dump"
    find "${pg_work}/dump" -maxdepth 1 -type f -exec chmod 0600 -- {} +
    chown -R postgres:postgres "$pg_work"
    dump_source="${pg_work}/dump"
  fi

  info "Creating target database '${target_db}'"
  if [[ $LCB_RESTORE_TEMPLATE == template0 ]]; then
    pg_run postgres psql -XqAt -v ON_ERROR_STOP=1 -v db="$target_db" <<'SQL'
CREATE DATABASE :"db"
  WITH TEMPLATE = template0
       ENCODING = 'UTF8'
       LOCALE_PROVIDER = builtin
       BUILTIN_LOCALE = 'C.UTF-8';
SQL
  else
    validate_ident "LCB_RESTORE_TEMPLATE" "$LCB_RESTORE_TEMPLATE"
    pg_run postgres psql -XqAt -v ON_ERROR_STOP=1 \
      -v db="$target_db" -v tpl="$LCB_RESTORE_TEMPLATE" \
      <<<'CREATE DATABASE :"db" WITH TEMPLATE = :"tpl";'
  fi

  pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 <<'SQL'
CREATE EXTENSION IF NOT EXISTS postgis SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;
SQL

  local stats_flag
  stats_flag=$(pg_restore_stats_flag)

  # PostGIS dumps non-stock custom SRIDs via `COPY public.spatial_ref_sys FROM stdin;`.
  # Superuser restores (production/CI) always run pg_restore unfiltered so custom SRIDs
  # are preserved. For non-superuser scratch restores (--skip-ownership-repair) lacking
  # INSERT on public.spatial_ref_sys, skip that TOC entry ONLY when it contains zero rows
  # so custom SRIDs are never silently dropped.
  local restore_list_args=()
  local can_insert_srs
  can_insert_srs=$(pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 -c "
    SELECT CASE
      WHEN to_regclass('public.spatial_ref_sys') IS NULL THEN true
      ELSE has_table_privilege(current_user, 'public.spatial_ref_sys', 'INSERT')
    END
  ")
  if [[ $can_insert_srs != t ]]; then
    local full_toc srs_toc filtered_toc srs_rows
    full_toc="${restore_stage}/restore.full.list"
    srs_toc="${restore_stage}/restore.srs.list"
    filtered_toc="${restore_stage}/restore.filtered.list"
    pg_restore --list "$dump_source" >"$full_toc"
    if grep -E '^[0-9]+;[[:space:]]+[0-9]+[[:space:]]+[0-9]+[[:space:]]+TABLE DATA public spatial_ref_sys[[:space:]]' "$full_toc" >"$srs_toc"; then
      srs_rows=$(pg_restore -L "$srs_toc" -f - "$dump_source" | awk '
        /^COPY public\.spatial_ref_sys / { in_copy = 1; next }
        /^\\\.$/ { in_copy = 0; next }
        in_copy { count++ }
        END { print count + 0 }
      ')
      if [[ $srs_rows == 0 ]]; then
        grep -vE '^[0-9]+;[[:space:]]+[0-9]+[[:space:]]+[0-9]+[[:space:]]+TABLE DATA public spatial_ref_sys[[:space:]]' "$full_toc" >"$filtered_toc"
        if [[ -n $pg_work ]]; then
          cp "$filtered_toc" "${pg_work}/restore.filtered.list"
          chmod 0600 "${pg_work}/restore.filtered.list"
          chown postgres:postgres "${pg_work}/restore.filtered.list"
          filtered_toc="${pg_work}/restore.filtered.list"
        fi
        restore_list_args=(-L "$filtered_toc")
      fi
    fi
  fi

  info "Restoring ${backup_dir}/dump into '${target_db}' (jobs=${LCB_BACKUP_JOBS})"
  PGOPTIONS='-c maintenance_work_mem=512MB -c max_parallel_maintenance_workers=2 -c synchronous_commit=off' \
    pg_run "$target_db" pg_restore -Fd -j "$LCB_BACKUP_JOBS" --exit-on-error --no-owner --no-acl \
      ${stats_flag:+"$stats_flag"} "${restore_list_args[@]}" -d "$target_db" "$dump_source"

  # Step 2: Repair ownership BEFORE validation and BEFORE applying runtime grants.
  # Owned/identity sequences (deptype IN ('a', 'i')) are excluded because PostgreSQL
  # transfers them atomically when their owning table changes owner (avoids 0A000).
  if [[ $LCB_RESTORE_SKIP_OWNERSHIP_REPAIR != 1 ]]; then
    pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 -v migrate_role="$LCB_MIGRATE_ROLE" <<'SQL'
SELECT set_config('lcb.migrate_role', :'migrate_role', false);
-- BEGIN LCB_OWNERSHIP_REPAIR_SQL
DO $$
DECLARE
  migrate_role text := COALESCE(NULLIF(current_setting('lcb.migrate_role', true), ''), 'lcb_migrate');
  obj          record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'ownership repair requires superuser privileges';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = migrate_role) THEN
    RAISE EXCEPTION 'migration owner role "%" does not exist', migrate_role;
  END IF;

  EXECUTE format('ALTER DATABASE %I OWNER TO %I', current_database(), migrate_role);
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT ALL ON DATABASE %I TO %I', current_database(), migrate_role);

  EXECUTE format('ALTER SCHEMA public OWNER TO %I', migrate_role);
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'drizzle') THEN
    EXECUTE format('ALTER SCHEMA drizzle OWNER TO %I', migrate_role);
    REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;
    EXECUTE format('GRANT USAGE, CREATE ON SCHEMA drizzle TO %I', migrate_role);
  END IF;

  FOR obj IN
    SELECT n.nspname AS sch, c.relname AS rel, c.relkind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'
      )
      AND NOT (
        c.relkind = 'S' AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_class'::regclass
            AND d.objid = c.oid
            AND d.deptype IN ('a', 'i')
        )
      )
    ORDER BY n.nspname, c.relkind, c.relname
  LOOP
    CASE obj.relkind
      WHEN 'm' THEN EXECUTE format('ALTER MATERIALIZED VIEW %I.%I OWNER TO %I', obj.sch, obj.rel, migrate_role);
      WHEN 'v' THEN EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', obj.sch, obj.rel, migrate_role);
      WHEN 'S' THEN EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO %I', obj.sch, obj.rel, migrate_role);
      ELSE          EXECUTE format('ALTER TABLE %I.%I OWNER TO %I', obj.sch, obj.rel, migrate_role);
    END CASE;
  END LOOP;

  FOR obj IN
    SELECT n.nspname AS sch, p.proname AS fn, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
      )
    ORDER BY n.nspname, p.proname, args
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%I(%s) OWNER TO %I', obj.sch, obj.fn, obj.args, migrate_role);
  END LOOP;

  FOR obj IN
    SELECT n.nspname AS sch, t.typname AS typ
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname IN ('public', 'drizzle')
      AND t.typtype IN ('e', 'd')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e'
      )
    ORDER BY n.nspname, t.typname
  LOOP
    EXECUTE format('ALTER TYPE %I.%I OWNER TO %I', obj.sch, obj.typ, migrate_role);
  END LOOP;

  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION pg_catalog.pg_logical_emit_message(boolean, text, text, boolean) TO %I',
    migrate_role
  );
END
$$;
-- END LCB_OWNERSHIP_REPAIR_SQL
SQL
  fi

  # Step 3: Validate restored migrations, row counts, AND final ownership BEFORE applying runtime grants.
  local tmp_migrations tmp_manifest
  if [[ -n $pg_work ]]; then
    tmp_migrations="${pg_work}/restored_migrations"
    tmp_manifest="${pg_work}/restored_manifest"
  else
    tmp_migrations="${restore_stage}/restored_migrations"
    tmp_manifest="${restore_stage}/restored_manifest"
  fi

  pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 \
    -v migrations_file="$tmp_migrations" \
    -v manifest_file="$tmp_manifest" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT hash || '  drizzle/' || name || '/migration.sql'
  FROM drizzle.__drizzle_migrations ORDER BY id \g :migrations_file
\o :manifest_file
$(manifest_sql)
\o
COMMIT;
SQL

  diff -u "${restore_stage}/migrations" "$tmp_migrations" ||
    fail "restored drizzle.__drizzle_migrations differs from backup"
  diff -u "${restore_stage}/manifest" "$tmp_manifest" ||
    fail "restored table row-count manifest differs from backup"

  if [[ $LCB_RESTORE_SKIP_OWNERSHIP_REPAIR != 1 ]]; then
    local foreign_count
    foreign_count=$(pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 -v migrate_role="$LCB_MIGRATE_ROLE" <<'SQL'
SELECT (
  SELECT count(*) FROM pg_catalog.pg_database
  WHERE datname = current_database() AND pg_get_userbyid(datdba) <> :'migrate_role'
) + (
  SELECT count(*) FROM pg_catalog.pg_namespace
  WHERE nspname IN ('public', 'drizzle') AND pg_get_userbyid(nspowner) <> :'migrate_role'
) + (
  SELECT count(*)
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(c.relowner) <> :'migrate_role'
) + (
  SELECT count(*)
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(p.proowner) <> :'migrate_role'
) + (
  SELECT count(*)
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname IN ('public', 'drizzle')
    AND t.typtype IN ('e', 'd')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e'
    )
    AND pg_get_userbyid(t.typowner) <> :'migrate_role'
);
SQL
    )
    [[ $foreign_count == 0 ]] ||
      fail "restored database '${target_db}' still has ${foreign_count} object(s) not owned by ${LCB_MIGRATE_ROLE}"
  fi

  # Step 4: Only after data, migrations, and ownership pass verification, apply runtime grants.
  if [[ $LCB_RESTORE_SKIP_GRANTS != 1 ]]; then
    info "Applying least-privilege runtime grants from ${grants_sql}"
    local grant_vars=(
      -v "api_role=${LCB_API_ROLE}"
      -v "import_role=${LCB_IMPORT_ROLE}"
      -v "publisher_role=${LCB_PUBLISHER_ROLE}"
      -v "monitor_role=${LCB_MONITOR_ROLE}"
      -v "backup_role=${LCB_GRANT_BACKUP_ROLE}"
    )
    [[ -n $LCB_SERVICE_LOGIN ]] && grant_vars+=(-v "service_login=${LCB_SERVICE_LOGIN}")
    pg_run "$target_db" psql -X -v ON_ERROR_STOP=1 "${grant_vars[@]}" <"$grants_sql"
  fi

  local can_checkpoint
  can_checkpoint=$(pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 -c "
    SELECT EXISTS (
      SELECT 1 FROM pg_roles
      WHERE rolname = current_user
        AND (rolsuper OR pg_has_role(current_user, 'pg_checkpoint', 'USAGE'))
    )
  ")
  if [[ $can_checkpoint == t ]]; then
    pg_run "$target_db" psql -XqAt -v ON_ERROR_STOP=1 -c "CHECKPOINT;"
  fi

  info "Restored and verified '${target_db}' from ${backup_dir}"
}

usage() {
  cat >&2 <<'EOF'
Usage: deploy/live/backup.sh [--role <ROLE>] [--stamp-file <PATH>] [--skip-ownership-repair] [--skip-grants] <export [NAME]|verify <BACKUP_DIR>|restore <BACKUP_DIR> <TARGET_DB>|prune>

Subcommands:
  export [NAME]                  Create a snapshot-consistent parallel zstd backup,
                                 checksum & fsync it, update last-success.json, and prune
  verify <BACKUP_DIR>            Verify parallel SHA-256 checksums, metadata, and dump TOC
  restore <BACKUP_DIR> <DB>      Verify backup, checkout migration compatibility & roles,
                                 restore into new UTF8/C.UTF-8 DB, repair & verify ownership,
                                 validate migrations/counts, apply grants.sql, CHECKPOINT
  prune                          Remove stale .backup_*.tmp (>1d) and old valid backups
                                 beyond LCB_BACKUP_KEEP_DAILY (skipping damaged candidates)

Environment variables:
  LCB_BACKUP_DIR         Backup root directory (default: /var/lib/lcb-backup)
  LCB_PG_DB              Source database when DATABASE_URL is unset (default: localcardboard)
  LCB_BACKUP_ROLE        Optional PostgreSQL role override (same as --role)
  LCB_BACKUP_JOBS        Parallel worker count (default: min(nproc, 4))
  LCB_BACKUP_KEEP_DAILY  Minimum valid daily backups retained (default: 7)
  LCB_BACKUP_COMPRESS    pg_dump compression spec (default: zstd:3)
  LCB_MIGRATIONS_DIR     Checkout drizzle/ directory for restore compatibility preflight
  DATABASE_URL           Optional libpq connection URI (parsed from env, never passed on argv)
EOF
  exit 2
}

case ${1:-} in
  export)
    [[ $# -le 2 ]] || usage
    export_backup "${2:-}"
    ;;
  verify)
    [[ $# -eq 2 ]] || usage
    verify_backup "$2"
    info "Verified backup $2"
    ;;
  restore)
    [[ $# -eq 3 ]] || usage
    restore_backup "$2" "$3"
    ;;
  prune)
    [[ $# -eq 1 ]] || usage
    prune_backups
    ;;
  *)
    usage
    ;;
esac
