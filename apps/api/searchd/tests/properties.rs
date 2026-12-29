//! Whatever lcb-search says on its way to help or a refusal, it never shows DATABASE_URL,
//! which can hold a password (#993).

use std::process::{Command, Output};

use proptest::prelude::*;
use proptest::test_runner::Config;

/// Every command, alone and with each way to get its help or a usage error from it.
fn command_lines() -> Vec<Vec<&'static str>> {
    let mut lines = vec![vec!["--version"], vec!["help"], vec!["help", "nope"]];
    for command in ["build", "update-stock", "check", "serve"] {
        lines.push(vec!["help", command]);
    }
    for command in [
        &[][..],
        &["build"],
        &["update-stock"],
        &["check"],
        &["serve"],
        &["nope"],
    ] {
        for rest in [
            &[][..],
            &["-h"],
            &["--help"],
            &["--nope"],
            &["--db"],
            &["--jobs", "x"],
            &["--threads", "x"],
        ] {
            lines.push([command, rest].concat());
        }
    }
    // These have all they need, and fail on a file that isn't there before they connect.
    let missing = "/nonexistent/lcb-search";
    lines.push(vec!["build", "--closed-sql", missing, "--out", missing]);
    lines.push(vec!["update-stock", "--snapshot", missing]);
    lines
}

fn run(line: &[&str], database: &str) -> Output {
    Command::new(env!("CARGO_BIN_EXE_lcb-search"))
        .args(line)
        .env("DATABASE_URL", database)
        .output()
        .unwrap()
}

proptest! {
    #![proptest_config(Config { cases: 4, failure_persistence: None, ..Config::default() })]

    #[test]
    fn help_and_refusals_never_show_any_part_of_the_database_setting(
        parts in proptest::array::uniform4("[a-z0-9]{12}"),
    ) {
        let [user, password, host, name] = &parts;
        let database = format!("postgresql://{user}:{password}@{host}.invalid/{name}");
        for line in command_lines() {
            let result = run(&line, &database);
            let said = [result.stdout, result.stderr].map(|out| String::from_utf8(out).unwrap());
            let said = said.concat();
            prop_assert!(!said.is_empty(), "{:?} said nothing", line);
            for part in &parts {
                prop_assert!(!said.contains(part), "{:?} said {}", line, said);
            }
            if matches!(line[..], ["build" | "update-stock", "-h" | "--help"]) {
                prop_assert!(result.status.success(), "{:?} failed", line);
                let names = said.contains("--db") && said.contains("DATABASE_URL");
                prop_assert!(names, "{:?} said {}", line, said);
            }
        }
    }
}
