use std::collections::HashMap;
use std::env::VarError;
use std::error::Error as StdError;
use std::ffi::CStr;

use percent_encoding::percent_decode_str;
use postgres::types::{FromSql, Type};
use postgres::{Client, Config, IsolationLevel, NoTls, Row, Transaction};

use crate::{Error, Result, bail};

pub fn config(url: &str) -> Result<Config> {
    config_with(url, |name| std::env::var(name))
}

/// Reads a database address as the site does, so a snapshot can't come from another database.
/// The site's driver and pg, which the imports use, can fill in a missing part differently. So
/// an address must name the database. It may leave out the server if PGHOST names one, and the
/// user if both drivers would use the account this runs as.
fn config_with(
    url: &str,
    env: impl Fn(&str) -> std::result::Result<String, VarError>,
) -> Result<Config> {
    let set = |name: &str| match env(name) {
        Err(VarError::NotUnicode(_)) => bail!("{name} isn't text"),
        value => Ok(value.ok().filter(|value| !value.is_empty())),
    };
    let default_port = || match set("PGPORT")?.map(|port| port.parse()) {
        None => Ok(5432),
        Some(Ok(port)) if port != 0 => Ok(port),
        Some(_) => bail!("PGPORT isn't a port number"),
    };
    let body = url
        .strip_prefix("postgres://")
        .or_else(|| url.strip_prefix("postgresql://"));
    let mut config = match body {
        Some(body) => url_config(body, set, default_port)?,
        None => {
            let mut config = parse(url)?;
            if config.get_hosts().is_empty() {
                let port = config.get_ports().first().copied();
                add_servers(&mut config, &env_server(set)?, port, default_port)?;
            } else if config.get_ports().is_empty() {
                config.port(default_port()?);
            }
            config
        }
    };
    if config.get_dbname().is_none() {
        return Err(refusal("names no database. Write it after the server"));
    }
    if config.get_user().is_none() {
        let account = account();
        let site = set("PGUSERNAME")?.or(set("PGUSER")?).or(account.clone());
        let imports = set("PGUSER")?.or(set("USER")?);
        if account.is_none() || site != account || imports != account {
            return Err(refusal(
                "names no user, and PGUSERNAME, PGUSER or USER doesn't name the account this \
                 runs as. Write the user before the server",
            ));
        }
    }
    if config.get_password().is_none()
        && let Some(password) = set("PGPASSWORD")?
    {
        config.password(password);
    }
    Ok(config)
}

fn parse(url: &str) -> Result<Config> {
    url.parse().map_err(|e| Error(format!("database URL: {e}")))
}

/// Never repeats the address, which can hold a password.
fn refusal(why: &str) -> Error {
    Error(format!(
        "the database address {why}, as in postgresql://user@host:5432/database or \
         postgresql://user@/database?host=/run/postgresql"
    ))
}

/// The name of the account this runs as, which the driver uses when it's given no user.
fn account() -> Option<String> {
    let mut texts = [0; 4096];
    let mut entry = std::mem::MaybeUninit::uninit();
    let mut found = std::ptr::null_mut();
    // SAFETY: the pointers and the length describe live buffers, and a found entry's name
    // points into `texts`.
    unsafe {
        let (at, len) = (texts.as_mut_ptr(), texts.len());
        libc::getpwuid_r(libc::geteuid(), entry.as_mut_ptr(), at, len, &mut found);
        let name = CStr::from_ptr(found.as_ref()?.pw_name);
        Some(name.to_str().ok()?.to_owned())
    }
}

