//! What is already there: the library, tracked titles, disk space, activity.

use serde_json::{Value, json};

use crate::args::Args;
use crate::ctx::Ctx;
use crate::error::CliError;
use crate::output::{bytes, emit, flag, int, items, num, opt_bytes, s, table, title_year};

fn matches_query(text: &str, query: Option<&str>) -> bool {
    match query {
        Some(q) => text.to_lowercase().contains(&q.to_lowercase()),
        None => true,
    }
}

/// Upstream problems arrive as `state`/`detail` with a 200; surface them.
fn warn_state(ctx: &Ctx, body: &Value) {
    let state = s(body, "state");
    if !ctx.json && !state.is_empty() && state != "ok" {
        eprintln!("warning: library is {state}: {}", s(body, "detail"));
    }
}

pub fn library(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    if args.has("--movies") && args.has("--shows") {
        return Err(args.usage_error("pass --movies or --shows, not both"));
    }
    let mut body = ctx.get("/api/library", &[])?;
    let me = ctx.config.session.as_ref().map(|s| s.user_id.clone());
    let query = args.value("--query");
    let filtered: Vec<Value> = items(&body, "items")
        .iter()
        .filter(|item| matches_query(s(item, "name"), query))
        .filter(|item| !args.has("--movies") || s(item, "type") == "Movie")
        .filter(|item| !args.has("--shows") || s(item, "type") == "Series")
        .filter(|item| {
            !args.has("--mine")
                || item
                    .get("addedBy")
                    .is_some_and(|by| Some(s(by, "id")) == me.as_deref())
        })
        .cloned()
        .collect();
    body["total"] = json!(filtered.len());
    body["items"] = Value::Array(filtered);
    warn_state(ctx, &body);
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "items")
            .iter()
            .map(|item| {
                vec![
                    if s(item, "type") == "Series" {
                        "show"
                    } else {
                        "movie"
                    }
                    .to_string(),
                    s(item, "id").to_string(),
                    title_year(item, "name"),
                    item.get("addedBy")
                        .map(|by| s(by, "name").to_string())
                        .unwrap_or_default(),
                ]
            })
            .collect();
        if rows.is_empty() {
            return "Nothing in the library matches.".into();
        }
        format!(
            "{}\nDetails: churn-cli movie <ID>  /  churn-cli show <ID>",
            table(&["KIND", "ID", "TITLE", "ADDED BY"], &rows)
        )
    });
    Ok(())
}

pub fn continue_watching(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/library/resume", &[])?;
    warn_state(ctx, &body);
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "items")
            .iter()
            .map(|item| {
                let what = match (int(item, "seasonNumber"), int(item, "episodeNumber")) {
                    (Some(season), Some(episode)) => format!(
                        "{} S{season:02}E{episode:02} {}",
                        s(item, "title"),
                        s(item, "episodeTitle")
                    ),
                    _ => s(item, "title").to_string(),
                };
                let progress = if flag(item, "upNext") {
                    "up next".to_string()
                } else {
                    format!("{:.0}%", num(item, "playedPercentage").unwrap_or(0.0))
                };
                vec![s(item, "id").to_string(), what.trim().to_string(), progress]
            })
            .collect();
        if rows.is_empty() {
            "Nothing to continue watching.".into()
        } else {
            table(&["ID", "TITLE", "PROGRESS"], &rows)
        }
    });
    Ok(())
}

pub fn requested(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let mut body = ctx.get("/api/library/requested", &[])?;
    let query = args.value("--query");
    let filtered: Vec<Value> = items(&body, "items")
        .iter()
        .filter(|item| matches_query(s(item, "title"), query))
        .cloned()
        .collect();
    body["total"] = json!(filtered.len());
    body["items"] = Value::Array(filtered);
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "items")
            .iter()
            .map(|item| {
                vec![
                    if s(item, "kind") == "series" {
                        "show"
                    } else {
                        "movie"
                    }
                    .to_string(),
                    int(item, "arrId")
                        .map(|n| n.to_string())
                        .unwrap_or_default(),
                    title_year(item, "title"),
                    if flag(item, "available") {
                        "has files"
                    } else {
                        "waiting"
                    }
                    .to_string(),
                    item.get("addedBy")
                        .map(|by| s(by, "name").to_string())
                        .unwrap_or_default(),
                ]
            })
            .collect();
        if rows.is_empty() {
            return "Nothing is tracked in Sonarr or Radarr.".into();
        }
        format!(
            "{}\nDownload options: churn-cli releases movie <ID>  /  churn-cli releases show <ID> --season <N>",
            table(&["KIND", "ID", "TITLE", "FILES", "ADDED BY"], &rows)
        )
    });
    Ok(())
}

