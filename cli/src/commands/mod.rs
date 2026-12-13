//! The command table. Dispatch, `help` and `agent-brief` all read it, so the
//! brief can never describe a command that does not exist.

pub mod admin;
pub mod auth;
pub mod library;
pub mod media;

use crate::args::Args;
use crate::ctx::Ctx;
use crate::error::{CliError, exit};

pub type Handler = fn(&mut Ctx, &Args) -> Result<(), CliError>;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Group {
    Setup,
    Library,
    Find,
    Download,
    Destructive,
    Admin,
    Meta,
}

impl Group {
    pub const ALL: [Group; 7] = [
        Group::Setup,
        Group::Library,
        Group::Find,
        Group::Download,
        Group::Destructive,
        Group::Admin,
        Group::Meta,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Group::Setup => "Setup and sign-in",
            Group::Library => "Library and space",
            Group::Find => "Find and request",
            Group::Download => "Download options",
            Group::Destructive => "Destructive (need --yes and the user's approval)",
            Group::Admin => "Administrator (need an admin account; changes need --yes)",
            Group::Meta => "This tool",
        }
    }
}

pub struct Command {
    pub words: &'static [&'static str],
    pub args: &'static str,
    pub flags: &'static [&'static str],
    pub summary: &'static str,
    pub group: Group,
    pub run: Handler,
}

impl Command {
    pub fn name(&self) -> String {
        self.words.join(" ")
    }

    pub fn usage(&self) -> String {
        let mut usage = format!("churn-cli {}", self.name());
        if !self.args.is_empty() {
            usage.push(' ');
            usage.push_str(self.args);
        }
        usage
    }
}

macro_rules! cmd {
    ($words:expr, $args:expr, $flags:expr, $group:ident, $run:path, $summary:expr $(,)?) => {
        Command {
            words: $words,
            args: $args,
            flags: $flags,
            summary: $summary,
            group: Group::$group,
            run: $run,
        }
    };
}

/// Filters shared by both `releases` commands; see `media::filter_releases`.
const RELEASE_FLAGS_MOVIE: &[&str] = &[
    "--refresh",
    "--wait",
    "--timeout",
    "--quality",
    "--source",
    "--no-cam",
    "--max-size",
    "--min-seeders",
    "--limit",
    "--all",
];
const RELEASE_FLAGS_SHOW: &[&str] = &[
    "--season",
    "--episode",
    "--refresh",
    "--wait",
    "--timeout",
    "--quality",
    "--source",
    "--no-cam",
    "--max-size",
    "--min-seeders",
    "--limit",
    "--all",
];