/// Reads what names the database itself, and leaves the other settings to the driver.
fn url_config(
    body: &str,
    set: impl Fn(&str) -> Result<Option<String>>,
    default_port: impl Fn() -> Result<u16>,
) -> Result<Config> {
    let (authority, tail) = body.split_at(body.find(['/', '?']).unwrap_or(body.len()));
    // The imports' driver ends the server at it, and takes what comes before for the server.
    if authority.contains('#') {
        return Err(refusal(
            "has a # before the database. Write it as %23 in a password",
        ));
    }
    let (credentials, hosts) = authority.rsplit_once('@').unwrap_or(("", authority));
    let (user, password) = credentials.split_once(':').unwrap_or((credentials, ""));
    // The site's driver reads the rest with `new URL`, which leaves out spaces at the end, tabs
    // and line breaks, and follows dots as folders.
    let tail = tail
        .trim_end_matches(|c: char| c <= ' ')
        .replace(['\t', '\n', '\r'], "");
    let tail = tail.split('#').next().unwrap_or("");
    let (path, query) = tail.split_once('?').unwrap_or((tail, ""));

    if path
        .split('/')
        .any(|name| matches!(&*decoded(name), "." | ".."))
    {
        bail!("the database URL has dots where the database's name goes");
    }

    let mut named: HashMap<String, String> = HashMap::new();
    let mut rest = Vec::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = setting(key);
        match key.as_str() {
            "host" | "port" | "user" | "database" => {
                named.insert(key, setting(value));
            }
            "hostaddr" => bail!(
                "hostaddr can send a snapshot to a different server from the site. Use host instead"
            ),
            // The site passes this on to Postgres, which doesn't know it.
            "dbname" => bail!("the site can't use dbname. Name the database after the server"),
            _ => rest.push(pair),
        }
    }
    // An @ here would end the credentials for the driver.
    let mut config = parse(&format!("postgresql://?{}", rest.join("&")).replace('@', "%40"))?;

    let given = |key: &str| named.get(key).filter(|value| !value.is_empty());
    let port = match given("port").map(|port| port.parse()) {
        None => None,
        Some(Ok(port)) if port != 0 => Some(port),
        Some(_) => bail!("the port setting in the database URL isn't a port number"),
    };
    let in_url = servers(hosts, decoded)?;
    let imports_port = port.or(in_url.first().and_then(|server| server.port));
    let servers = match given("host") {
        Some(hosts) => servers(hosts, str::to_owned)?,
        None if in_url.iter().any(|server| !server.name.is_empty()) => in_url,
        // The imports can't read a port without a server.
        None if !in_url.is_empty() => return Err(refusal(NO_SERVER)),
        None => env_server(&set)?,
    };
    add_servers(&mut config, &servers, port, default_port)?;
    if let (Some(port), [chosen]) = (imports_port, config.get_ports())
        && port != *chosen
    {
        return Err(refusal(
            "names two ports, and the site and its imports would each use another. Write one",
        ));
    }

    let user = Some(decoded(user)).filter(|user| !user.is_empty());
    let password = decoded(password);
    let database = decoded(path.strip_prefix('/').unwrap_or(path));
    if given("database").is_some_and(|named| *named != database) {
        return Err(refusal(
            "has a database setting, which the site's imports don't read. Write the database after \
             the server",
        ));
    }
    if let Some(user) = given("user").or(user.as_ref()) {
        config.user(user);
    }
    if !password.is_empty() {
        config.password(password);
    }
    if !database.is_empty() {
        config.dbname(&database);
    }
    for key in ["user", "database"] {
        if named.get(key).is_some_and(String::is_empty) {
            bail!("the {key} setting in the database URL is empty");
        }
    }
    Ok(config)
}

struct Server {
    name: String,
    port: Option<u16>,
}

fn servers(list: &str, name: impl Fn(&str) -> String) -> Result<Vec<Server>> {
    let entries = list.split(',').filter(|entry| !entry.is_empty());
    entries
        .map(|entry| {
            let (named, port) = name_and_port(entry);
            let port = match port {
                "" => None,
                port => match port.parse() {
                    Ok(port) => Some(port).filter(|&port| port != 0),
                    Err(_) => bail!("a port in the database URL or PGHOST isn't a port number"),
                },
            };
            Ok(Server {
                name: name(named),
                port,
            })
        })
        .collect()
}

const NO_SERVER: &str =
    "names no server, and PGHOST isn't one server without a port. Write the server in it";

/// The server in PGHOST. The imports take all of PGHOST for one name.
fn env_server(set: impl Fn(&str) -> Result<Option<String>>) -> Result<Vec<Server>> {
    let host = set("PGHOST")?.unwrap_or_default();
    let servers = servers(&host, str::to_owned)?;
    match &servers[..] {
        [server] if server.name == host => Ok(servers),
        _ => Err(refusal(NO_SERVER)),
    }
}

fn name_and_port(entry: &str) -> (&str, &str) {
    let digits = |port: &str| port.bytes().all(|byte| byte.is_ascii_digit());
    let bracketed = entry
        .strip_prefix('[')
        .and_then(|rest| rest.split_once(']'));
    match bracketed {
        Some((name, "")) => return (name, ""),
        Some((name, rest)) => {
            if let Some(port) = rest.strip_prefix(':').filter(|port| digits(port)) {
                return (name, port);
            }
        }
        None => {}
    }
    match entry.split_once(':') {
        Some((name, port)) if digits(port) => (name, port),
        // More colons make it an IPv6 address.
        _ => (entry, ""),
    }
}

