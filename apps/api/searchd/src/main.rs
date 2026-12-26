use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use clap::{Parser, Subcommand};
use lcb_search::format::Snapshot;
use lcb_search::{builder, check, protocol, serve, stock_update};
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
        /// Postgres URL, read as the site reads it: postgres://user:pass@host:5432/db, or
        /// postgresql://user@/db?host=/dir for a Unix socket. It must name the database. PGHOST,
        /// PGPORT and PGPASSWORD fill in what it leaves out. Leave the user out only for your
        /// own account.
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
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
        /// The daemon's socket, to tell it to map the new snapshot.
        #[arg(long)]
        socket: Option<PathBuf>,
    },
    /// Rewrite a snapshot's shops and stock from Postgres, keeping its card part.
    UpdateStock {
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        db: String,
        #[arg(long)]
        snapshot: PathBuf,
        /// The daemon's socket, to tell it to map the new snapshot.
        #[arg(long)]
        socket: Option<PathBuf>,
        /// The stock plan `stockPlan()` in closed-sql.ts makes, or - to read it from stdin.
        /// Without it, the queries the snapshot was built with.
        #[arg(long = "stock-sql")]
        stock_sql: Option<PathBuf>,
    },
    /// Check a snapshot's checksums and tables, and print its counts.
    Check {
        #[arg(long)]
        snapshot: PathBuf,
        /// Verify only the 64 KB directory header and section bounds, skipping full-file
        /// checksums and table checks.
        #[arg(long = "header-only")]
        header_only: bool,
    },
    /// Answer searches and suggestions from a snapshot over a Unix socket, until asked
    /// to stop.
    Serve {
        #[arg(long)]
        snapshot: PathBuf,
        /// A socket path (made with mode 0600), or @name for a Linux abstract socket.
        #[arg(long)]
        socket: String,
        /// Workers running searches at once, as many again for those with a pattern and as many
        /// for other long ones; by default the cores, at most 8.
        #[arg(long)]
        threads: Option<usize>,
        /// Requests waiting for each kind of worker before more are answered "busy".
        #[arg(long = "max-queue", default_value_t = 256)]
        max_queue: usize,
        /// Stop after this many seconds with no connection; 0 never stops.
        #[arg(long = "idle-exit", default_value_t = 0)]
        idle_exit: u64,
        /// Serve every user who can reach the socket, not only this one. Only this one may
        /// still reload or stop the daemon.
        #[arg(long = "allow-any-user")]
        allow_any_user: bool,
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
            socket,
        } => {
            let report = builder::build(&builder::Options {
                db,
                plan: closed_sql,
                out: out.clone(),
                jobs,
                batch,
            })?;
            let reloaded = match socket {
                Some(socket) => Some(
                    std::fs::canonicalize(&out)
                        .map_err(lcb_search::Error::from)
                        .and_then(|path| protocol::reload(&socket, &path))
                        .map_err(|e| {
                            lcb_search::Error(format!(
                                "built generation {}, but {e}",
                                report.generation
                            ))
                        })?,
                ),
                None => None,
            };
            json!({
                "out": out,
                "bytes": report.bytes,
                "generation": report.generation,
                "counts": report.counts,
                "phasesSeconds": report.phases.iter().map(|(k, v)| (k.to_string(), json!((v * 1000.0).round() / 1000.0))).collect::<serde_json::Map<_, _>>(),
                "reloaded": reloaded,
            })
        }
        Command::UpdateStock {
            db,
            snapshot,
            socket,
            stock_sql,
        } => {
            let report =
                stock_update::update(&db, &snapshot, socket.as_deref(), stock_sql.as_deref())?;
            serde_json::to_value(report)?
        }
        Command::Serve {
            snapshot,
            socket,
            threads,
            max_queue,
            idle_exit,
            allow_any_user,
        } => serve::serve(serve::Options {
            snapshot,
            socket,
            threads: threads.unwrap_or_else(serve::default_threads),
            max_queue,
            idle_exit: Duration::from_secs(idle_exit),
            owner: None,
            allow_any_user,
        })?,
        Command::Check {
            snapshot,
            header_only,
        } => {
            if header_only {
                let file = std::fs::File::open(&snapshot)
                    .map_err(|e| lcb_search::Error(format!("{}: {e}", snapshot.display())))?;
                let bytes = file.metadata()?.len();
                let directory = lcb_search::format::read_directory(&file)?;
                lcb_search::format::check_section_bounds(&directory, bytes)?;
                json!({
                    "snapshot": snapshot,
                    "bytes": bytes,
                    "generation": directory.generation,
                    "cardEnd": directory.card_end,
                    "sections": directory.sections.len(),
                    "counts": directory.counts,
                })
            } else {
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
