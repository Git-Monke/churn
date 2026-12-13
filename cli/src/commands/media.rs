//! Finding titles, requesting them, and choosing what to download.
//!
//! The flow an agent follows: `search` → `request` (prints the Radarr/Sonarr
//! id) → `releases` (the download options, searched asynchronously) → `grab`
//! → `progress`.

use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::args::Args;
use crate::client::{Method, seg};
use crate::ctx::Ctx;
use crate::error::CliError;
use crate::output::{bytes, emit, flag, int, items, num, opt_bytes, s, table, title_year};

/// How many releases per quality tier the human view shows without `--all`.
const HUMAN_RELEASES_PER_TIER: usize = 8;
const DEFAULT_WAIT_SECS: u64 = 90;
const POLL_INTERVAL: Duration = Duration::from_secs(2);

/// Numeric ids are Radarr/Sonarr ids; anything else is a Jellyfin item id.
fn source_for(args: &Args, id: &str, arr: &'static str) -> Result<String, CliError> {
    match args.value("--source") {
        Some(source) if source == "jellyfin" || source == arr => Ok(source.to_string()),
        Some(other) => {
            Err(args.usage_error(format!("--source must be jellyfin or {arr}, got {other}")))
        }
        None if id.chars().all(|c| c.is_ascii_digit()) => Ok(arr.to_string()),
        None => Ok("jellyfin".to_string()),
    }
}

pub fn search(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    if args.positionals.is_empty() {
        return Err(args.usage_error("missing <query>"));
    }
    if args.has("--movie") && args.has("--show") {
        return Err(args.usage_error("pass --movie or --show, not both"));
    }
    let query = args.positionals.join(" ");
    let mut body = ctx.get("/api/search", &[("q", query)])?;
    if args.has("--movie") || args.has("--show") {
        let kind = if args.has("--movie") {
            "movie"
        } else {
            "series"
        };
        let kept: Vec<Value> = items(&body, "results")
            .iter()
            .filter(|r| s(r, "kind") == kind)
            .cloned()
            .collect();
        body["results"] = Value::Array(kept);
    }
    let year = args.int_flag("--year")?;
    let limit = args.int_flag("--limit")?;
    let mut results: Vec<Value> = items(&body, "results")
        .iter()
        .filter(|r| year.is_none() || int(r, "year") == year)
        .cloned()
        .collect();
    // How many matched before --limit, so a caller knows whether to widen.
    body["matched"] = json!(results.len());
    if let Some(limit) = limit {
        results.truncate(limit as usize);
    }
    body["results"] = Value::Array(results);
    if !ctx.json {
        for svc in items(&body, "services") {
            if s(svc, "state") != "ok" {
                eprintln!(
                    "warning: {} search is {}: {}",
                    s(svc, "id"),
                    s(svc, "state"),
                    s(svc, "detail")
                );
            }
        }
    }
    emit(ctx, &body, |body| {
        let rows: Vec<Vec<String>> = items(body, "results")
            .iter()
            .map(|r| {
                let (kind, id) = if s(r, "kind") == "series" {
                    ("show", int(r, "tvdbId").map(|n| format!("tvdb:{n}")))
                } else {
                    ("movie", int(r, "tmdbId").map(|n| format!("tmdb:{n}")))
                };
                let state = match r.get("inLibrary").and_then(Value::as_bool) {
                    Some(true) if flag(r, "available") => "in library",
                    Some(true) => "requested",
                    Some(false) => "",
                    None => "?",
                };
                vec![
                    kind.to_string(),
                    id.unwrap_or_default(),
                    title_year(r, "title"),
                    r.get("votes")
                        .and_then(Value::as_i64)
                        .map(|v| v.to_string())
                        .unwrap_or_default(),
                    state.to_string(),
                ]
            })
            .collect();
        if rows.is_empty() {
            return "No matches.".into();
        }
        let matched = int(body, "matched").unwrap_or(rows.len() as i64);
        let more = if matched > rows.len() as i64 {
            format!(
                "\nShowing {} of {matched}; raise --limit to see more.",
                rows.len()
            )
        } else {
            String::new()
        };
        format!(
            "{}{more}\nRequest: churn-cli request movie <tmdbId>  /  churn-cli request show <tvdbId>",
            table(&["KIND", "ID", "TITLE", "VOTES", "STATE"], &rows)
        )
    });
    Ok(())
}