/// A list that starts with a socket's folder is that socket alone. Elsewhere in a list the
/// site takes a folder for a host name, which it can't find.
fn add_servers(
    config: &mut Config,
    servers: &[Server],
    port: Option<u16>,
    default_port: impl Fn() -> Result<u16>,
) -> Result<()> {
    let is_socket = |server: &&Server| server.name.contains('/');
    let mut ports = Vec::new();
    match servers.first() {
        None => return Err(refusal(NO_SERVER)),
        Some(socket) if is_socket(&socket) => {
            config.host_path(&socket.name);
            ports.push(socket.port.or(port).map_or_else(&default_port, Ok)?);
        }
        Some(_) => {
            for server in servers.iter().filter(|server| !is_socket(server)) {
                config.host(match server.name.as_str() {
                    "" => "localhost",
                    name => name,
                });
                ports.push(port.or(server.port).map_or_else(&default_port, Ok)?);
            }
        }
    }
    if config.get_ports().is_empty() {
        for port in ports {
            config.port(port);
        }
    }
    Ok(())
}

/// The key or the value of a setting in a URL.
fn setting(text: &str) -> String {
    percent_decode_str(&text.replace('+', " "))
        .decode_utf8_lossy()
        .into_owned()
}

/// Another part of a URL, which stays as it is written when it can't be decoded.
fn decoded(text: &str) -> String {
    let escapes = text.split('%').skip(1);
    let whole = |escape: &str| {
        let digits = escape.as_bytes().get(..2);
        digits.is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit))
    };
    if escapes.into_iter().all(whole)
        && let Ok(decoded) = percent_decode_str(text).decode_utf8()
    {
        return decoded.into_owned();
    }
    text.to_owned()
}

pub fn connect(url: &str) -> Result<Client> {
    let mut config = config(url)?;
    config.application_name("lcb-search");
    Ok(config.connect(NoTls)?)
}

pub fn read_only(client: &mut Client) -> Result<Transaction<'_>> {
    Ok(client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()?)
}

/// Postgres's clock when the read began, in ms since the epoch. It is the start of the
/// transaction, so it is never later than the data the read sees.
pub fn read_time(transaction: &mut Transaction<'_>) -> Result<i64> {
    Ok(transaction
        .query_one(
            "SELECT floor(extract(epoch FROM transaction_timestamp()) * 1000)::int8",
            &[],
        )?
        .get(0))
}

pub fn share_snapshot(transaction: &mut Transaction<'_>, id: &str) -> Result<()> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        bail!("{id:?} isn't a snapshot id");
    }
    transaction.batch_execute(&format!("SET TRANSACTION SNAPSHOT '{id}'"))?;
    Ok(())
}

pub fn stream(
    transaction: &mut Transaction<'_>,
    cursor: &str,
    sql: &str,
    batch: u32,
    mut each: impl FnMut(&Row) -> Result<()>,
) -> Result<u64> {
    transaction.batch_execute(&format!("DECLARE {cursor} NO SCROLL CURSOR FOR {sql}"))?;
    let fetch = transaction.prepare(&format!("FETCH {batch} FROM {cursor}"))?;
    let mut rows = 0;
    loop {
        let fetched = transaction.query(&fetch, &[])?;
        if fetched.is_empty() {
            break;
        }
        for row in &fetched {
            each(row)?;
        }
        rows += fetched.len() as u64;
    }
    transaction.batch_execute(&format!("CLOSE {cursor}"))?;
    Ok(rows)
}

pub fn columns<const N: usize>(row: &Row, names: [&str; N]) -> Result<[usize; N]> {
    let mut at = [0; N];
    for (slot, name) in at.iter_mut().zip(names) {
        let Some(found) = row.columns().iter().position(|c| c.name() == name) else {
            bail!("the query has no column {name}");
        };
        *slot = found;
    }
    Ok(at)
}

/// Binds each named column's index in `row`, found on the first row and kept in `cache`.
macro_rules! named_columns {
    ($cache:ident in $row:expr => $($name:ident)*) => {
        let [$($name),*] =
            *$cache.get_or_insert($crate::db::columns($row, [$(stringify!($name)),*])?);
    };
}
pub(crate) use named_columns;

