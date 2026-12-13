//! Thin HTTP layer over the churn dashboard API (`server/openapi.json`).
//!
//! The CLI signs in exactly like the browser does: `POST /api/auth/login` sets
//! the `churn_session` cookie, and every later request sends it back. The CLI
//! never sends `Origin` or `Sec-Fetch-Site`, so the server's cross-origin guard
//! does not apply to it.

use std::time::Duration;

use serde_json::Value;

pub const SESSION_COOKIE: &str = "churn_session";

pub struct Client {
    base: String,
    agent: ureq::Agent,
    cookie: Option<String>,
}

#[derive(Debug)]
pub struct Reply {
    pub body: Value,
    /// A new `churn_session` value, when the server set one.
    pub session_cookie: Option<String>,
}

#[derive(Debug)]
pub enum Failure {
    /// DNS, connection, TLS or timeout.
    Transport(String),
    /// Answered, but not with JSON (wrong URL, a proxy page, another app).
    NotChurn(String),
    Status {
        status: u16,
        code: String,
        message: String,
        retry_after: Option<String>,
    },
}

#[derive(Clone, Copy, Debug)]
pub enum Method {
    Get,
    Post,
    Put,
    Delete,
}

impl Method {
    fn as_str(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Post => "POST",
            Method::Put => "PUT",
            Method::Delete => "DELETE",
        }
    }
}

impl Client {
    pub fn new(base: &str, cookie: Option<String>) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
            .user_agent(concat!("churn-cli/", env!("CARGO_PKG_VERSION")))
            .redirects(0)
            .build();
        Self {
            base: base.trim_end_matches('/').to_string(),
            agent,
            cookie,
        }
    }

    pub fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<&Value>,
    ) -> Result<Reply, Failure> {
        let mut request = self
            .agent
            .request(method.as_str(), &format!("{}{path}", self.base))
            .set("accept", "application/json");
        for (key, value) in query {
            request = request.query(key, value);
        }
        if let Some(cookie) = &self.cookie {
            request = request.set("cookie", &format!("{SESSION_COOKIE}={cookie}"));
        }
        let result = match body {
            Some(body) => request.send_json(body.clone()),
            // Fastify rejects an empty body declared as JSON, so bodiless
            // POSTs send no content type at all.
            None => request.call(),
        };
        match result {
            Ok(response) => {
                let session_cookie = session_cookie(&response);
                let status = response.status();
                let text = response
                    .into_string()
                    .map_err(|e| Failure::Transport(e.to_string()))?;
                let body = if status == 204 || text.trim().is_empty() {
                    Value::Null
                } else {
                    serde_json::from_str(&text).map_err(|_| {
                        Failure::NotChurn(format!(
                            "{path} answered HTTP {status} without JSON; is this a churn dashboard URL?"
                        ))
                    })?
                };
                Ok(Reply {
                    body,
                    session_cookie,
                })
            }
            Err(ureq::Error::Status(status, response)) => {
                let retry_after = response.header("retry-after").map(str::to_string);
                let text = response.into_string().unwrap_or_default();
                let parsed: Option<Value> = serde_json::from_str(&text).ok();
                let error = parsed.as_ref().and_then(|v| v.get("error"));
                let code = error
                    .and_then(|e| e.get("code"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let message = error
                    .and_then(|e| e.get("message"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                match (code, message) {
                    (Some(code), Some(message)) => Err(Failure::Status {
                        status,
                        code,
                        message,
                        retry_after,
                    }),
                    _ if status == 401 || status == 403 || status == 429 => Err(Failure::Status {
                        status,
                        code: format!("http_{status}"),
                        message: format!("HTTP {status}"),
                        retry_after,
                    }),
                    _ => Err(Failure::NotChurn(format!(
                        "{path} answered HTTP {status}; is this a churn dashboard URL?"
                    ))),
                }
            }
            Err(ureq::Error::Transport(transport)) => {
                Err(Failure::Transport(transport.to_string()))
            }
        }
    }
}

fn session_cookie(response: &ureq::Response) -> Option<String> {
    response.all("set-cookie").into_iter().find_map(|header| {
        let pair = header.split(';').next()?.trim();
        let value = pair.strip_prefix(SESSION_COOKIE)?.strip_prefix('=')?;
        Some(value.to_string())
    })
}

/// Percent-encode one path segment.
pub fn seg(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Accept `media.lan:8080`, `http://media.lan:8080/`, or a URL ending in `/api`.
pub fn normalize_server(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("the server URL is empty".into());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let (scheme, rest) = with_scheme.split_once("://").unwrap_or(("http", ""));
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(format!(
            "unsupported scheme {scheme}:// (use http or https)"
        ));
    }
    let mut rest = rest.trim_end_matches('/');
    for suffix in ["/api", "/#"] {
        rest = rest
            .strip_suffix(suffix)
            .unwrap_or(rest)
            .trim_end_matches('/');
    }
    if rest.is_empty() || rest.starts_with('/') {
        return Err(format!("{input} has no host"));
    }
    Ok(format!("{scheme}://{rest}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_urls() {
        assert_eq!(
            normalize_server("media.lan:8080").unwrap(),
            "http://media.lan:8080"
        );
        assert_eq!(
            normalize_server("https://x.ts.net/").unwrap(),
            "https://x.ts.net"
        );
        assert_eq!(normalize_server("http://h:1/api/").unwrap(), "http://h:1");
        assert_eq!(normalize_server("HTTP://h").unwrap(), "http://h");
        assert!(normalize_server("ftp://h").is_err());
        assert!(normalize_server("  ").is_err());
        assert!(normalize_server("http://").is_err());
    }

    #[test]
    fn encodes_path_segments() {
        assert_eq!(seg("abc-123"), "abc-123");
        assert_eq!(seg("a/b c"), "a%2Fb%20c");
    }
}