fn parse_external_id(args: &Args, raw: &str, prefix: &str) -> Result<i64, CliError> {
    let trimmed = raw.strip_prefix(prefix).unwrap_or(raw);
    match args.int(trimmed, &format!("{prefix}id")) {
        Ok(n) if n > 0 => Ok(n),
        _ => Err(args.usage_error(format!(
            "expected a {} id like 603 or {prefix}603, got {raw}",
            prefix.trim_end_matches(':')
        ))),
    }
}

fn request_options(args: &Args) -> Result<Option<Value>, CliError> {
    let mut options = serde_json::Map::new();
    if let Some(profile) = args.int_flag("--quality-profile")? {
        options.insert("qualityProfileId".into(), json!(profile));
    }
    if let Some(folder) = args.value("--root-folder") {
        options.insert("rootFolderPath".into(), json!(folder));
    }
    Ok((!options.is_empty()).then_some(Value::Object(options)))
}

pub fn request_movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let tmdb = parse_external_id(args, args.positional(0, "tmdbId")?, "tmdb:")?;
    let mut body = json!({ "kind": "movie", "tmdbId": tmdb });
    if let Some(options) = request_options(args)? {
        body["options"] = options;
    }
    let reply = ctx.call(Method::Post, "/api/requests", &[], Some(&body))?;
    emit(ctx, &reply, |r| {
        let id = int(r, "id")
            .map(|n| n.to_string())
            .unwrap_or_else(|| "?".into());
        format!(
            "{} {} (radarr id {id}).\nDownload options: churn-cli releases movie {id} --wait",
            if s(r, "status") == "added" {
                "Requested"
            } else {
                "Already requested:"
            },
            title_year(r, "title"),
        )
    });
    Ok(())
}

pub fn request_show(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let tvdb = parse_external_id(args, args.positional(0, "tvdbId")?, "tvdb:")?;
    let mut body = json!({ "kind": "series", "tvdbId": tvdb });
    if let Some(options) = request_options(args)? {
        body["options"] = options;
    }
    let reply = ctx.call(Method::Post, "/api/requests", &[], Some(&body))?;
    emit(ctx, &reply, |r| {
        let id = int(r, "id")
            .map(|n| n.to_string())
            .unwrap_or_else(|| "?".into());
        format!(
            "{} {} (sonarr id {id}).\nSeasons: churn-cli show {id}\nDownload options: churn-cli releases show {id} --season <N> --wait",
            if s(r, "status") == "added" {
                "Requested"
            } else {
                "Already requested:"
            },
            title_year(r, "title"),
        )
    });
    Ok(())
}

pub fn request_options_cmd(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    let body = ctx.get("/api/requests/options", &[])?;
    emit(ctx, &body, |body| {
        let mut out = String::new();
        for service in ["radarr", "sonarr"] {
            let svc = &body["services"][service];
            let defaults = svc.get("defaults").cloned().unwrap_or(Value::Null);
            out.push_str(&format!("{service} ({})\n", s(svc, "state")));
            for profile in items(svc, "qualityProfiles") {
                let id = int(profile, "id");
                let marker = if id == int(&defaults, "qualityProfileId") {
                    " (default)"
                } else {
                    ""
                };
                out.push_str(&format!(
                    "  quality profile {}: {}{marker}\n",
                    id.unwrap_or_default(),
                    s(profile, "name")
                ));
            }
            for folder in items(svc, "rootFolders") {
                let marker = if s(folder, "path") == s(&defaults, "rootFolderPath") {
                    " (default)"
                } else {
                    ""
                };
                out.push_str(&format!(
                    "  root folder {} ({} free){marker}\n",
                    s(folder, "path"),
                    opt_bytes(folder, "freeSpace")
                ));
            }
        }
        out
    });
    Ok(())
}

