use std::process::Command;

#[test]
fn help_names_the_database_setting_without_showing_its_value() {
    for command in ["build", "update-stock"] {
        for flag in ["-h", "--help"] {
            let result = Command::new(env!("CARGO_BIN_EXE_lcb-search"))
                .args([command, flag])
                .env("DATABASE_URL", "postgresql:///private_copy")
                .output()
                .unwrap();
            assert!(result.status.success(), "{command} {flag}");
            let help = String::from_utf8(result.stdout).unwrap();
            assert!(help.contains("--db") && help.contains("DATABASE_URL"));
            assert!(!help.contains("private_copy"), "{command} {flag}");
            assert!(result.stderr.is_empty());
        }
    }
}