pub static COMMANDS: &[Command] = &[
    // Setup
    cmd!(
        &["set-server"],
        "<url>",
        &[],
        Setup,
        auth::set_server,
        "Point churn-cli at a churn dashboard (checks /api/health, then saves it)."
    ),
    cmd!(
        &["server"],
        "",
        &[],
        Setup,
        auth::server,
        "Print the configured server; exit 3 when there is none."
    ),
    cmd!(
        &["login"],
        "<username> [password]",
        &["--password-stdin", "--profile", "--new-password"],
        Setup,
        auth::login,
        "Sign in with a Jellyfin account (or --profile <name> <pin|password>) and cache the session."
    ),
    cmd!(
        &["logout"],
        "",
        &[],
        Setup,
        auth::logout,
        "Sign out and forget the session."
    ),
    cmd!(
        &["whoami"],
        "",
        &[],
        Setup,
        auth::whoami,
        "Show who is signed in; exit 5 when logged out."
    ),
    cmd!(
        &["profiles"],
        "",
        &[],
        Setup,
        auth::profiles,
        "List the people who can sign in with --profile."
    ),
    cmd!(
        &["set-password"],
        "[current] [new]",
        &["--password-stdin"],
        Setup,
        auth::set_password,
        "Change the signed-in profile's password."
    ),
    // Library
    cmd!(
        &["library"],
        "",
        &["--query", "--mine", "--movies", "--shows"],
        Library,
        library::library,
        "List what is in the library (Jellyfin)."
    ),
    cmd!(
        &["requested"],
        "",
        &["--query"],
        Library,
        library::requested,
        "List titles tracked by Radarr/Sonarr, including ones still downloading or missing."
    ),
    cmd!(
        &["continue"],
        "",
        &[],
        Library,
        library::continue_watching,
        "List what you are part way through."
    ),
    cmd!(
        &["space"],
        "",
        &[],
        Library,
        library::space,
        "Show your disk share (used, limit, remaining) and the server's free space."
    ),
    cmd!(
        &["space", "suggestions"],
        "",
        &[],
        Library,
        library::space_suggestions,
        "Titles you could delete to make room, stalest first."
    ),
    cmd!(
        &["downloads"],
        "",
        &[],
        Library,
        library::downloads,
        "List active downloads."
    ),
    cmd!(
        &["status"],
        "",
        &[],
        Library,
        library::status,
        "Check Jellyfin, Sonarr, Radarr and the VPN."
    ),
    cmd!(
        &["stats"],
        "",
        &[],
        Library,
        library::stats,
        "Transfer, disk and storage statistics."
    ),
    // Find
    cmd!(
        &["search"],
        "<query...>",
        &["--movie", "--show", "--year", "--limit"],
        Find,
        media::search,
        "Search for movies and shows to request, best match first (prints tmdb:/tvdb: ids). --limit keeps the top n."
    ),
    cmd!(
        &["request", "movie"],
        "<tmdbId>",
        &["--quality-profile", "--root-folder"],
        Find,
        media::request_movie,
        "Add a movie to Radarr; prints the radarr id the release commands take."
    ),
    cmd!(
        &["request", "show"],
        "<tvdbId>",
        &["--quality-profile", "--root-folder"],
        Find,
        media::request_show,
        "Add a show to Sonarr; prints the sonarr id the release commands take."
    ),
    cmd!(
        &["request", "options"],
        "",
        &[],
        Find,
        media::request_options_cmd,
        "List quality profiles and root folders for requests."
    ),
    cmd!(
        &["movie"],
        "<radarrId|jellyfinId>",
        &["--source"],
        Find,
        media::movie,
        "Show a movie: ids, whether it is in the library, download state."
    ),
    cmd!(
        &["show"],
        "<sonarrId|jellyfinId>",
        &["--source", "--season"],
        Find,
        media::show,
        "Show a series: seasons, or one season's episodes with --season."
    ),
    // Download
    cmd!(
        &["releases", "movie"],
        "<radarrId>",
        RELEASE_FLAGS_MOVIE,
        Download,
        media::releases_movie,
        "List download options for a movie, grouped by quality. --wait polls until the search finishes; --quality/--source/--no-cam/--max-size/--min-seeders/--limit narrow the list (--source here is the release source: bluray, webdl, webrip, remux, ...)."
    ),
    cmd!(
        &["releases", "show"],
        "<sonarrId> --season <N> [--episode <M>]",
        RELEASE_FLAGS_SHOW,
        Download,
        media::releases_show,
        "List download options for a season (or one episode); same filters as releases movie."
    ),
    cmd!(
        &["grab", "movie"],
        "<radarrId> <releaseId>",
        &[],
        Download,
        media::grab_movie,
        "Download one release of a movie."
    ),
    cmd!(
        &["grab", "show"],
        "<sonarrId> --season <N> <releaseId>",
        &["--season"],
        Download,
        media::grab_show,
        "Download one release of a season or episode."
    ),
    cmd!(
        &["progress", "movie"],
        "<radarrId|jellyfinId>",
        &["--source"],
        Download,
        media::progress_movie,
        "Live download progress for a movie."
    ),
    cmd!(
        &["progress", "show"],
        "<sonarrId|jellyfinId>",
        &["--source"],
        Download,
        media::progress_show,
        "Live download progress per episode."
    ),
    // Destructive
    cmd!(
        &["cancel", "movie"],
        "<radarrId|jellyfinId>",
        &["--source", "--yes"],
        Destructive,
        media::cancel_movie,
        "Cancel a movie's active download."
    ),
    cmd!(
        &["cancel", "episode"],
        "<sonarrId|jellyfinId> <season> <episode>",
        &["--source", "--yes"],
        Destructive,
        media::cancel_episode,
        "Cancel an episode's active download."
    ),
    cmd!(
        &["delete", "library"],
        "<jellyfinId>",
        &["--yes"],
        Destructive,
        admin::delete_library,
        "Delete a movie or show from the library, including its files."
    ),
    cmd!(
        &["delete", "requested"],
        "<radarr|sonarr> <id>",
        &["--yes"],
        Destructive,
        admin::delete_requested,
        "Delete a tracked title, its downloads and its files."
    ),
    // Admin
    cmd!(
        &["admin", "profiles"],
        "",
        &[],
        Admin,
        admin::profiles_list,
        "List managed profiles and their initial PINs."
    ),
    cmd!(
        &["admin", "profiles", "create"],
        "<name>",
        &["--yes"],
        Admin,
        admin::profiles_create,
        "Create a person; prints the PIN they first sign in with."
    ),
    cmd!(
        &["admin", "profiles", "reset-pin"],
        "<profileId>",
        &["--yes"],
        Admin,
        admin::profiles_reset_pin,
        "Reset a person's password to a new PIN."
    ),
    cmd!(
        &["admin", "profiles", "delete"],
        "<profileId>",
        &["--yes"],
        Admin,
        admin::profiles_delete,
        "Delete a person and their Jellyfin user."
    ),
    cmd!(
        &["admin", "space"],
        "",
        &[],
        Admin,
        admin::space_admin,
        "Everyone's disk share."
    ),
    cmd!(
        &["admin", "space", "enable"],
        "",
        &["--yes"],
        Admin,
        admin::space_enable,
        "Enforce disk shares."
    ),
    cmd!(
        &["admin", "space", "disable"],
        "",
        &["--yes"],
        Admin,
        admin::space_disable,
        "Stop enforcing disk shares."
    ),
    cmd!(
        &["admin", "space", "limit"],
        "<profileId> <size|equal>",
        &["--yes"],
        Admin,
        admin::space_limit,
        "Set a person's disk limit (e.g. 500GB), or `equal` for the default."
    ),
    // Meta
    cmd!(
        &["agent-brief"],
        "",
        &["--format"],
        Meta,
        crate::brief::command,
        "Print instructions for an AI agent operating churn-cli for the user."
    ),
    cmd!(
        &["help"],
        "[command]",
        &[],
        Meta,
        crate::help_command,
        "Show help."
    ),
];

