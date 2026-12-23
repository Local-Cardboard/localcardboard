use std::env::VarError;
use std::error::Error as StdError;

use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, percent_encode};
use postgres::config::Host;
use postgres::types::{FromSql, Type};
use postgres::{Client, Config, IsolationLevel, NoTls, Row, Transaction};

use crate::{Error, Result, bail};

const DEFAULT_SOCKET_DIR: &str = "/var/run/postgresql";

pub fn config(url: &str) -> Result<Config> {
    config_with(url, |name| std::env::var(name))
}

fn config_with(
    url: &str,
    env: impl Fn(&str) -> std::result::Result<String, VarError>,
) -> Result<Config> {
    let url_body = url
        .strip_prefix("postgres://")
        .or_else(|| url.strip_prefix("postgresql://"));
    let default_port = || pgport(env("PGPORT"));
    let mut config = match url_body {
        Some(body) => url_config(body, default_port)?,
        None => parse(url)?,
    };
    if config.get_ports().is_empty() {
        config.port(default_port()?);
    }
    if config.get_hosts().is_empty() {
        let host = env("PGHOST").unwrap_or_else(|_| DEFAULT_SOCKET_DIR.to_owned());
        config.host(&host);
    }
    Ok(config)
}

fn parse(url: &str) -> Result<Config> {
    url.parse().map_err(|e| Error(format!("database URL: {e}")))
}

// The driver adds 5432 for every portless host, then appends the query ports. Parse
// the query without those hosts so its port can override them as it does on the site.
fn url_config(body: &str, default_port: impl Fn() -> Result<u16>) -> Result<Config> {
    let (authority, tail) = body.split_at(body.find(['/', '?']).unwrap_or(body.len()));
    let (credentials, hosts) = match authority.rsplit_once('@') {
        Some((user, hosts)) => (format!("{}@", user.replace('@', "%40")), hosts),
        None => (String::new(), authority),
    };
    let tail = tail.replace('@', "%40");
    let (path, query) = tail.split_once('?').unwrap_or((&tail, ""));
    let mut host = None;
    let mut port = None;
    let mut rest = Vec::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        match percent_decode_str(key).decode_utf8_lossy().as_ref() {
            "host" => host = (!value.is_empty()).then_some(value),
            "port" => port = (!value.is_empty()).then_some(pair),
            "hostaddr" => bail!(
                "hostaddr can send a snapshot to a different server from the site. Use host instead"
            ),
            _ => rest.push(pair),
        }
    }
    let query_hosts = host.map(host_authority);
    let hosts = query_hosts.as_deref().unwrap_or(hosts);
    let parsed = parse(&format!("postgresql://{hosts}"))?;
    let socket_port = matches!(parsed.get_hosts().first(), Some(Host::Unix(_)))
        && hosts.split(',').next().is_some_and(names_port);
    if !socket_port {
        rest.extend(port);
    }
    let query = rest.join("&");
    let mut options = parse(&format!("postgresql://{credentials}{path}?{query}"))?;
    if !hosts.is_empty() {
        add_hosts(&mut options, &parsed, hosts, default_port)?;
    }
    Ok(options)
}

fn host_authority(host: &str) -> String {
    const RESERVED: &AsciiSet = &CONTROLS.add(b'/').add(b'?').add(b'@').add(b'%');
    let bytes: Vec<_> = percent_decode_str(&host.replace('+', " ")).collect();
    percent_encode(&bytes, RESERVED).to_string()
}

fn add_hosts(
    options: &mut Config,
    parsed: &Config,
    hosts: &str,
    default_port: impl Fn() -> Result<u16>,
) -> Result<()> {
    let query_port = !options.get_ports().is_empty();
    let targets = parsed.get_hosts().iter().zip(parsed.get_ports());
    for ((host, &port), address) in targets.zip(hosts.split(',')) {
        match host {
            Host::Tcp(name) => options.host(name),
            Host::Unix(path) if options.get_hosts().is_empty() => options.host_path(path),
            Host::Unix(_) => continue,
        };
        if !query_port {
            options.port(if names_port(address) {
                port
            } else {
                default_port()?
            });
        }
        if matches!(host, Host::Unix(_)) {
            break;
        }
    }
    Ok(())
}

fn names_port(host: &str) -> bool {
    host.rsplit_once(':')
        .is_some_and(|(_, port)| !port.is_empty() && !port.ends_with(']'))
}

fn pgport(var: std::result::Result<String, VarError>) -> Result<u16> {
    match var {
        Err(VarError::NotPresent) => Ok(5432),
        Ok(port) if port.is_empty() => Ok(5432),
        var => match var.ok().and_then(|port| port.parse().ok()) {
            Some(port) if port != 0 => Ok(port),
            _ => bail!("PGPORT isn't a port number"),
        },
    }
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
    let fraction: i64 = format!("{fraction:0<2}").parse().unwrap_or(0);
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
mod exhaustive;

#[cfg(test)]
mod proofs;

#[cfg(test)]
mod properties;

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    use super::*;

    type Env = std::result::Result<String, VarError>;

    fn env<'a>(vars: &'a [(&str, &str)]) -> impl Fn(&str) -> Env + 'a {
        move |name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
                .ok_or(VarError::NotPresent)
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
            dialed("postgresql://%2Frun%2Fa:5502,b/db?port=5501", &settings),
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
            let url = format!("postgresql://unused:5432/db?host={host}");
            assert_eq!(dialed(&url, &settings), [(want, 5501)], "{url}");
        }
    }

    #[test]
    fn the_site_builds_its_socket_path_from_the_explicit_socket_port() {
        for url in [
            "postgresql://%2Frun%2Fother:5502/db?port=5501",
            "postgresql:///db?host=/run/other:5502&port=5501",
        ] {
            assert_eq!(dialed(url, env(&[])), [(unix("/run/other"), 5502)]);
        }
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
        assert!(config_with("postgresql:///db?port=", env(&[("PGPORT", "bad")])).is_err());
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
                    "host=/run/other port=5501",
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
            let Err(Error(message)) = config_with("postgresql:///db", env(&[("PGPORT", pgport)]))
            else {
                panic!("PGPORT={pgport:?} was accepted");
            };
            assert!(message.contains("PGPORT"), "{message}");
            assert!(!message.contains(pgport.trim()), "{message}");
        }
        let not_unicode = |name: &str| match name {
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
        let defaulted = config("postgresql:///lcb_rust_dev").unwrap();
        assert_eq!(defaulted.get_hosts(), [unix(DEFAULT_SOCKET_DIR)]);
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
