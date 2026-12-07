//! `lcb-search`: builds and updates the search snapshot (decision 159).

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use lcb_search::format::Snapshot;
use lcb_search::{builder, check, stock_update};
use serde_json::json;

#[derive(Parser)]
#[command(
    name = "lcb-search",
    version,
    about = "Local Cardboard's search snapshot"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Build a snapshot from Postgres and put it in place atomically.
    Build {
        /// Postgres URL: postgresql:///db (Unix socket, PGHOST or /var/run/postgresql),
        /// postgresql:///db?host=/dir, or postgres://user:pass@host:5432/db.
        #[arg(long, env = "DATABASE_URL")]
        db: String,
        /// The plan `npm run searchd:closed-sql` prints, or - to read it from stdin.
        #[arg(long = "closed-sql")]
        closed_sql: PathBuf,
        #[arg(long)]
        out: PathBuf,
        /// Connections reading at once, all at one exported snapshot; 1 reads everything
        /// in the one transaction.
        #[arg(long, default_value_t = 4)]
        jobs: usize,
        /// Closed terms evaluated in one pass over the printings.
        #[arg(long, default_value_t = 24)]
        batch: usize,
    },
    /// Rewrite a snapshot's shops and stock from Postgres, keeping its card part.
    UpdateStock {
        #[arg(long, env = "DATABASE_URL")]
        db: String,
        #[arg(long)]
        snapshot: PathBuf,
        /// The daemon's socket, to tell it to map the new snapshot.
        #[arg(long)]
        socket: Option<PathBuf>,
    },
    /// Check a snapshot's checksums and tables, and print its counts.
    Check {
        #[arg(long)]
        snapshot: PathBuf,
    },
}

fn run(cli: Cli) -> lcb_search::Result<serde_json::Value> {
    Ok(match cli.command {
        Command::Build {
            db,
            closed_sql,
            out,
            jobs,
            batch,
        } => {
            let report = builder::build(&builder::Options {
                db,
                plan: closed_sql,
                out: out.clone(),
                jobs,
                batch,
            })?;
            json!({
                "out": out,
                "bytes": report.bytes,
                "generation": report.generation,
                "counts": report.counts,
                "phasesSeconds": report.phases.iter().map(|(k, v)| (k.to_string(), json!((v * 1000.0).round() / 1000.0))).collect::<serde_json::Map<_, _>>(),
            })
        }
        Command::UpdateStock {
            db,
            snapshot,
            socket,
        } => {
            let report = stock_update::update(&db, &snapshot, socket.as_deref())?;
            serde_json::to_value(report)?
        }
        Command::Check { snapshot } => {
            let opened = Snapshot::open(&snapshot)?;
            check::check(&opened)?;
            json!({
                "snapshot": snapshot,
                "bytes": opened.len(),
                "generation": opened.directory().generation,
                "cardEnd": opened.directory().card_end,
                "sections": opened.directory().sections.len(),
                "counts": opened.directory().counts,
            })
        }
    })
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(report) => {
            println!("{report}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("lcb-search: {error}");
            ExitCode::FAILURE
        }
    }
}