pub fn movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "id")?;
    let source = source_for(args, id, "radarr")?;
    let body = ctx.get(
        &format!("/api/library/movies/{}/{}", seg(&source), seg(id)),
        &[],
    )?;
    emit(ctx, &body, |body| {
        let movie = body.get("movie").cloned().unwrap_or(Value::Null);
        let mut out = format!("{}\n", title_year(&movie, "title"));
        if let Some(radarr) = int(body, "radarrId") {
            out.push_str(&format!("radarr id {radarr}\n"));
        }
        if let Some(jellyfin) = body.get("jellyfinId").and_then(Value::as_str) {
            out.push_str(&format!("jellyfin id {jellyfin} (in the library)\n"));
        }
        if let Some(download) = body.get("download") {
            out.push_str(&format!(
                "downloading: {} {:.0}%, {} left\n",
                s(download, "status"),
                num(download, "progress").unwrap_or(0.0),
                s(download, "timeLeft")
            ));
        }
        let overview = s(&movie, "overview");
        if !overview.is_empty() {
            out.push_str(&format!("\n{overview}\n"));
        }
        if let Some(radarr) = int(body, "radarrId")
            && body.get("jellyfinId").is_none()
            && body.get("download").is_none()
        {
            out.push_str(&format!(
                "\nDownload options: churn-cli releases movie {radarr} --wait\n"
            ));
        }
        out
    });
    Ok(())
}

pub fn show(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "id")?;
    let source = source_for(args, id, "sonarr")?;
    let season = args.int_flag("--season")?;
    let body = ctx.get(
        &format!("/api/library/shows/{}/{}", seg(&source), seg(id)),
        &[],
    )?;
    emit(ctx, &body, |body| {
        let series = body.get("series").cloned().unwrap_or(Value::Null);
        let mut out = format!("{}\n", title_year(&series, "title"));
        let sonarr = int(body, "sonarrId");
        if let Some(sonarr) = sonarr {
            out.push_str(&format!("sonarr id {sonarr}\n"));
        }
        match season {
            None => {
                let rows: Vec<Vec<String>> = items(body, "seasons")
                    .iter()
                    .map(|se| {
                        vec![
                            int(se, "seasonNumber").unwrap_or_default().to_string(),
                            s(se, "name").to_string(),
                            format!(
                                "{}/{}",
                                int(se, "availableCount").unwrap_or_default(),
                                int(se, "episodeCount").unwrap_or_default()
                            ),
                            int(se, "downloadingCount").unwrap_or_default().to_string(),
                        ]
                    })
                    .collect();
                out.push_str(&table(
                    &["SEASON", "NAME", "AVAILABLE", "DOWNLOADING"],
                    &rows,
                ));
                out.push_str(&format!("Episodes: churn-cli show {id} --season <N>\n"));
            }
            Some(season) => {
                let rows: Vec<Vec<String>> = items(body, "episodes")
                    .iter()
                    .filter(|ep| int(ep, "seasonNumber") == Some(season))
                    .map(|ep| {
                        let state = match ep.get("download") {
                            Some(d) => format!(
                                "{} {:.0}%",
                                s(d, "status"),
                                num(d, "progress").unwrap_or(0.0)
                            ),
                            None => s(ep, "availability").to_string(),
                        };
                        vec![
                            int(ep, "episodeNumber").unwrap_or_default().to_string(),
                            s(ep, "title").to_string(),
                            s(ep, "airDate").to_string(),
                            state,
                        ]
                    })
                    .collect();
                out.push_str(&table(&["EP", "TITLE", "AIRED", "STATE"], &rows));
            }
        }
        if let Some(sonarr) = sonarr {
            out.push_str(&format!(
                "Download options: churn-cli releases show {sonarr} --season {} --wait\n",
                season
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "<N>".into())
            ));
        }
        out
    });
    Ok(())
}

pub fn progress_movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "id")?;
    let source = source_for(args, id, "radarr")?;
    let body = ctx.get(
        &format!("/api/library/movies/{}/{}/download", seg(&source), seg(id)),
        &[],
    )?;
    emit(ctx, &body, |body| match body.get("download") {
        Some(d) => download_line(d),
        None => "No active download.".into(),
    });
    Ok(())
}

pub fn progress_show(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "id")?;
    let source = source_for(args, id, "sonarr")?;
    let body = ctx.get(
        &format!("/api/library/shows/{}/{}/downloads", seg(&source), seg(id)),
        &[],
    )?;
    emit(ctx, &body, |body| {
        let Some(map) = body.get("downloads").and_then(Value::as_object) else {
            return "No active downloads.".into();
        };
        if map.is_empty() {
            return "No active downloads.".into();
        }
        map.iter()
            .map(|(key, d)| format!("{key}: {}", download_line(d)))
            .collect::<Vec<_>>()
            .join("\n")
    });
    Ok(())
}

