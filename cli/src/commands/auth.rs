//! Server selection and sign-in.

use std::io::{BufRead, IsTerminal};

use serde_json::{Value, json};

use crate::args::Args;
use crate::client::{Client, Failure, Method, normalize_server};
use crate::config::Session;
use crate::ctx::Ctx;
use crate::error::{CliError, exit};
use crate::output::{emit, flag, s, table};

pub fn set_server(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let raw = args.positional(0, "url")?;
    let url = normalize_server(raw).map_err(|e| args.usage_error(e))?;
    let client = Client::new(&url, None);
    match client.send(Method::Get, "/api/health", &[], None) {
        Ok(reply) if s(&reply.body, "status") == "ok" => {}
        Ok(_) => {
            return Err(CliError::new(
                exit::UNREACHABLE,
                "not_churn",
                format!("{url}/api/health did not answer like a churn dashboard"),
            ));
        }
        Err(Failure::Transport(detail)) => return Err(CliError::unreachable(&url, detail)),
        Err(Failure::NotChurn(detail)) => {
            return Err(CliError::new(exit::UNREACHABLE, "not_churn", detail));
        }
        Err(Failure::Status {
            status, message, ..
        }) => {
            return Err(CliError::new(
                exit::UNREACHABLE,
                "not_churn",
                format!("{url}/api/health answered HTTP {status}: {message}"),
            ));
        }
    }
    let changed = ctx.config.server.as_deref() != Some(url.as_str());
    if changed {
        // A session belongs to one server.
        ctx.config.session = None;
    }
    ctx.config.server = Some(url.clone());
    ctx.save()?;
    let logged_in = ctx.config.session.is_some();
    emit(
        ctx,
        &json!({ "ok": true, "server": url, "loggedIn": logged_in }),
        |_| {
            if logged_in {
                format!("Server set to {url}.")
            } else {
                format!("Server set to {url}. Next: churn-cli login <username>")
            }
        },
    );
    Ok(())
}

pub fn server(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let url = ctx.server()?;
    let value = json!({
        "server": url,
        "loggedIn": ctx.config.session.is_some(),
        "user": ctx.config.session.as_ref().map(|s| s.name.clone()),
        "config": ctx.config_path.display().to_string(),
    });
    emit(ctx, &value, |_| url.clone());
    Ok(())
}

pub fn login(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    ctx.server()?;
    if let Some(profile) = args.value("--profile") {
        args.max_positionals(1)?;
        let profile = profile.to_string();
        let password = read_secret(args, args.optional(0), "Password or PIN")?;
        return profile_login(ctx, args, &profile, &password);
    }
    args.max_positionals(2)?;
    let username = args.positional(0, "username")?.to_string();
    let password = read_secret(args, args.optional(1), "Password")?;
    let body = json!({ "username": username, "password": password });
    let reply = ctx.call_public(Method::Post, "/api/auth/login", &[], Some(&body))?;
    finish_login(ctx, &username, reply.body, reply.session_cookie)
}

fn profile_login(ctx: &mut Ctx, args: &Args, wanted: &str, password: &str) -> Result<(), CliError> {
    let profiles = ctx
        .call_public(Method::Get, "/api/auth/profiles", &[], None)?
        .body;
    let list = profiles.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let profile = list
        .iter()
        .find(|p| s(p, "id") == wanted)
        .or_else(|| {
            list.iter()
                .find(|p| s(p, "name").eq_ignore_ascii_case(wanted))
        })
        .ok_or_else(|| {
            CliError::failed(
                "profile_not_found",
                format!("No sign-in profile named {wanted}."),
            )
            .next("churn-cli profiles")
        })?;
    let name = s(profile, "name").to_string();
    let mut body = json!({ "profileId": s(profile, "id"), "password": password });
    if let Some(new_password) = args.value("--new-password") {
        body["newPassword"] = json!(new_password);
    }
    let reply = ctx.call_public(Method::Post, "/api/auth/profile-login", &[], Some(&body))?;
    if flag(&reply.body, "passwordSetupRequired") {
        return Err(CliError::failed(
            "password_setup_required",
            format!(
                "{name} still signs in with a PIN and must choose a password (at least 12 \
                 characters with upper and lower case, a number and a symbol)."
            ),
        )
        .next(format!(
            "churn-cli login --profile {name} <pin> --new-password <new-password>"
        )));
    }
    finish_login(ctx, &name, reply.body, reply.session_cookie)
}

fn finish_login(
    ctx: &mut Ctx,
    username: &str,
    body: Value,
    cookie: Option<String>,
) -> Result<(), CliError> {
    let cookie = cookie.ok_or_else(|| {
        CliError::failed(
            "no_session_cookie",
            "The server accepted the sign-in but did not set a session cookie.",
        )
    })?;
    let user = body.get("user").cloned().unwrap_or(Value::Null);
    let session = Session {
        cookie,
        user_id: s(&user, "id").to_string(),
        name: s(&user, "name").to_string(),
        is_admin: flag(&user, "isAdmin"),
        kind: s(&body, "kind").to_string(),
        profile_id: body
            .get("profileId")
            .and_then(Value::as_str)
            .map(str::to_string),
    };
    let name = if session.name.is_empty() {
        username.to_string()
    } else {
        session.name.clone()
    };
    ctx.config.username = Some(username.to_string());
    ctx.config.session = Some(session);
    ctx.save()?;
    let server = ctx.server()?;
    emit(ctx, &body, |body| {
        let role = if flag(&user, "isAdmin") {
            " (admin)"
        } else {
            ""
        };
        format!(
            "Logged in to {server} as {name}{role}. The session stays valid while it is used \
             and expires after a period of inactivity (currently {}).",
            s(body, "expiresAt")
        )
    });
    Ok(())
}

