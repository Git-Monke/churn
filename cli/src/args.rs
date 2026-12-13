//! Hand-rolled argument parsing, in the style of the installer's `parse_args`.
//!
//! Positionals before any flag pick the command (`releases movie`); the rest
//! are its arguments. Which flags take a value is global, so the command can be
//! found before its own flag list is checked.

use std::collections::BTreeMap;

use crate::error::CliError;

/// Flags that take a value, as `--flag value` or `--flag=value`.
pub const VALUE_FLAGS: &[&str] = &[
    "--server",
    "--config",
    "--season",
    "--episode",
    "--source",
    "--query",
    "--quality-profile",
    "--root-folder",
    "--timeout",
    "--format",
    "--profile",
    "--new-password",
    "--year",
    "--limit",
    "--quality",
    "--max-size",
    "--min-seeders",
];

/// `--season <n>`: how a flag is written in help and the agent brief.
pub fn display_flag(flag: &str) -> String {
    let hint = match flag {
        "--season" | "--episode" | "--quality-profile" | "--limit" | "--min-seeders" => "<n>",
        "--year" => "<yyyy>",
        "--quality" => "<1080p,720p,...>",
        "--max-size" => "<size>",
        "--timeout" => "<secs>",
        "--source" => "<source>",
        "--query" => "<text>",
        "--root-folder" => "<path>",
        "--format" => "<md|json>",
        "--profile" => "<name>",
        "--new-password" => "<password>",
        "--server" => "<url>",
        "--config" => "<path>",
        _ => return flag.to_string(),
    };
    format!("{flag} {hint}")
}

/// Flags every command accepts.
pub const GLOBAL_FLAGS: &[&str] = &["--json", "--server", "--config", "--help"];

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Parsed {
    pub positionals: Vec<String>,
    pub flags: BTreeMap<String, Option<String>>,
}

pub fn parse(argv: &[String]) -> Result<Parsed, CliError> {
    let mut parsed = Parsed::default();
    let mut iter = argv.iter();
    while let Some(arg) = iter.next() {
        if arg == "--" {
            parsed.positionals.extend(iter.by_ref().cloned());
            break;
        }
        if arg == "-h" {
            parsed.flags.insert("--help".into(), None);
            continue;
        }
        if arg == "-y" {
            parsed.flags.insert("--yes".into(), None);
            continue;
        }
        if let Some(stripped) = arg.strip_prefix("--") {
            let (name, inline) = match stripped.split_once('=') {
                Some((name, value)) => (format!("--{name}"), Some(value.to_string())),
                None => (arg.clone(), None),
            };
            let value = if VALUE_FLAGS.contains(&name.as_str()) {
                match inline {
                    Some(v) => Some(v),
                    None => Some(
                        iter.next()
                            .cloned()
                            .ok_or_else(|| CliError::usage(format!("{name} needs a value")))?,
                    ),
                }
            } else if inline.is_some() {
                return Err(CliError::usage(format!("{name} does not take a value")));
            } else {
                None
            };
            parsed.flags.insert(name, value);
            continue;
        }
        parsed.positionals.push(arg.clone());
    }
    Ok(parsed)
}

/// What a command receives: its own positionals and the flags.
#[derive(Debug, Clone)]
pub struct Args {
    pub positionals: Vec<String>,
    pub flags: BTreeMap<String, Option<String>>,
    /// e.g. `churn-cli releases movie <radarrId>`, for error messages.
    pub usage: String,
}

impl Args {
    pub fn has(&self, flag: &str) -> bool {
        self.flags.contains_key(flag)
    }

    pub fn value(&self, flag: &str) -> Option<&str> {
        self.flags.get(flag).and_then(|v| v.as_deref())
    }

    pub fn usage_error(&self, message: impl std::fmt::Display) -> CliError {
        CliError::usage(format!("{message}\nusage: {}", self.usage))
    }

    pub fn positional(&self, index: usize, name: &str) -> Result<&str, CliError> {
        self.positionals
            .get(index)
            .map(String::as_str)
            .ok_or_else(|| self.usage_error(format!("missing <{name}>")))
    }

    pub fn optional(&self, index: usize) -> Option<&str> {
        self.positionals.get(index).map(String::as_str)
    }

    pub fn max_positionals(&self, max: usize) -> Result<(), CliError> {
        if self.positionals.len() > max {
            return Err(self.usage_error(format!("unexpected argument {}", self.positionals[max])));
        }
        Ok(())
    }

    pub fn int(&self, value: &str, name: &str) -> Result<i64, CliError> {
        value
            .parse::<i64>()
            .ok()
            .filter(|n| *n >= 0)
            .ok_or_else(|| {
                self.usage_error(format!("<{name}> must be a whole number, got {value}"))
            })
    }

    pub fn int_flag(&self, flag: &str) -> Result<Option<i64>, CliError> {
        self.value(flag)
            .map(|v| self.int(v, flag.trim_start_matches("--")))
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn splits_positionals_and_flags() {
        let parsed = parse(&argv(&[
            "releases",
            "show",
            "12",
            "--season",
            "2",
            "--wait",
            "--episode=3",
            "--json",
        ]))
        .unwrap();
        assert_eq!(parsed.positionals, argv(&["releases", "show", "12"]));
        assert_eq!(parsed.flags["--season"].as_deref(), Some("2"));
        assert_eq!(parsed.flags["--episode"].as_deref(), Some("3"));
        assert!(parsed.flags["--wait"].is_none());
        assert!(parsed.flags.contains_key("--json"));
    }

    #[test]
    fn double_dash_ends_flags() {
        let parsed = parse(&argv(&["login", "me", "--", "--weird-password"])).unwrap();
        assert_eq!(
            parsed.positionals,
            argv(&["login", "me", "--weird-password"])
        );
    }

    #[test]
    fn value_flags_need_values() {
        assert!(parse(&argv(&["releases", "--season"])).is_err());
        assert!(parse(&argv(&["library", "--json=yes"])).is_err());
    }
}