fn download_line(d: &Value) -> String {
    let mut parts = vec![
        s(d, "status").to_string(),
        format!("{:.0}%", num(d, "progress").unwrap_or(0.0)),
    ];
    if let Some(speed) = num(d, "downloadSpeedBytes") {
        parts.push(format!("{}/s", bytes(speed)));
    }
    let left = s(d, "timeLeft");
    if !left.is_empty() {
        parts.push(format!("{left} left"));
    }
    if let Some(seeders) = num(d, "connectedSeeders") {
        parts.push(format!("{seeders:.0} seeders connected"));
    }
    for message in items(d, "statusMessages") {
        if let Some(m) = message.as_str() {
            parts.push(m.to_string());
        }
    }
    parts.join(", ")
}

// ---- releases -------------------------------------------------------------

struct ReleaseTarget {
    /// e.g. `/api/library/movies/12/releases`
    base: String,
    query: Vec<(&'static str, String)>,
}

fn movie_target(args: &Args) -> Result<(i64, ReleaseTarget), CliError> {
    let id = args.int(args.positional(0, "radarrId")?, "radarrId")?;
    Ok((
        id,
        ReleaseTarget {
            base: format!("/api/library/movies/{id}/releases"),
            query: Vec::new(),
        },
    ))
}

fn show_target(args: &Args) -> Result<(i64, i64, ReleaseTarget), CliError> {
    let id = args.int(args.positional(0, "sonarrId")?, "sonarrId")?;
    let season = args
        .int_flag("--season")?
        .ok_or_else(|| args.usage_error("--season <N> is required"))?;
    let mut query = vec![("season", season.to_string())];
    if let Some(episode) = args.int_flag("--episode")? {
        query.push(("episode", episode.to_string()));
    }
    Ok((
        id,
        season,
        ReleaseTarget {
            base: format!("/api/library/shows/sonarr/{id}/releases"),
            query,
        },
    ))
}

fn still_searching(body: &Value) -> bool {
    s(body, "state") == "searching" || flag(body, "refreshing")
}

fn fetch_releases(ctx: &mut Ctx, args: &Args, target: &ReleaseTarget) -> Result<Value, CliError> {
    let mut body = if args.has("--refresh") {
        ctx.call(
            Method::Post,
            &format!("{}/refresh", target.base),
            &target.query,
            None,
        )?
    } else {
        ctx.get(&target.base, &target.query)?
    };
    if !args.has("--wait") {
        return Ok(body);
    }
    let timeout = args
        .int_flag("--timeout")?
        .map(|n| n as u64)
        .unwrap_or(DEFAULT_WAIT_SECS);
    let deadline = Instant::now() + Duration::from_secs(timeout);
    while still_searching(&body) && Instant::now() < deadline {
        if !ctx.json {
            if let Some(progress) = body.get("progress") {
                eprintln!(
                    "searching indexers: {}/{} finished, {} releases so far",
                    int(progress, "finished").unwrap_or(0),
                    int(progress, "total").unwrap_or(0),
                    int(&body, "releaseCount").unwrap_or(0)
                );
            } else {
                eprintln!("searching indexers…");
            }
        }
        std::thread::sleep(POLL_INTERVAL);
        body = ctx.get(&target.base, &target.query)?;
    }
    Ok(body)
}

/// Release sources the server reports (`ShowRelease.source`).
const RELEASE_SOURCES: &[&str] = &[
    "cam",
    "telesync",
    "telecine",
    "workprint",
    "screener",
    "dvd",
    "tv",
    "webdl",
    "webrip",
    "bluray",
    "remux",
    "unknown",
];

fn parse_tiers(args: &Args, raw: &str) -> Result<Vec<i64>, CliError> {
    raw.split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| match t.to_ascii_lowercase().as_str() {
            "480p" | "480" | "sd" => Ok(0),
            "720p" | "720" => Ok(1),
            "1080p" | "1080" => Ok(2),
            "2160p" | "2160" | "4k" | "uhd" => Ok(3),
            "other" | "unknown" => Ok(99),
            other => Err(args.usage_error(format!(
                "--quality takes 480p, 720p, 1080p, 2160p (4k) or other; got {other}"
            ))),
        })
        .collect()
}

