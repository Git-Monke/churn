//! `churn-cli agent-brief`: what an AI agent needs to operate churn for a person.
//!
//! The command reference is generated from [`crate::commands::COMMANDS`], so it
//! always matches the binary.

use serde_json::{Value, json};

use crate::args::Args;
use crate::commands::{COMMANDS, Group};
use crate::ctx::Ctx;
use crate::error::{CliError, exit};

/// Size guards the brief asks agents to respect without the user's OK.
pub const MAX_MOVIE_GB: u32 = 15;
pub const MAX_EPISODE_GB: u32 = 4;
pub const MAX_SEASON_PACK_GB: u32 = 40;
/// Mirrors the server's `lowSeeders` threshold.
pub const LOW_SEEDERS: u32 = 50;

pub const EXIT_CODES: &[(i32, &str, &str)] = &[
    (0, "ok", "Success."),
    (
        exit::FAILED,
        "failed",
        "The server refused the request. Read `message`; do not retry blindly.",
    ),
    (
        exit::USAGE,
        "usage",
        "Bad arguments, or a destructive command without --yes. Nothing was changed.",
    ),
    (
        exit::NO_SERVER,
        "no_server",
        "No server configured. Ask the user for the churn URL, then `churn-cli set-server <url>`.",
    ),
    (
        exit::UNREACHABLE,
        "unreachable",
        "Server down, wrong URL, or not a churn dashboard. Tell the user; check the URL.",
    ),
    (
        exit::LOGGED_OUT,
        "logged_out / session_expired",
        "Not signed in. Log in again (ask the user for the password if you do not have it), then retry the command once.",
    ),
    (
        exit::FORBIDDEN,
        "forbidden",
        "Needs an administrator account. Tell the user.",
    ),
    (
        exit::RATE_LIMITED,
        "too_many_attempts",
        "Too many sign-in attempts. Wait as told; do not loop.",
    ),
];

pub fn command(ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    args.max_positionals(0)?;
    match args
        .value("--format")
        .unwrap_or(if ctx.json { "json" } else { "md" })
    {
        "md" | "markdown" => print!("{}", markdown()),
        "json" => println!(
            "{}",
            serde_json::to_string_pretty(&structured()).unwrap_or_default()
        ),
        other => return Err(args.usage_error(format!("--format must be md or json, got {other}"))),
    }
    Ok(())
}

pub fn command_reference() -> String {
    let mut out = String::new();
    for group in Group::ALL {
        out.push_str(&format!("\n### {}\n\n", group.title()));
        for command in COMMANDS.iter().filter(|c| c.group == group) {
            let flags = command
                .flags
                .iter()
                .filter(|f| !command.args.contains(*f))
                .map(|f| crate::args::display_flag(f))
                .collect::<Vec<_>>();
            let flags = if flags.is_empty() {
                String::new()
            } else {
                format!(" [{}]", flags.join("] ["))
            };
            out.push_str(&format!(
                "- `{}{flags}` — {}\n",
                command.usage(),
                command.summary
            ));
        }
    }
    out
}