pub fn get<'a, T: FromSql<'a>>(row: &'a Row, at: usize) -> Result<T> {
    row.try_get(at)
        .map_err(|e| Error(format!("column {}: {e}", row.columns()[at].name())))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Uuid(pub [u8; 16]);

impl<'a> FromSql<'a> for Uuid {
    fn from_sql(
        _: &Type,
        raw: &'a [u8],
    ) -> std::result::Result<Self, Box<dyn StdError + Sync + Send>> {
        Ok(Uuid(raw.try_into()?))
    }

    fn accepts(ty: &Type) -> bool {
        *ty == Type::UUID
    }
}

impl std::fmt::Display for Uuid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (i, b) in self.0.iter().enumerate() {
            if matches!(i, 4 | 6 | 8 | 10) {
                f.write_str("-")?;
            }
            write!(f, "{b:02x}")?;
        }
        Ok(())
    }
}

pub fn cents(text: &str) -> Result<i64> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || fraction.len() > 2 || !(fraction.is_empty() || digits(fraction)) {
        bail!("price {text:?} isn't dollars and cents");
    }
    let whole: i64 = whole
        .parse()
        .map_err(|_| Error(format!("price {text:?} is too large")))?;
    let fraction: i64 = match fraction.as_bytes() {
        [] => 0,
        [a] => i64::from(a - b'0') * 10,
        [a, b] => i64::from(a - b'0') * 10 + i64::from(b - b'0'),
        _ => unreachable!(),
    };
    whole
        .checked_mul(100)
        .and_then(|c| c.checked_add(fraction))
        .ok_or_else(|| Error(format!("price {text:?} is too large")))
}

pub fn number(text: Option<&str>) -> Result<f64> {
    match text {
        None => Ok(f64::NAN),
        Some(text) => text
            .parse()
            .map_err(|_| Error(format!("{text:?} isn't a number"))),
    }
}

#[cfg(test)]
mod proofs;