fn parse_sources(args: &Args, raw: &str) -> Result<Vec<String>, CliError> {
    let mut sources = Vec::new();
    for item in raw.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        let item = item.to_ascii_lowercase().replace(['-', '_'], "");
        match item.as_str() {
            // Shorthands people actually type.
            "web" => sources.extend(["webdl".to_string(), "webrip".to_string()]),
            "disc" => sources.extend(["bluray".to_string(), "remux".to_string()]),
            "bdrip" | "brrip" => sources.push("bluray".into()),
            known if RELEASE_SOURCES.contains(&known) => sources.push(item),
            other => {
                return Err(args.usage_error(format!(
                    "--source takes {} (or web, disc); got {other}",
                    RELEASE_SOURCES.join(", ")
                )));
            }
        }
    }
    Ok(sources)
}

/// Apply the narrowing flags of `releases` to a search response, keeping the
/// server's shape and order. Adds `filters: {applied, hidden}` when any ran.
pub fn filter_releases(body: &mut Value, args: &Args) -> Result<(), CliError> {
    let tiers = args
        .value("--quality")
        .map(|raw| parse_tiers(args, raw))
        .transpose()?;
    let sources = args
        .value("--source")
        .map(|raw| parse_sources(args, raw))
        .transpose()?;
    let no_cam = args.has("--no-cam");
    let max_size = args
        .value("--max-size")
        .map(|raw| {
            crate::output::parse_size(raw).ok_or_else(|| {
                args.usage_error(format!(
                    "--max-size must look like 15GB or 700MB; got {raw}"
                ))
            })
        })
        .transpose()?;
    let min_seeders = args.int_flag("--min-seeders")?;
    let limit = args.int_flag("--limit")?;
    if tiers.is_none()
        && sources.is_none()
        && !no_cam
        && max_size.is_none()
        && min_seeders.is_none()
        && limit.is_none()
    {
        return Ok(());
    }

    let before: usize = items(body, "groups")
        .iter()
        .map(|g| items(g, "releases").len())
        .sum();
    let keep = |r: &Value| -> bool {
        let source = match s(r, "source") {
            "" => "unknown",
            other => other,
        };
        if no_cam && flag(r, "cam") {
            return false;
        }
        if let Some(sources) = &sources
            && !sources.iter().any(|wanted| wanted == source)
        {
            return false;
        }
        if let Some(max) = max_size
            && num(r, "sizeBytes").is_some_and(|size| size > max as f64)
        {
            return false;
        }
        if let Some(min) = min_seeders
            && int(r, "seeders").unwrap_or(0) < min
        {
            return false;
        }
        true
    };
    let groups: Vec<Value> = items(body, "groups")
        .iter()
        .filter(|g| {
            tiers
                .as_ref()
                .is_none_or(|tiers| int(g, "tier").is_some_and(|t| tiers.contains(&t)))
        })
        .filter_map(|g| {
            let mut releases: Vec<Value> = items(g, "releases")
                .iter()
                .filter(|r| keep(r))
                .cloned()
                .collect();
            if let Some(limit) = limit {
                releases.truncate(limit as usize);
            }
            if releases.is_empty() {
                return None;
            }
            let mut group = g.clone();
            group["releases"] = Value::Array(releases);
            Some(group)
        })
        .collect();
    let after: usize = groups.iter().map(|g| items(g, "releases").len()).sum();

    let mut applied = serde_json::Map::new();
    if let Some(tiers) = tiers {
        applied.insert("tiers".into(), json!(tiers));
    }
    if let Some(sources) = sources {
        applied.insert("sources".into(), json!(sources));
    }
    if no_cam {
        applied.insert("noCam".into(), json!(true));
    }
    if let Some(max) = max_size {
        applied.insert("maxSizeBytes".into(), json!(max));
    }
    if let Some(min) = min_seeders {
        applied.insert("minSeeders".into(), json!(min));
    }
    if let Some(limit) = limit {
        applied.insert("limitPerQuality".into(), json!(limit));
    }
    body["groups"] = Value::Array(groups);
    body["releaseCount"] = json!(after);
    body["filters"] = json!({ "applied": applied, "hidden": before - after });
    Ok(())
}