pub fn markdown() -> String {
    let version = env!("CARGO_PKG_VERSION");
    let exit_table: String = EXIT_CODES
        .iter()
        .map(|(code, name, action)| format!("| {code} | `{name}` | {action} |\n"))
        .collect();
    format!(
        r#"# Operating churn for a user with churn-cli {version}

churn is the user's self-hosted media server: Jellyfin plays their library,
Radarr (movies) and Sonarr (shows) track what they asked for, and qBittorrent
downloads it behind a VPN. `churn-cli` drives it from a terminal. You are acting
for this user on their own server, with their account. Everything you do is
attributed to them and counts against their disk share.

## Rules

1. **Always pass `--json`** and read the JSON. Human output is for people and may change.
2. **Never echo a password back** into the conversation, a file, or a command
   another process can see if you can avoid it. Prefer
   `printf '%s\n' "$PASSWORD" | churn-cli login <user> --password-stdin`.
   Never store the password; the CLI caches a session instead.
3. **Ask before anything irreversible.** `cancel`, `delete` and `admin` changes
   refuse to run without `--yes` (exit 2, nothing changed). Only add `--yes`
   after the user explicitly approved that exact action.
4. **Don't guess identity.** If a search is ambiguous (remakes, same title in
   different years, a film vs. a series), confirm the title and year with the user first.
5. **Report what you did**: the title, the release you picked, its size, seeders
   and whether it plays directly.

## 1. Set up (once per machine)

```sh
churn-cli server --json          # exit 3 => no server yet
churn-cli set-server <url>       # ask the user for their churn URL, e.g. http://media.local:8080
churn-cli whoami --json          # exit 5 => logged out
printf '%s\n' "$PASSWORD" | churn-cli login <username> --password-stdin --json
```

Sessions last while they are being used and expire after a period of
inactivity (12 hours by default). **Whenever any command exits 5, log in
again and retry that command once.** If you no longer have the password, ask
the user. People created inside churn (not plain Jellyfin users) sign in with
`--profile <name>`; `churn-cli profiles` lists them. A first sign-in with a PIN
needs `--new-password`, which the user must choose.

## 2. Get something the user asked for

1. **Find it.** Start narrow: `churn-cli search "<title>" --limit 5 --json`
   (add `--year <yyyy>` when the user gave a year or the title is ambiguous,
   and `--movie` or `--show`). Results are best match first and carry `kind`,
   `title`, `year`, `tmdbId` (movies) or `tvdbId` (shows), and `inLibrary`
   (already requested) / `available` (already has files). `matched` says how
   many matched before `--limit`; only widen (a bigger `--limit`, or drop
   `--year`) when the right title is not in the first few.
2. **Check it isn't already there.** If `inLibrary` is true, look it up with
   `churn-cli requested --query "<title>" --json` (or `library --query`) and
   use its id instead of requesting again. If it is already available, tell the
   user it can be watched now.
3. **Request it.** `churn-cli request movie <tmdbId> --json` or
   `churn-cli request show <tvdbId> --json`. The reply's `id` is the Radarr or
   Sonarr id every later command takes. Requesting starts a release search in the background.
4. **Check space.** `churn-cli space --json`: `share.remainingBytes` (null when
   no limit applies) and `disk.freeBytes`. Never pick a release larger than what is left.
5. **List the options, narrow first.** Movies:
   `churn-cli releases movie <radarrId> --wait --quality 1080p --no-cam --max-size {MAX_MOVIE_GB}GB --limit 5 --json`.
   Shows: `churn-cli show <sonarrId> --json` for the seasons, then
   `churn-cli releases show <sonarrId> --season <N> --wait --no-cam --limit 5 --json`
   (add `--episode <M>` for a single episode). `--wait` polls until every indexer
   has answered (90 s by default, `--timeout <s>` to change). If `state` is
   still `searching`, run it again. `--refresh` forces a new search, e.g. when
   results are old or empty. `filters.hidden` counts what the filters removed:
   when nothing is left, widen one step at a time (`--quality 1080p,720p`, then
   drop `--max-size`, asking the user before going over the size limits).
   Other filters: `--source bluray,webdl,webrip` (also `web`, `disc`),
   `--min-seeders <n>`.
6. **Choose one release** (next section), then
   `churn-cli grab movie <radarrId> <releaseId> --json` or
   `churn-cli grab show <sonarrId> --season <N> <releaseId> --json`.
7. **Confirm it started.** `churn-cli progress movie <radarrId> --json` /
   `churn-cli progress show <sonarrId> --json`, or `churn-cli downloads --json`.
   It moves into the library by itself when finished; you don't need to wait.

## 3. Choosing a release

The response groups releases by quality `tier` (0 = 480p, 1 = 720p,
2 = 1080p, 3 = 2160p/4K, 99 = unknown). Within a group the server already
orders them: cinema recordings last, then direct play first, then most
seeders, then smallest. Each release has `title` (the full name), `source`,
`cam`, `sizeBytes`, `seeders`, `playback.rank`, `canGrab`, `rejections`, and
for shows `multiSeason`/`seasonLabel`. `recommended` is often absent.

- **Start from the first release of the group you want**: it is the server's
  best for that quality. Keep it unless a rule below says otherwise.
- **Source** (`source`, `cam`): never pick `cam: true` (`cam`, `telesync`,
  `telecine`: filmed in a cinema, poor picture and sound) or `screener` /
  `workprint`, unless the user explicitly asks for one. If those are the only
  options, the film is probably not out on disc or streaming yet: tell the user
  instead of grabbing. Prefer `bluray`, `webdl` and `webrip`; `remux` is a full
  disc copy and only fine when the user is OK with its size. `unknown` means the
  name doesn't say; read the `title` and prefer a known source when one exists.
- **Quality:** prefer 1080p, then 720p, then 4K, then 480p, then unknown.
  Only pick 4K if the user asked for it or agreed to it.
- **Playback** (`playback.rank`): 0 = plays directly (best), 1 = converts audio
  (fine), 2 = unknown, 3 = converts video while streaming (avoid unless it is
  the only choice; tell the user).
- **Seeders:** more is faster and more reliable. Avoid releases with fewer than
  {LOW_SEEDERS} seeders when a healthier one exists in an acceptable tier
  (`lowSeeders: true` on a group means its best release is under that). Never
  pick 0 seeders.
- **Size:** without the user's OK, don't pick a movie over {MAX_MOVIE_GB} GB,
  a single episode over {MAX_EPISODE_GB} GB, or a season pack over
  {MAX_SEASON_PACK_GB} GB. Never exceed the remaining space. If every
  acceptable option breaks a limit, show the user the 2–3 best and let them choose.
- **Skip** anything with `canGrab: false` or non-empty `rejections`, and
  `multiSeason` packs unless the user wants several seasons.
- If nothing is acceptable, say so and suggest `--refresh` later rather than
  grabbing something bad.

## 4. Other things the user may ask

- "What do I have?" → `library --json` (`--mine` for what they added), `requested --json`.
- "How much space do I have?" → `space --json`; to make room, `space suggestions --json`, then
  `delete requested <service> <id>` only after the user approves each title.
- "What's downloading?" → `downloads --json`. "Is everything OK?" → `status --json`.
- "Stop that download" → `cancel movie <id>` / `cancel episode <id> <season> <episode>`, with approval.

## Exit codes

With `--json`, a failure prints `{{"ok": false, "code", "exit", "message", "next"}}`
to stdout. `next`, when present, is the command to run next.

| exit | code | what to do |
|---|---|---|
{exit_table}
## Command reference
{reference}"#,
        reference = command_reference(),
    )
}

