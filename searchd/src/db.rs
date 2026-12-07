//! Postgres access: connection URLs, read-only snapshot transactions, and cursors that
//! keep only one batch of rows in memory.

use std::error::Error as StdError;

use postgres::types::{FromSql, Type};
use postgres::{Client, Config, IsolationLevel, NoTls, Row, Transaction};

use crate::{Error, Result, bail};

/// The default Unix socket directory when a URL names no host and PGHOST is unset.
const DEFAULT_SOCKET_DIR: &str = "/var/run/postgresql";

/// Reads a `postgres://` or `postgresql://` URL or a `key=value` string. With no host, it
/// connects through the socket directory in PGHOST, else /var/run/postgresql, so
/// `postgresql:///db` works as it does in psql. TLS isn't spoken: the database is local.
pub fn config(url: &str) -> Result<Config> {
    let mut config: Config = url
        .parse()
        .map_err(|e| Error(format!("database URL: {e}")))?;
    if config.get_hosts().is_empty() {
        let host = std::env::var("PGHOST").unwrap_or_else(|_| DEFAULT_SOCKET_DIR.to_owned());
        config.host(&host);
    }
    Ok(config)
}

pub fn connect(url: &str) -> Result<Client> {
    let mut config = config(url)?;
    config.application_name("lcb-search");
    Ok(config.connect(NoTls)?)
}

/// A REPEATABLE READ, READ ONLY transaction: every query sees one moment of the database.
pub fn read_only(client: &mut Client) -> Result<Transaction<'_>> {
    Ok(client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()?)
}

/// Makes the transaction see the moment another one exported with pg_export_snapshot(),
/// so readers on several connections read one consistent database.
pub fn share_snapshot(transaction: &mut Transaction<'_>, id: &str) -> Result<()> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        bail!("{id:?} isn't a snapshot id");
    }
    transaction.batch_execute(&format!("SET TRANSACTION SNAPSHOT '{id}'"))?;
    Ok(())
}

/// Runs `sql` through a cursor, `batch` rows at a time, calling `each` on every row.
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

/// The place of each named column in a query's rows, found once rather than a row at a time.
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

/// Reads a column, naming it in the error.
pub fn get<'a, T: FromSql<'a>>(row: &'a Row, at: usize) -> Result<T> {
    row.try_get(at)
        .map_err(|e| Error(format!("column {}: {e}", row.columns()[at].name())))
}

/// A UUID as its 16 bytes, in the order Postgres sorts it.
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

/// Cents from a numeric's text ("12.5", "3.40", "7"); more than two decimals is an error.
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

/// A number from a numeric's text, NaN for null, as JavaScript's Number() reads it.
pub fn number(text: Option<&str>) -> Result<f64> {
    match text {
        None => Ok(f64::NAN),
        Some(text) => text
            .parse()
            .map_err(|_| Error(format!("{text:?} isn't a number"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_socket_and_tcp_urls() {
        let socket = config("postgresql:///lcb_rust_dev?host=/var/run/postgresql").unwrap();
        assert_eq!(socket.get_dbname(), Some("lcb_rust_dev"));
        assert_eq!(socket.get_hosts().len(), 1);
        let defaulted = config("postgresql:///lcb_rust_dev").unwrap();
        assert_eq!(defaulted.get_hosts().len(), 1);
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
