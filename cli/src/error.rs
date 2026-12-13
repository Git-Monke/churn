//! Errors that tell the caller — usually an agent — exactly what to do next.
//!
//! Every failure maps to a stable exit code and a machine-readable `code`, and
//! most carry a `next` command. With `--json` the error is printed to stdout as
//! `{"ok":false,"code":...,"message":...,"next":...}` so an agent never has to
//! scrape stderr.

use serde_json::{Value, json};

/// Exit codes. Kept stable: agents branch on them.
pub mod exit {
    /// The server refused the request (validation, quota, conflict, not found).
    pub const FAILED: i32 = 1;
    /// The command line was wrong, or a destructive command lacked `--yes`.
    pub const USAGE: i32 = 2;
    /// No server is configured yet.
    pub const NO_SERVER: i32 = 3;
    /// The server could not be reached, or did not answer like churn.
    pub const UNREACHABLE: i32 = 4;
    /// Not signed in, or the session expired.
    pub const LOGGED_OUT: i32 = 5;
    /// Signed in, but this needs an administrator.
    pub const FORBIDDEN: i32 = 6;
    /// Too many sign-in attempts.
    pub const RATE_LIMITED: i32 = 7;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliError {
    pub exit: i32,
    /// Stable machine-readable reason (`logged_out`, `no_server`, or the server's own code).
    pub code: String,
    pub message: String,
    /// The command to run next, when there is an obvious one.
    pub next: Option<String>,
}

impl CliError {
    pub fn new(exit: i32, code: &str, message: impl Into<String>) -> Self {
        Self {
            exit,
            code: code.to_string(),
            message: message.into(),
            next: None,
        }
    }

    pub fn next(mut self, command: impl Into<String>) -> Self {
        self.next = Some(command.into());
        self
    }

    pub fn usage(message: impl Into<String>) -> Self {
        Self::new(exit::USAGE, "usage", message)
    }

    pub fn failed(code: &str, message: impl Into<String>) -> Self {
        Self::new(exit::FAILED, code, message)
    }

    pub fn no_server() -> Self {
        Self::new(
            exit::NO_SERVER,
            "no_server",
            "No churn server is configured.",
        )
        .next("churn-cli set-server <url>")
    }

    pub fn unreachable(base: &str, detail: impl std::fmt::Display) -> Self {
        Self::new(
            exit::UNREACHABLE,
            "unreachable",
            format!("Could not reach the churn server at {base}: {detail}"),
        )
        .next("churn-cli set-server <url>")
    }

    /// No session stored at all.
    pub fn logged_out(username: Option<&str>) -> Self {
        Self::new(exit::LOGGED_OUT, "logged_out", "You are logged out.")
            .next(login_command(username))
    }

    /// The server answered, but rejected the stored session.
    pub fn session_expired(username: Option<&str>) -> Self {
        Self::new(
            exit::LOGGED_OUT,
            "session_expired",
            "The server responded, but you are logged out (the session expired).",
        )
        .next(login_command(username))
    }

    /// Text for a human reading stderr.
    pub fn human(&self) -> String {
        match &self.next {
            Some(next) => format!("{} Run: {next}", self.message),
            None => self.message.clone(),
        }
    }

    pub fn to_json(&self) -> Value {
        let mut value = json!({
            "ok": false,
            "code": self.code,
            "exit": self.exit,
            "message": self.message,
        });
        if let Some(next) = &self.next {
            value["next"] = json!(next);
        }
        value
    }
}

fn login_command(username: Option<&str>) -> String {
    match username {
        Some(user) => format!("churn-cli login {user} --password-stdin"),
        None => "churn-cli login <username> --password-stdin".to_string(),
    }
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.human())
    }
}

impl std::error::Error for CliError {}