#[cfg(test)]
mod properties;

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    use postgres::config::Host;

    use super::*;

    type Env = std::result::Result<String, VarError>;

    fn env<'a>(vars: &'a [(&str, &str)]) -> impl Fn(&str) -> Env + 'a {
        move |name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
                .or_else(|| account().filter(|_| name == "USER"))
                .ok_or(VarError::NotPresent)
        }
    }

    fn refused(address: &str, vars: &[(&str, &str)]) -> String {
        match config_with(address, env(vars)) {
            Ok(_) => panic!("{address} with {vars:?} was accepted"),
            Err(Error(reason)) => reason,
        }
    }

    fn dialed(url: &str, env: impl Fn(&str) -> Env) -> Vec<(Host, u16)> {
        let config = config_with(url, env).unwrap();
        let ports = config.get_ports();
        assert!(
            ports.len() <= 1 || ports.len() == config.get_hosts().len(),
            "{url}: {ports:?}"
        );
        let port = |i| ports.get(i).or(ports.first()).copied().unwrap_or(5432);
        config
            .get_hosts()
            .iter()
            .cloned()
            .zip((0..).map(port))
            .collect()
    }

    fn unix(path: &str) -> Host {
        Host::Unix(path.into())
    }

    fn tcp(name: &str) -> Host {
        Host::Tcp(name.into())
    }

    const PGHOST: (&str, &str) = ("PGHOST", "/run/lcb");

    #[test]
    fn socket_and_tcp_targets_do_not_fall_back_to_one_another() {
        let settings = env(&[("PGPORT", "5499")]);
        assert_eq!(
            dialed("postgresql://%2Frun%2Fa:5502,b/db?port=5502", &settings),
            [(unix("/run/a"), 5502)]
        );
        assert_eq!(
            dialed("postgresql:///db?host=/run/a,/run/b:5501", &settings),
            [(unix("/run/a"), 5499)]
        );
        assert_eq!(
            dialed("postgresql://a,%2Frun%2Fb:5502,c:5501/db", &settings),
            [(tcp("a"), 5499), (tcp("c"), 5501)]
        );
    }

    #[test]
    fn refuses_a_host_address_override_the_site_does_not_use() {
        let url = "postgresql://localhost/db?host%61ddr=127.0.0.2";
        let Err(Error(reason)) = config_with(url, env(&[])) else {
            panic!("the builder could connect to a different server from the site");
        };
        assert!(reason.contains("hostaddr"));
        assert!(!reason.contains("127.0.0.2"));
    }

    #[test]
    fn refuses_a_dbname_setting_the_site_cannot_use() {
        let settings = env(&[("PGDATABASE", "other")]);
        for url in [
            "postgresql://localhost/db?dbname=secret",
            "postgresql://localhost/db?db%6eame=secret&dbname=",
            "postgresql://localhost?dbname=secret",
        ] {
            let Err(Error(reason)) = config_with(url, &settings) else {
                panic!("{url} was accepted");
            };
            assert!(reason.contains("dbname"), "{reason}");
            assert!(!reason.contains("secret"), "{reason}");
        }
    }

    #[test]
    fn refuses_an_address_without_a_part_the_site_or_its_imports_would_fill_in_otherwise() {
        let account = account().unwrap();
        let account = account.as_str();
        for (address, vars, part) in [
            ("postgresql://ann@/db", &[][..], "server"),
            ("postgresql://ann@/db", &[("PGHOST", "")], "server"),
            ("postgresql://ann@/db", &[("PGHOST", "a,b")], "server"),
            (
                "postgresql://ann@/db",
                &[("PGHOST", "/run/a:5501")],
                "server",
            ),
            ("postgresql://ann@/db", &[("PGHOST", "[::1]")], "server"),
            ("postgresql://ann@:5501/db", &[PGHOST], "server"),
            ("postgresql://ann@/db?host=,", &[PGHOST], "server"),
            ("user=ann dbname=db", &[], "server"),
            ("postgresql://localhost/db", &[("PGUSER", "ann")], "user"),
            (
                "postgresql://localhost/db",
                &[("PGUSERNAME", "ann")],
                "user",
            ),
            ("postgresql://localhost/db", &[("USER", "ann")], "user"),
            ("postgresql://localhost/db", &[("USER", "")], "user"),
            ("postgresql://:secret@localhost/db", &[("USER", "")], "user"),
            ("host=localhost dbname=db", &[("PGUSER", "ann")], "user"),
            ("postgresql://ann@localhost", &[], "database"),
            ("postgresql://ann@localhost/?user=ann", &[], "database"),
            (
                "postgresql://ann@localhost/",
                &[("PGDATABASE", "db")],
                "database",
            ),
            ("host=localhost user=ann", &[], "database"),
        ] {
            let reason = refused(address, vars);
            assert!(
                reason.contains(&format!("names no {part}")),
                "{address}: {reason}"
            );
            assert!(
                reason.contains("postgresql://user@host:5432/database"),
                "{reason}"
            );
        }
        for vars in [
            &[][..],
            &[("PGUSER", ""), ("PGUSERNAME", "")],
            &[("PGUSER", account), ("USER", "ann")],
            &[("PGUSERNAME", account)],
        ] {
            let config = config_with("postgresql://localhost/db", env(vars)).unwrap();
            assert_eq!(config.get_user(), None, "{vars:?}");
        }
    }

    #[test]
    fn refuses_a_database_setting_the_imports_would_not_read() {
        for address in [
            "postgresql://localhost?database=db",
            "postgresql://localhost/a?database=db",
        ] {
            assert!(
                refused(address, &[]).contains("database setting"),
                "{address}"
            );
        }
        let config = config_with("postgresql://localhost/db?database=db", env(&[])).unwrap();
        assert_eq!(config.get_dbname(), Some("db"));
    }

    #[test]
    fn a_refusal_never_repeats_a_password() {
        for address in [
            "postgresql://ann:secret@localhost",
            "postgresql://ann:secret@/db",
            "postgresql://:secret@localhost/db",
            "postgresql://ann:secret@localhost/db?nope=1",
            "postgresql://ann:top?secret@localhost/db?host=a",
            "postgresql://ann:top/?secret@localhost/db?host=a",
            "postgres:/ann:secret@localhost/db?host=a",
            "Postgresql://ann:secret@localhost/db?host=a",
            "host=localhost user=ann password=top secret=1",
            "host=localhost dbname=db password=secret",
        ] {
            let reason = refused(address, &[("USER", ""), ("PGPASSWORD", "secret")]);
            assert!(!reason.contains("secret"), "{address}: {reason}");
        }
    }

    #[test]
    fn the_password_is_the_one_in_the_url_or_pgpassword() {
        let settings = env(&[("PGPASSWORD", "from@env")]);
        for (url, password) in [
            ("postgresql://ann@localhost/db", "from@env"),
            ("postgresql://ann:@localhost/db", "from@env"),
            ("postgresql://ann:from%40url@localhost/db", "from@url"),
            ("host=localhost user=ann dbname=db", "from@env"),
            (
                "host=localhost user=ann dbname=db password=from@url",
                "from@url",
            ),
        ] {
            let config = config_with(url, &settings).unwrap();
            assert_eq!(config.get_password(), Some(password.as_bytes()), "{url}");
        }
        let config = config_with("postgresql://ann@localhost/db", env(&[])).unwrap();
        assert_eq!(config.get_password(), None);
    }

    #[test]
    fn reads_what_follows_the_servers_as_the_site_does() {
        for (url, database) in [
            ("postgresql://localhost/db ", "db"),
            ("postgresql://localhost/db\r\n", "db"),
            ("postgresql://localhost/d\tb?port=5501 ", "db"),
            ("postgresql://localhost/db%20", "db "),
            ("postgresql://localhost/.db/...", ".db/..."),
        ] {
            let config = config_with(url, env(&[])).unwrap();
            assert_eq!(config.get_dbname(), Some(database), "{url:?}");
        }
        for path in ["..", "x/../db", "%2e/db", "db/.%2E "] {
            let url = format!("postgresql://localhost/{path}");
            let Err(Error(reason)) = config_with(&url, env(&[])) else {
                panic!("{url} was accepted");
            };
            assert!(reason.contains("dots"), "{reason}");
        }
    }

    #[test]
    fn an_at_sign_in_a_socket_folder_is_not_a_user_name() {
        let url = "postgresql:///db?host=/run/a@b&port=5501";
        assert_eq!(dialed(url, env(&[])), [(unix("/run/a@b"), 5501)]);
    }

    #[test]
    fn the_last_host_and_port_settings_win_even_when_empty() {
        let settings = env(&[PGHOST, ("PGPORT", "5499")]);
        for (query, host, port) in [
            ("port=5501&port=", tcp("localhost"), 5499),
            ("port=5501&%70ort=5502", tcp("localhost"), 5502),
            ("port=5501&port", tcp("localhost"), 5499),
            ("&port=5501&", tcp("localhost"), 5501),
            ("host=/run/other&%68ost=", tcp("localhost"), 5499),
            ("host=a&host=b&port=5502", tcp("b"), 5502),
        ] {
            let url = format!("postgresql://localhost/db?{query}");
            assert_eq!(dialed(&url, &settings), [(host, port)], "{url}");
        }
        assert_eq!(
            dialed("postgresql://localhost:5432/db?port=5501&port=", settings),
            [(tcp("localhost"), 5432)]
        );
    }

    #[test]
    fn a_host_in_the_query_can_name_a_port() {
        let settings = env(&[PGHOST, ("PGPORT", "5499")]);
        for (host, want) in [
            ("localhost:5501", tcp("localhost")),
            ("%2Frun%2Fother%3A5501", unix("/run/other")),
            ("/run/other:5501", unix("/run/other")),
            ("%5B::1%5D:5501", tcp("::1")),
        ] {
            for server in ["", "unused", "unused:5501"] {
                let url = format!("postgresql://{server}/db?host={host}");
                assert_eq!(dialed(&url, &settings), [(want.clone(), 5501)], "{url}");
            }
        }
    }

    #[test]
    fn refuses_two_ports_the_site_and_its_imports_choose_between() {
        for url in [
            "postgresql://localhost:5501/db?host=/run/other",
            "postgresql://localhost:5501/db?host=b",
            "postgresql://localhost:5501/db?host=/run/other:5502",
            "postgresql://%2Frun%2Fother:5502/db?port=5501",
            "postgresql:///db?host=/run/other:5502&port=5501",
        ] {
            assert!(refused(url, &[]).contains("two ports"), "{url}");
        }
        let url = "postgresql://localhost:5501/db?host=/run/other";
        let settings = env(&[("PGPORT", "5501")]);
        assert_eq!(dialed(url, settings), [(unix("/run/other"), 5501)]);
        let url = "postgresql://localhost:5501/db?host=/run/other&port=5502";
        assert_eq!(dialed(url, env(&[])), [(unix("/run/other"), 5502)]);
    }

    #[test]
    fn refuses_a_hash_before_the_database_without_repeating_it() {
        for url in [
            "postgresql://ann:12#secret@localhost/db",
            "postgresql://ann:#secret@localhost/db",
            "postgresql://local#host/db",
        ] {
            let reason = refused(url, &[]);
            assert!(reason.contains("%23"), "{reason}");
            assert!(!reason.contains("secret"), "{reason}");
        }
        let config = config_with("postgresql://ann:12%23secret@localhost/db", env(&[])).unwrap();
        assert_eq!(config.get_password(), Some(b"12#secret".as_slice()));
    }

    #[test]
    fn the_last_at_sign_in_the_authority_ends_the_credentials() {
        let url = "postgres://user:secret@example@localhost/db@lab";
        let config = config_with(url, env(&[])).unwrap();
        assert_eq!(config.get_hosts(), &[tcp("localhost")]);
        assert_eq!(config.get_password(), Some(b"secret@example".as_slice()));
        assert_eq!(config.get_dbname(), Some("db@lab"));
    }

    #[test]
    fn an_empty_query_port_leaves_the_host_or_environment_port_in_effect() {
        let settings = env(&[PGHOST, ("PGPORT", "5499")]);
        for (url, host, port) in [
            ("postgresql:///db?port=", unix("/run/lcb"), 5499),
            ("postgresql://localhost/db?port=", tcp("localhost"), 5499),
            (
                "postgresql://localhost:5501/db?port=",
                tcp("localhost"),
                5501,
            ),
            (
                "postgresql:///db?host=/run/other&%70ort=&application_name=probe",
                unix("/run/other"),
                5499,
            ),
        ] {
            assert_eq!(dialed(url, &settings), [(host, port)], "{url}");
        }
        let reason = refused("postgresql:///db?port=", &[PGHOST, ("PGPORT", "bad")]);
        assert!(reason.contains("PGPORT"), "{reason}");
    }

    #[test]
    fn an_at_sign_after_the_host_is_part_of_the_database_or_setting() {
        let settings = env(&[PGHOST, ("PGPORT", "5499")]);
        for user in ["", "probe@"] {
            let url = format!("postgresql://{user}localhost/db@lab?application_name=local@tool");
            assert_eq!(dialed(&url, &settings), [(tcp("localhost"), 5499)]);
            let config = config_with(&url, &settings).unwrap();
            assert_eq!(config.get_dbname(), Some("db@lab"));
            assert_eq!(config.get_application_name(), Some("local@tool"));
        }
    }

    #[test]
    fn dials_pgport_when_the_url_names_no_port() {
        let env = env(&[PGHOST, ("PGPORT", "5499")]);
        for (url, want) in [
            ("postgresql:///db", vec![(unix("/run/lcb"), 5499)]),
            ("postgresql://localhost:/db", vec![(tcp("localhost"), 5499)]),
            (
                "postgresql:///db?host=/run/other",
                vec![(unix("/run/other"), 5499)],
            ),
            (
                "postgresql://%2Frun%2Fother/db",
                vec![(unix("/run/other"), 5499)],
            ),
            (
                "postgres://user:secret@localhost/db",
                vec![(tcp("localhost"), 5499)],
            ),
            (
                "postgresql://a,[::1]/db",
                vec![(tcp("a"), 5499), (tcp("::1"), 5499)],
            ),
            (
                "postgresql://a:5432,[::1],c:5501/db",
                vec![(tcp("a"), 5432), (tcp("::1"), 5499), (tcp("c"), 5501)],
            ),
            (
                "host=/run/other dbname=db",
                vec![(unix("/run/other"), 5499)],
            ),
        ] {
            assert_eq!(dialed(url, &env), want, "{url}");
        }
    }

    #[test]
    fn dials_the_port_the_url_names_over_pgport() {
        for pgport in ["5499", "notaport"] {
            let vars = [PGHOST, ("PGPORT", pgport)];
            let env = env(&vars);
            for (url, want) in [
                ("postgresql:///db?port=5501", vec![(unix("/run/lcb"), 5501)]),
                (
                    "postgresql://localhost:5501/db",
                    vec![(tcp("localhost"), 5501)],
                ),
                (
                    "postgresql://localhost:5432/db",
                    vec![(tcp("localhost"), 5432)],
                ),
                (
                    "postgresql://%2Frun%2Fother:5501/db",
                    vec![(unix("/run/other"), 5501)],
                ),
                ("postgresql://[::1]:5501/db", vec![(tcp("::1"), 5501)]),
                (
                    "host=/run/other port=5501 dbname=db",
                    vec![(unix("/run/other"), 5501)],
                ),
            ] {
                assert_eq!(dialed(url, &env), want, "{url} with PGPORT={pgport}");
            }
        }
    }

    #[test]
    fn query_port_takes_precedence_over_host_ports_and_pgport() {
        let settings = env(&[("PGPORT", "invalid")]);
        for (url, host) in [
            ("postgresql://localhost/db?port=5501", tcp("localhost")),
            ("postgresql://localhost:5432/db?port=5501", tcp("localhost")),
            (
                "postgresql://%2Frun%2Fother/db?port=5501",
                unix("/run/other"),
            ),
            ("postgresql://[::1]/db?%70ort=5501", tcp("::1")),
        ] {
            assert_eq!(dialed(url, &settings), [(host, 5501)], "{url}");
        }
        let config = config_with(
            "postgres://user:secret@localhost/db?port=5501&application_name=pr%6Fbe",
            settings,
        )
        .unwrap();
        assert_eq!(config.get_dbname(), Some("db"));
        assert_eq!(config.get_user(), Some("user"));
        assert_eq!(config.get_password(), Some(b"secret".as_slice()));
        assert_eq!(config.get_application_name(), Some("probe"));
    }

    #[test]
    fn dials_5432_without_pgport() {
        for vars in [&[PGHOST][..], &[PGHOST, ("PGPORT", "")]] {
            assert_eq!(
                dialed("postgresql:///db", env(vars)),
                [(unix("/run/lcb"), 5432)]
            );
        }
    }

    #[test]
    fn refuses_a_malformed_pgport_without_repeating_it() {
        for pgport in ["notaport", "0", "65536", "5432,5433", " 5432"] {
            let message = refused("postgresql:///db", &[PGHOST, ("PGPORT", pgport)]);
            assert!(message.contains("PGPORT"), "{message}");
            assert!(!message.contains(pgport.trim()), "{message}");
        }
        let not_unicode = |name: &str| match name {
            "PGHOST" => Ok("/run/lcb".to_owned()),
            "PGPORT" => Err(VarError::NotUnicode(OsString::from_vec(vec![0xff]))),
            _ => Err(VarError::NotPresent),
        };
        assert!(config_with("postgresql:///db", not_unicode).is_err());
    }

    #[test]
    fn reads_socket_and_tcp_urls() {
        let config = |url| config_with(url, env(&[]));
        let socket = config("postgresql:///lcb_rust_dev?host=/var/run/postgresql").unwrap();
        assert_eq!(socket.get_dbname(), Some("lcb_rust_dev"));
        assert_eq!(socket.get_hosts().len(), 1);
        let tcp = config("postgres://user:secret@db.example:5433/cards").unwrap();
        assert_eq!(tcp.get_user(), Some("user"));
        assert_eq!(tcp.get_ports(), [5433]);
        assert_eq!(tcp.get_dbname(), Some("cards"));
    }

    #[test]
    fn reads_prices_as_cents() {
        assert_eq!(cents("12.34").unwrap(), 1234);
        assert_eq!(cents("12.5").unwrap(), 1250);
        assert_eq!(cents("7").unwrap(), 700);
        assert_eq!(cents("99999999.99").unwrap(), 9_999_999_999);
        assert!(cents("1.234").is_err());
        assert!(cents("NaN").is_err());
        assert!(cents("-1.00").is_err());
    }

    #[test]
    fn reads_numbers_as_javascript_does() {
        assert_eq!(number(Some("1.5")).unwrap(), 1.5);
        assert!(number(Some("NaN")).unwrap().is_nan());
        assert!(number(None).unwrap().is_nan());
        assert_eq!(number(Some("Infinity")).unwrap(), f64::INFINITY);
        assert_eq!(number(Some("-Infinity")).unwrap(), f64::NEG_INFINITY);
    }

    #[test]
    fn prints_uuids_as_postgres_does() {
        let id = Uuid([
            0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0, 1, 2, 3, 4, 5, 6, 7,
        ]);
        assert_eq!(id.to_string(), "12345678-9abc-def0-0001-020304050607");
    }
}