pub fn logout(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    if ctx.config.session.is_some() {
        // Best effort: a session that already expired is logged out anyway.
        let _ = ctx.call(Method::Post, "/api/auth/logout", &[], None);
        ctx.config.session = None;
        ctx.save()?;
    }
    emit(ctx, &json!({ "ok": true, "loggedIn": false }), |_| {
        "Logged out.".into()
    });
    Ok(())
}

pub fn whoami(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/auth/session", &[])?;
    if !flag(&body, "authenticated") {
        let username = ctx.config.session.take().map(|s| s.name);
        ctx.save()?;
        return Err(CliError::session_expired(
            username.as_deref().or(ctx.config.username.as_deref()),
        ));
    }
    let server = ctx.server()?;
    emit(ctx, &body, |body| {
        let user = body.get("user").cloned().unwrap_or(Value::Null);
        format!(
            "{} on {server}{}\nsession expires {} if unused",
            s(&user, "name"),
            if flag(&user, "isAdmin") {
                " (admin)"
            } else {
                ""
            },
            s(body, "expiresAt"),
        )
    });
    Ok(())
}

pub fn profiles(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx
        .call_public(Method::Get, "/api/auth/profiles", &[], None)?
        .body;
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = body
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|p| {
                vec![
                    s(p, "name").to_string(),
                    s(p, "id").to_string(),
                    if flag(p, "passwordSet") {
                        "password"
                    } else {
                        "PIN"
                    }
                    .to_string(),
                ]
            })
            .collect();
        if rows.is_empty() {
            "No sign-in profiles. Log in with a Jellyfin username instead.".into()
        } else {
            table(&["NAME", "ID", "SIGNS IN WITH"], &rows)
        }
    });
    Ok(())
}

pub fn set_password(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(2)?;
    let current = read_secret(args, args.optional(0), "Current password")?;
    let new_password = match args.optional(1) {
        Some(p) => p.to_string(),
        None => prompt_hidden("New password")?,
    };
    let body = json!({ "currentPassword": current, "newPassword": new_password });
    let result = ctx.call(Method::Post, "/api/auth/profile-password", &[], Some(&body))?;
    emit(ctx, &result, |_| "Password changed.".into());
    Ok(())
}

/// Password from the argument, `--password-stdin`, `$CHURN_PASSWORD`, or a
/// hidden prompt — in that order.
fn read_secret(args: &Args, given: Option<&str>, label: &str) -> Result<String, CliError> {
    if let Some(value) = given {
        return Ok(value.to_string());
    }
    if args.has("--password-stdin") {
        let mut line = String::new();
        std::io::stdin()
            .lock()
            .read_line(&mut line)
            .map_err(|e| CliError::usage(format!("cannot read the password from stdin: {e}")))?;
        let line = line.trim_end_matches(['\n', '\r']).to_string();
        if line.is_empty() {
            return Err(CliError::usage("--password-stdin read an empty password"));
        }
        return Ok(line);
    }
    if let Some(value) = std::env::var("CHURN_PASSWORD")
        .ok()
        .filter(|v| !v.is_empty())
    {
        return Ok(value);
    }
    prompt_hidden(label).map_err(|_| {
        args.usage_error(
            "no password given: pass it as an argument, with --password-stdin, or in CHURN_PASSWORD",
        )
    })
}

fn prompt_hidden(label: &str) -> Result<String, CliError> {
    let stdin = std::io::stdin();
    if !stdin.is_terminal() {
        return Err(CliError::usage(format!("{label} is required")));
    }
    eprint!("{label}: ");
    let fd = libc::STDIN_FILENO;
    // SAFETY: plain termios calls on stdin, which is a terminal; the original
    // settings are restored before returning.
    let mut original: libc::termios = unsafe { std::mem::zeroed() };
    let have_termios = unsafe { libc::tcgetattr(fd, &mut original) } == 0;
    if have_termios {
        let mut silent = original;
        silent.c_lflag &= !libc::ECHO;
        unsafe { libc::tcsetattr(fd, libc::TCSANOW, &silent) };
    }
    let mut line = String::new();
    let read = stdin.lock().read_line(&mut line);
    if have_termios {
        unsafe { libc::tcsetattr(fd, libc::TCSANOW, &original) };
    }
    eprintln!();
    read.map_err(|e| CliError::usage(format!("cannot read {label}: {e}")))?;
    let line = line.trim_end_matches(['\n', '\r']).to_string();
    if line.is_empty() {
        return Err(CliError::usage(format!("{label} is required")));
    }
    Ok(line)
}

/// Used by `admin profiles` to show the PIN a new person signs in with.
pub fn profile_rows(list: &[Value]) -> Vec<Vec<String>> {
    list.iter()
        .map(|p| {
            vec![
                s(p, "name").to_string(),
                s(p, "id").to_string(),
                if flag(p, "passwordSet") {
                    "password set".to_string()
                } else {
                    format!("PIN {}", s(p, "initialPin"))
                },
            ]
        })
        .collect()
}
