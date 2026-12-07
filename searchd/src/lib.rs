//! Local Cardboard's search snapshot (decision 159): the `LCBNAT02` file format, the
//! builder that streams it out of Postgres, the stock updater that rewrites only its
//! shop and stock tail, and the daemon that answers searches and suggestions from it.

pub mod builder;
pub mod check;
pub mod ci_find;
pub mod db;
pub mod format;
pub mod geo;
pub mod intern;
pub mod json_out;
pub mod layout;
pub mod loaded;
pub mod plan;
pub mod protocol;
pub mod query;
pub mod regex_engine;
pub mod serve;
pub mod stock;
pub mod stock_update;
pub mod suggest;
pub mod trigram;

use std::fmt;

/// Every failure the commands report: a message for the operator, nothing to match on.
#[derive(Debug)]
pub struct Error(pub String);

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error(error.to_string())
    }
}

impl From<postgres::Error> for Error {
    fn from(error: postgres::Error) -> Self {
        Error(format!("postgres: {error}"))
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Error(format!("json: {error}"))
    }
}

/// Fails with a message built like `format!`.
#[macro_export]
macro_rules! bail {
    ($($arg:tt)*) => {
        return Err($crate::Error(format!($($arg)*)))
    };
}
