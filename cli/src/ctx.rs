//! Per-invocation state: the loaded config, output mode, and API calls that
//! turn every failure into an actionable [`CliError`].

use std::path::PathBuf;

use serde_json::Value;

use crate::client::{Client, Failure, Method, Reply};
use crate::config::{self, Config};
use crate::error::{CliError, exit};

pub struct Ctx {
    pub config: Config,
    pub config_path: PathBuf,
    pub json: bool,
    /// `--server` / `CHURN_SERVER`: used for this call only, never saved.
    pub server_override: Option<String>,
}

impl Ctx {
    pub fn save(&self) -> Result<(), CliError> {
        config::save(&self.config_path, &self.config)
            .map_err(|message| CliError::failed("config_write_failed", message))
    }

    pub fn server(&self) -> Result<String, CliError> {
        self.server_override
            .clone()
            .or_else(|| self.config.server.clone())
            .ok_or_else(CliError::no_server)
    }

    fn username(&self) -> Option<&str> {
        self.config
            .session
            .as_ref()
            .map(|s| s.name.as_str())
            .or(self.config.username.as_deref())
    }

    /// The session must belong to the server being called; an override
    /// pointing elsewhere is treated as logged out there.
    fn session_cookie(&self) -> Option<String> {
        if let Some(over) = &self.server_override
            && self.config.server.as_deref() != Some(over.as_str())
        {
            return None;
        }
        self.config.session.as_ref().map(|s| s.cookie.clone())
    }

    /// Call an endpoint that needs no session (health, login, sign-in profiles).
    pub fn call_public(
        &mut self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<&Value>,
    ) -> Result<Reply, CliError> {
        let base = self.server()?;
        let client = Client::new(&base, self.session_cookie());
        client
            .send(method, path, query, body)
            .map_err(|failure| self.map_failure(&base, failure, false))
    }

    /// Call an endpoint that needs a signed-in session.
    pub fn call(
        &mut self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<&Value>,
    ) -> Result<Value, CliError> {
        let base = self.server()?;
        let Some(cookie) = self.session_cookie() else {
            return Err(CliError::logged_out(self.username()));
        };
        let client = Client::new(&base, Some(cookie));
        match client.send(method, path, query, body) {
            Ok(reply) => {
                if let (Some(new_cookie), Some(session)) =
                    (reply.session_cookie, self.config.session.as_mut())
                    && session.cookie != new_cookie
                {
                    session.cookie = new_cookie;
                    self.save()?;
                }
                Ok(reply.body)
            }
            Err(failure) => Err(self.map_failure(&base, failure, true)),
        }
    }

    pub fn get(&mut self, path: &str, query: &[(&str, String)]) -> Result<Value, CliError> {
        self.call(Method::Get, path, query, None)
    }

    fn map_failure(&mut self, base: &str, failure: Failure, authed: bool) -> CliError {
        match failure {
            Failure::Transport(detail) => CliError::unreachable(base, detail),
            Failure::NotChurn(detail) => CliError::new(exit::UNREACHABLE, "not_churn", detail)
                .next("churn-cli set-server <url>"),
            Failure::Status {
                status: 401,
                code,
                message,
                ..
            } => {
                // `invalid_credentials` is a wrong password (sign-in, password
                // change), not a dead session.
                if authed && code != "invalid_credentials" {
                    let username = self.username().map(str::to_string);
                    if self.config.session.take().is_some() {
                        // Forget the dead cookie so the next call says
                        // "logged out" without a round trip.
                        let _ = self.save();
                    }
                    CliError::session_expired(username.as_deref())
                } else {
                    // A public call (login) rejecting credentials is not a
                    // "log in again" situation: retrying would loop.
                    CliError::failed(&code, message)
                }
            }
            Failure::Status {
                status: 403,
                code,
                message,
                ..
            } => CliError::new(exit::FORBIDDEN, &code, message),
            Failure::Status {
                status: 429,
                code,
                message,
                retry_after,
            } => {
                let message = match retry_after {
                    Some(seconds) => format!("{message} Retry after {seconds}s."),
                    None => message,
                };
                CliError::new(exit::RATE_LIMITED, &code, message)
            }
            Failure::Status { code, message, .. } => CliError::failed(&code, message),
        }
    }
}