pub fn structured() -> Value {
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "instructions": markdown(),
        "limits": {
            "maxMovieGB": MAX_MOVIE_GB,
            "maxEpisodeGB": MAX_EPISODE_GB,
            "maxSeasonPackGB": MAX_SEASON_PACK_GB,
            "lowSeeders": LOW_SEEDERS,
            "tierPreference": [2, 1, 3, 0, 99],
            "neverPickWithoutAsking": ["cam", "telesync", "telecine", "screener", "workprint"],
            "preferredSources": ["bluray", "webdl", "webrip"],
            "searchLimit": 5,
            "releaseLimit": 5,
        },
        "exitCodes": EXIT_CODES.iter().map(|(code, name, action)| json!({
            "exit": code, "code": name, "action": action,
        })).collect::<Vec<_>>(),
        "commands": COMMANDS.iter().map(|c| json!({
            "name": c.name(),
            "usage": c.usage(),
            "flags": c.flags,
            "summary": c.summary,
            "group": format!("{:?}", c.group).to_lowercase(),
        })).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_brief_lists_every_command() {
        let brief = markdown();
        for command in COMMANDS {
            assert!(
                brief.contains(&format!("`{}", command.usage())),
                "agent-brief is missing {}",
                command.name()
            );
        }
    }

    #[test]
    fn every_command_the_brief_mentions_exists() {
        // Each `churn-cli <words>` in code (inline, a code block, or after a
        // pipe) must resolve to a real command.
        let brief = markdown();
        for (at, _) in brief.match_indices("churn-cli ") {
            let before = brief[..at].chars().next_back();
            if !matches!(before, Some('`' | '\n' | ' ')) {
                continue;
            }
            if before == Some(' ') && !brief[..at].ends_with("| ") {
                continue;
            }
            let words: Vec<String> = brief[at + "churn-cli ".len()..]
                .split(|c: char| c.is_whitespace() || c == '`')
                .take_while(|w| {
                    !w.is_empty()
                        && !w.starts_with('-')
                        && w.chars().all(|c| c.is_ascii_lowercase() || c == '-')
                })
                .map(str::to_string)
                .collect();
            if words.is_empty() {
                continue;
            }
            assert!(
                crate::commands::find(&words).is_some(),
                "agent-brief mentions an unknown command: churn-cli {}",
                words.join(" ")
            );
        }
    }

    #[test]
    fn the_brief_states_every_exit_code() {
        let brief = markdown();
        for (code, _, _) in EXIT_CODES {
            assert!(brief.contains(&format!("| {code} |")));
        }
    }
}