pub fn releases_movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let (id, target) = movie_target(args)?;
    let mut body = fetch_releases(ctx, args, &target)?;
    filter_releases(&mut body, args)?;
    let grab = format!("churn-cli grab movie {id} <RELEASE>");
    emit(ctx, &body, |body| {
        render_releases(body, args.has("--all"), &grab, args)
    });
    Ok(())
}

pub fn releases_show(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let (id, season, target) = show_target(args)?;
    let mut body = fetch_releases(ctx, args, &target)?;
    filter_releases(&mut body, args)?;
    let grab = format!("churn-cli grab show {id} --season {season} <RELEASE>");
    emit(ctx, &body, |body| {
        render_releases(body, args.has("--all"), &grab, args)
    });
    Ok(())
}

/// `bluray`, or `TELESYNC (cam)` so a cinema recording cannot be missed.
fn source_text(release: &Value) -> String {
    let source = match s(release, "source") {
        "" => "unknown",
        other => other,
    };
    if flag(release, "cam") {
        format!("{} (cam)", source.to_ascii_uppercase())
    } else {
        source.to_string()
    }
}

fn playback_text(release: &Value) -> String {
    let Some(playback) = release.get("playback") else {
        return "unknown".into();
    };
    let rank = match int(playback, "rank") {
        Some(0) => "direct play",
        Some(1) => "converts audio",
        Some(3) => "converts video",
        _ => "unknown",
    };
    let detail: Vec<&str> = [s(playback, "codec"), s(playback, "audio")]
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect();
    if detail.is_empty() {
        rank.to_string()
    } else {
        format!("{rank} ({})", detail.join(" "))
    }
}

fn render_releases(body: &Value, all: bool, grab_hint: &str, args: &Args) -> String {
    let mut out = String::new();
    let state = s(body, "state");
    match state {
        "searching" => {
            let progress = body.get("progress").cloned().unwrap_or(Value::Null);
            out.push_str(&format!(
                "Still searching ({}/{} indexers finished). {}\n",
                int(&progress, "finished").unwrap_or(0),
                int(&progress, "total").unwrap_or(0),
                if args.has("--wait") {
                    "Timed out waiting; run the same command again."
                } else {
                    "Add --wait to wait for results."
                }
            ));
        }
        "error" => out.push_str(&format!("Search failed: {}\n", s(body, "detail"))),
        _ => {}
    }
    let hidden = body
        .get("filters")
        .and_then(|f| int(f, "hidden"))
        .unwrap_or(0);
    let groups = items(body, "groups");
    if groups.is_empty() {
        if hidden > 0 {
            out.push_str(&format!(
                "None of the releases match the filters ({hidden} hidden). Loosen them to see more.\n"
            ));
        } else if state == "ready" {
            out.push_str("No releases found. Try again later with --refresh.\n");
        }
        return out;
    }
    if hidden > 0 {
        out.push_str(&format!("{hidden} release(s) hidden by the filters.\n"));
    }
    for group in groups {
        out.push_str(&format!(
            "\n{} — best seeders {}{}\n",
            s(group, "label"),
            int(group, "maxSeeders").unwrap_or(0),
            if flag(group, "lowSeeders") {
                " (few seeders)"
            } else {
                ""
            }
        ));
        let releases = items(group, "releases");
        // --limit already trimmed the list; show what is left.
        let shown = if all || args.has("--limit") {
            releases.len()
        } else {
            releases.len().min(HUMAN_RELEASES_PER_TIER)
        };
        let rows: Vec<Vec<String>> = releases[..shown]
            .iter()
            .map(|r| {
                let mut notes = Vec::new();
                if flag(r, "recommended") {
                    notes.push(format!("RECOMMENDED ({})", s(r, "recommendation")));
                }
                if !flag(r, "canGrab") {
                    let why = s(r, "downloadDetail");
                    notes.push(if why.is_empty() {
                        "cannot grab".into()
                    } else {
                        format!("cannot grab: {why}")
                    });
                }
                let rejections = items(r, "rejections");
                if !rejections.is_empty() {
                    notes.push(format!("{} rejection(s)", rejections.len()));
                }
                if flag(r, "multiSeason") {
                    notes.push("multi-season".into());
                }
                vec![
                    s(r, "id").to_string(),
                    source_text(r),
                    opt_bytes(r, "sizeBytes"),
                    int(r, "seeders")
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| "-".into()),
                    playback_text(r),
                    notes.join("; "),
                    s(r, "title").to_string(),
                ]
            })
            .collect();
        out.push_str(&table(
            &[
                "RELEASE", "SOURCE", "SIZE", "SEEDERS", "PLAYBACK", "NOTES", "NAME",
            ],
            &rows,
        ));
        if shown < releases.len() {
            out.push_str(&format!(
                "… {} more (--all to list them)\n",
                releases.len() - shown
            ));
        }
    }
    out.push_str(&format!("\nDownload one: {grab_hint}\n"));
    out
}