pub fn space(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let share = ctx.get("/api/disk-share", &[])?;
    // Disk totals are a nice-to-have; a stats failure must not hide the share.
    let disk = ctx
        .get("/api/stats", &[])
        .ok()
        .and_then(|stats| stats.get("disk").cloned())
        .unwrap_or(Value::Null);
    let value = json!({ "share": share, "disk": disk });
    emit(ctx, &value, |value| {
        let share = &value["share"];
        let disk = &value["disk"];
        let mut out = String::new();
        if s(share, "state") == "unavailable" {
            out.push_str(&format!("Disk share unavailable: {}\n", s(share, "detail")));
        } else if flag(share, "enabled") {
            let limit = opt_bytes(share, "limitBytes");
            out.push_str(&format!(
                "Your share: {} used of {limit} ({} remaining{})\n",
                opt_bytes(share, "usedBytes"),
                opt_bytes(share, "remainingBytes"),
                if flag(share, "nearLimit") {
                    ", near the limit"
                } else {
                    ""
                },
            ));
        } else {
            out.push_str(&format!(
                "Disk shares are off. You are using {}.\n",
                opt_bytes(share, "usedBytes")
            ));
        }
        if !disk.is_null() {
            out.push_str(&format!(
                "Server disk: {} free of {}\n",
                opt_bytes(disk, "freeBytes"),
                opt_bytes(disk, "totalBytes")
            ));
        }
        out
    });
    Ok(())
}

pub fn space_suggestions(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/disk-share/suggestions", &[])?;
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "items")
            .iter()
            .map(|item| {
                vec![
                    s(item, "service").to_string(),
                    int(item, "arrId")
                        .map(|n| n.to_string())
                        .unwrap_or_default(),
                    title_year(item, "title"),
                    opt_bytes(item, "sizeBytes"),
                    match s(item, "lastWatchedAt") {
                        "" => "never watched".to_string(),
                        at => format!("watched {at}"),
                    },
                ]
            })
            .collect();
        if rows.is_empty() {
            return format!("No suggestions. {}", s(body, "detail"));
        }
        format!(
            "{}\nTo delete (ask first): churn-cli delete requested <SERVICE> <ID> --yes",
            table(&["SERVICE", "ID", "TITLE", "SIZE", "LAST WATCHED"], &rows)
        )
    });
    Ok(())
}

pub fn downloads(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/activity", &[])?;
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "items")
            .iter()
            .map(|item| {
                let id = int(item, "movieId")
                    .or_else(|| int(item, "seriesId"))
                    .map(|n| n.to_string())
                    .unwrap_or_default();
                vec![
                    s(item, "kind").to_string(),
                    id,
                    title_year(item, "title"),
                    s(item, "status").to_string(),
                    format!("{:.0}%", num(item, "progress").unwrap_or(0.0)),
                    num(item, "downloadSpeedBytes")
                        .map(|b| format!("{}/s", bytes(b)))
                        .unwrap_or_default(),
                    s(item, "timeLeft").to_string(),
                ]
            })
            .collect();
        if rows.is_empty() {
            "Nothing is downloading.".into()
        } else {
            table(
                &["KIND", "ID", "TITLE", "STATUS", "DONE", "SPEED", "LEFT"],
                &rows,
            )
        }
    });
    Ok(())
}

pub fn status(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let status = ctx.get("/api/status", &[])?;
    // The VPN check lives on the torrent box and may not be installed.
    let vpn = ctx.get("/api/vpn", &[]).unwrap_or_else(|e| e.to_json());
    let value = json!({ "services": status, "vpn": vpn });
    emit(ctx, &value, |value| {
        let rows: Vec<Vec<String>> = items(&value["services"], "services")
            .iter()
            .map(|svc| {
                vec![
                    s(svc, "name").to_string(),
                    s(svc, "state").to_string(),
                    s(svc, "version").to_string(),
                    s(svc, "detail").to_string(),
                ]
            })
            .collect();
        let mut out = table(&["SERVICE", "STATE", "VERSION", "DETAIL"], &rows);
        let vpn = &value["vpn"];
        if vpn.get("secure").is_some() {
            let exit = vpn.get("exit").cloned().unwrap_or(Value::Null);
            out.push_str(&format!(
                "VPN: {} ({} {}, exit {} {})\n",
                if flag(vpn, "secure") {
                    "secure"
                } else {
                    "NOT SECURE"
                },
                s(vpn, "provider"),
                s(vpn, "protocol"),
                s(&exit, "ip"),
                s(&exit, "country"),
            ));
        } else {
            out.push_str(&format!("VPN: unknown ({})\n", s(vpn, "message")));
        }
        out
    });
    Ok(())
}

pub fn stats(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/stats", &[])?;
    emit(ctx, &body, |body| {
        let mut out = String::new();
        if let Some(disk) = body.get("disk") {
            out.push_str(&format!(
                "Disk: {} used, {} free of {}\n",
                opt_bytes(disk, "usedBytes"),
                opt_bytes(disk, "freeBytes"),
                opt_bytes(disk, "totalBytes")
            ));
        }
        for (label, key) in [
            ("Largest", "topStorage"),
            ("Most downloaded", "topDownloads"),
        ] {
            let list = items(body, key);
            if list.is_empty() {
                continue;
            }
            out.push_str(&format!("{label}:\n"));
            for item in list.iter().take(5) {
                out.push_str(&format!(
                    "  {}  {}\n",
                    s(item, "title"),
                    opt_bytes(item, "bytes")
                ));
            }
        }
        out
    });
    Ok(())
}
