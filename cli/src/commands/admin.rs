//! Destructive and administrator commands. Every change here needs `--yes`.

use serde_json::{Value, json};

use crate::args::Args;
use crate::client::{Method, seg};
use crate::ctx::Ctx;
use crate::error::CliError;
use crate::output::{emit, flag, items, opt_bytes, parse_size, s, table};

use super::auth::profile_rows;
use super::confirm;

pub fn delete_library(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "jellyfinId")?;
    confirm(
        ctx,
        args,
        &format!("delete library item {id} and its files from disk"),
    )?;
    let reply = ctx.call(
        Method::Delete,
        &format!("/api/library/jellyfin/{}", seg(id)),
        &[],
        None,
    )?;
    emit(ctx, &reply, |_| format!("Deleted {id} and its files."));
    Ok(())
}

pub fn delete_requested(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(2)?;
    let service = args.positional(0, "service")?;
    if service != "radarr" && service != "sonarr" {
        return Err(args.usage_error("<service> must be radarr or sonarr"));
    }
    let id = args.int(args.positional(1, "id")?, "id")?;
    confirm(
        ctx,
        args,
        &format!("delete {service} title {id}, its downloads and its files"),
    )?;
    let reply = ctx.call(
        Method::Delete,
        &format!("/api/library/requested/{service}/{id}"),
        &[],
        None,
    )?;
    emit(ctx, &reply, |_| format!("Deleted {service} title {id}."));
    Ok(())
}

pub fn profiles_list(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/profiles", &[])?;
    emit(ctx, &body, |body| {
        let rows = profile_rows(body.as_array().map(Vec::as_slice).unwrap_or(&[]));
        if rows.is_empty() {
            "No profiles.".into()
        } else {
            table(&["NAME", "ID", "SIGN-IN"], &rows)
        }
    });
    Ok(())
}

pub fn profiles_create(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let name = args.positional(0, "name")?;
    confirm(ctx, args, &format!("create a Jellyfin user named {name}"))?;
    let reply = ctx.call(
        Method::Post,
        "/api/profiles",
        &[],
        Some(&json!({ "name": name })),
    )?;
    emit(ctx, &reply, pin_message);
    Ok(())
}

pub fn profiles_reset_pin(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "profileId")?;
    confirm(
        ctx,
        args,
        &format!("reset profile {id}'s password to a new PIN"),
    )?;
    let reply = ctx.call(
        Method::Post,
        &format!("/api/profiles/{}/pin", seg(id)),
        &[],
        None,
    )?;
    emit(ctx, &reply, pin_message);
    Ok(())
}

fn pin_message(reply: &Value) -> String {
    let profile = reply.get("profile").cloned().unwrap_or(Value::Null);
    format!(
        "{} (id {}) signs in with PIN {} and then chooses a password.",
        s(&profile, "name"),
        s(&profile, "id"),
        s(reply, "pin")
    )
}

pub fn profiles_delete(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "profileId")?;
    confirm(
        ctx,
        args,
        &format!("delete profile {id} and its Jellyfin user"),
    )?;
    let reply = ctx.call(
        Method::Delete,
        &format!("/api/profiles/{}", seg(id)),
        &[],
        None,
    )?;
    let reply = if reply.is_null() {
        json!({ "ok": true })
    } else {
        reply
    };
    emit(ctx, &reply, |_| format!("Deleted profile {id}."));
    Ok(())
}

pub fn space_admin(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/disk-share/admin", &[])?;
    emit(ctx, &body, |body| {
        let mut out = format!(
            "Disk shares are {}. Disk {}, equal share {}.\n",
            if flag(body, "enabled") { "on" } else { "off" },
            opt_bytes(body, "totalBytes"),
            opt_bytes(body, "equalShareBytes"),
        );
        let rows: Vec<Vec<String>> = items(body, "users")
            .iter()
            .map(|u| {
                vec![
                    s(u, "name").to_string(),
                    s(u, "profileId").to_string(),
                    opt_bytes(u, "usedBytes"),
                    format!(
                        "{}{}",
                        opt_bytes(u, "limitBytes"),
                        if flag(u, "customLimit") {
                            " (custom)"
                        } else {
                            ""
                        }
                    ),
                ]
            })
            .collect();
        out.push_str(&table(&["NAME", "PROFILE", "USED", "LIMIT"], &rows));
        out
    });
    Ok(())
}

fn set_enabled(ctx: &mut Ctx, args: &Args, enabled: bool) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let verb = if enabled { "enforce" } else { "stop enforcing" };
    confirm(ctx, args, &format!("{verb} disk shares for everyone"))?;
    let reply = ctx.call(
        Method::Put,
        "/api/disk-share/settings",
        &[],
        Some(&json!({ "enabled": enabled })),
    )?;
    emit(ctx, &reply, |r| {
        format!(
            "Disk shares are now {}.",
            if flag(r, "enabled") { "on" } else { "off" }
        )
    });
    Ok(())
}

pub fn space_enable(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    set_enabled(ctx, args, true)
}

pub fn space_disable(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    set_enabled(ctx, args, false)
}

pub fn space_limit(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(2)?;
    let id = args.positional(0, "profileId")?;
    let raw = args.positional(1, "size")?;
    let limit = if raw.eq_ignore_ascii_case("equal") {
        Value::Null
    } else {
        json!(parse_size(raw).ok_or_else(|| {
            args.usage_error(format!(
                "<size> must look like 500GB, 1.5TB, a byte count, or `equal`; got {raw}"
            ))
        })?)
    };
    let describe = if limit.is_null() {
        "an equal share".to_string()
    } else {
        raw.to_string()
    };
    confirm(
        ctx,
        args,
        &format!("set profile {id}'s disk limit to {describe}"),
    )?;
    let reply = ctx.call(
        Method::Put,
        &format!("/api/disk-share/users/{}", seg(id)),
        &[],
        Some(&json!({ "limitBytes": limit })),
    )?;
    emit(ctx, &reply, |r| {
        format!(
            "Limit for {id} is now {}.",
            if r.get("limitBytes").is_some_and(Value::is_null) {
                "an equal share".to_string()
            } else {
                opt_bytes(r, "limitBytes")
            }
        )
    });
    Ok(())
}