/// The command whose words are the longest prefix of `positionals`.
pub fn find(positionals: &[String]) -> Option<&'static Command> {
    COMMANDS
        .iter()
        .filter(|c| {
            c.words.len() <= positionals.len()
                && c.words.iter().zip(positionals).all(|(w, p)| w == p)
        })
        .max_by_key(|c| c.words.len())
}

/// Refuse a destructive action unless `--yes` was passed.
pub fn confirm(_ctx: &Ctx, args: &Args, action: &str) -> Result<(), CliError> {
    if args.has("--yes") {
        return Ok(());
    }
    let rerun: Vec<String> = std::env::args().skip(1).map(|a| shell_quote(&a)).collect();
    Err(CliError::new(
        exit::USAGE,
        "confirmation_required",
        format!("This would {action}. Nothing was changed. Get the user's approval, then re-run with --yes."),
    )
    .next(format!("churn-cli {} --yes", rerun.join(" "))))
}

fn shell_quote(arg: &str) -> String {
    if !arg.is_empty()
        && arg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:=@".contains(c))
    {
        arg.to_string()
    } else {
        format!("'{}'", arg.replace('\'', "'\\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn finds_the_longest_match() {
        assert_eq!(
            find(&words("admin space limit p1 5GB")).unwrap().name(),
            "admin space limit"
        );
        assert_eq!(find(&words("admin space")).unwrap().name(), "admin space");
        assert_eq!(find(&words("space")).unwrap().name(), "space");
        assert_eq!(
            find(&words("releases movie 3")).unwrap().name(),
            "releases movie"
        );
        assert!(find(&words("releases")).is_none());
        assert!(find(&words("nope")).is_none());
    }

    #[test]
    fn command_names_are_unique() {
        let mut names: Vec<String> = COMMANDS.iter().map(Command::name).collect();
        names.sort();
        let before = names.len();
        names.dedup();
        assert_eq!(before, names.len());
    }

    #[test]
    fn destructive_and_admin_changes_accept_yes() {
        for command in COMMANDS {
            if command.group == Group::Destructive {
                assert!(
                    command.flags.contains(&"--yes"),
                    "{} lacks --yes",
                    command.name()
                );
            }
        }
    }

    #[test]
    fn quotes_shell_arguments() {
        assert_eq!(shell_quote("abc"), "abc");
        assert_eq!(shell_quote("a b"), "'a b'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
    }
}