pub fn grab_movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(2)?;
    let (id, _) = movie_target(args)?;
    let release = args.positional(1, "releaseId")?;
    let body = json!({ "releaseId": release });
    let reply = ctx.call(
        Method::Post,
        &format!("/api/library/movies/{id}/releases/grab"),
        &[],
        Some(&body),
    )?;
    emit(ctx, &reply, |r| {
        format!(
            "Sent {} to qBittorrent.\nTrack it: churn-cli progress movie {id}",
            s(r, "title")
        )
    });
    Ok(())
}

pub fn grab_show(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(2)?;
    let (id, season, target) = show_target(args)?;
    let release_id = args.positional(1, "releaseId")?.to_string();
    // A season search can return packs found by another season's search; the
    // grab must name the search that produced the release, as the dashboard does.
    let cached = ctx.get(&target.base, &target.query)?;
    let release = items(&cached, "groups")
        .iter()
        .flat_map(|g| items(g, "releases"))
        .find(|r| s(r, "id") == release_id)
        .cloned()
        .ok_or_else(|| {
            CliError::failed(
                "release_not_found",
                format!("Release {release_id} is not in the latest search for season {season}."),
            )
            .next(format!(
                "churn-cli releases show {id} --season {season} --wait"
            ))
        })?;
    let season_number = int(&release, "searchSeasonNumber").unwrap_or(season);
    let body = json!({ "seasonNumber": season_number, "releaseId": release_id });
    let reply = ctx.call(
        Method::Post,
        &format!("/api/library/shows/sonarr/{id}/releases/grab"),
        &[],
        Some(&body),
    )?;
    emit(ctx, &reply, |r| {
        format!(
            "Sent {} to qBittorrent.\nTrack it: churn-cli progress show {id}",
            s(r, "title")
        )
    });
    Ok(())
}

pub fn cancel_movie(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(1)?;
    let id = args.positional(0, "id")?;
    let source = source_for(args, id, "radarr")?;
    let path = format!("/api/library/movies/{}/{}/download", seg(&source), seg(id));
    super::confirm(ctx, args, &format!("cancel the download of movie {id}"))?;
    let reply = ctx.call(Method::Delete, &path, &[], None)?;
    emit(ctx, &reply, |_| {
        format!("Cancelled the download of movie {id}.")
    });
    Ok(())
}

pub fn cancel_episode(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(3)?;
    let id = args.positional(0, "showId")?;
    let season = args.int(args.positional(1, "season")?, "season")?;
    let episode = args.int(args.positional(2, "episode")?, "episode")?;
    let source = source_for(args, id, "sonarr")?;
    let path = format!(
        "/api/library/shows/{}/{}/episodes/{season}/{episode}/download",
        seg(&source),
        seg(id)
    );
    super::confirm(
        ctx,
        args,
        &format!("cancel the download of S{season:02}E{episode:02} of show {id}"),
    )?;
    let reply = ctx.call(Method::Delete, &path, &[], None)?;
    emit(ctx, &reply, |_| {
        format!("Cancelled S{season:02}E{episode:02}.")
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::RELEASE_SOURCES;

    #[test]
    fn release_sources_match_the_server() {
        let spec = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/openapi.json");
        let spec: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(spec).unwrap()).unwrap();
        let server: Vec<&str> =
            spec["components"]["schemas"]["ShowRelease"]["properties"]["source"]["enum"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|v| v.as_str())
                .collect();
        assert_eq!(server, RELEASE_SOURCES);
    }
}
