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
pub mod postings;
pub mod protocol;
pub mod query;
pub mod regex_engine;
pub mod serve;
pub mod stock;
pub mod stock_update;
pub mod suggest;
#[cfg(test)]
mod testing;
pub mod trigram;

use std::fmt;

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

#[macro_export]
macro_rules! bail {
    ($($arg:tt)*) => {
        return Err($crate::Error(format!($($arg)*)))
    };
}

#[cfg(test)]
mod against_postgres;

#[cfg(test)]
mod laws;

#[cfg(test)]
mod property_helpers;
