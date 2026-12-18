//! churn — interactive installer for the torrent/media stack.
//!
//! Pick which machines' roles to set up; the questions each stack needs are
//! collected once and shared, so selecting both `server` and `torrent` asks for
//! the media path a single time.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Read};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use cliclack::{
    confirm, input, intro, log, multiselect, note, outro, outro_cancel, outro_note, password,
    spinner,
};

use churn::assets;
use churn::envfile;
use churn::funnel;
use churn::gpu;
use churn::jellyfin::{self, Credentials, Jellyfin};
use churn::live::LiveLog;
use churn::migrate;
use churn::ports::{self, Port};
use churn::question;
use churn::question::{Question, Section};
use churn::stack::{
    self, Answers, DASHBOARD_IMAGE_ENV, DASHBOARD_IMAGE_REPO, DASHBOARD_SERVICE, Stack,
};
use churn::system;
use churn::update;
use churn::vpn::VpnProvider;

const HELP: &str = "\
churn — installer for the torrent/media stack

Must be run as root (for example: sudo churn). If Docker is missing, churn
offers to install it for the detected Linux distribution. After writing each
stack's .env, it starts the stack with docker compose up -d and completes Jellyfin
first-run setup, writing a generated API key to server/.env. Use `churn uninstall`
to stop/remove the containers and delete generated config without touching the
media and download directories.

USAGE:
    churn [OPTIONS]
    churn show [--stacks <LIST>] [--json]
    churn update [OPTIONS]
    churn uninstall [--stacks <LIST>] [--dry-run] [-y]
    churn migrate [--to <PATH>] [OPTIONS]
    churn verify-vpn [--dir <PATH>] [--env-file <PATH>] [--config <PATH|->]
    churn llm-install [--stacks <LIST>] [--format <md|json>] [--write <PATH>]
    churn funnel [off|status]

COMMANDS:
    show              print the URLs for the installed services; does not need
                      root and does not start or change anything
    update            update the churn binary, the server dashboard and the
                      installed stacks to the latest release; see update options
                      below
    uninstall         stop and remove the stack containers, then delete their
                      generated config, cache and .env files; media and
                      downloads are kept. Stacks that were never installed are
                      skipped
    migrate           copy a storage directory to a new host path, verify the
                      copy, rewrite both .env files and restart the stacks; the
                      old copy is kept unless --move is given. Moves the media
                      library by default; pass --download for the download
                      directory
    verify-vpn        validate the torrent stack's VPN isolation from
                      `docker compose config`; needs no root and starts nothing.
                      Exits non-zero when any service could leave the tunnel
    llm-install       print a self-contained prompt that teaches an LLM to
                      interview the user and then run a --non-interactive
                      install on this machine; writes and changes nothing
    funnel            serve the dashboard over Tailscale Funnel at
                      https://<tailscale-dns-name>:8443, set the passkey origin
                      and restart the dashboard; `funnel off` removes the public
                      endpoint and `funnel status` prints what is configured

OPTIONS:
    --stacks <LIST>   comma separated: server,torrent (skips the menu; with
                      uninstall, show, update or migrate, limits what is
                      handled)
    --tailscale-funnel
                      enable Tailscale Funnel during install instead of
                      prompting (default No); requires the server stack
    --dry-run         show the plan; write, remove, copy and start nothing
    -y, --yes         skip the final confirmation
    --json            print one JSON object instead of human text (install,
                      show and llm-install)
    -h, --help        show this help

NON-INTERACTIVE OPTIONS:
    --non-interactive
                      answer every question from flags, --answers, the
                      environment or the existing .env; never prompts, so it
                      works without a terminal. Requires --stacks, implies -y,
                      and exits 2 naming the keys it still needs before writing
                      anything. CHURN_NON_INTERACTIVE=1 has the same effect
    --answers <PATH|->
                      read answers in .env syntax from PATH, or '-' for stdin.
                      The file holds secrets: it must not be readable by group
                      or other (chmod 600)
    --download-dir <PATH>
                      DOWNLOAD_DIR answer (where in-progress downloads live)
    --media-dir <PATH>
                      MEDIA_DIR answer (the library Jellyfin indexes)
    --vpn-provider <ID>
                      VPN_SERVICE_PROVIDER answer; one of mullvad, ivpn,
                      protonvpn, nordvpn, surfshark, private internet access
    --vpn-location <NAME>
                      VPN_LOCATION answer, in the provider's own spelling
    --install-docker  install Docker when it is missing instead of failing;
                      never happens implicitly in a non-interactive run

MIGRATE OPTIONS:
    --to <PATH>       destination directory; prompted when omitted
    --media           move MEDIA_DIR, the finished library (default)
    --download        move DOWNLOAD_DIR, where downloads are in progress
    --move            delete the old copy after the new one is verified and the
                      stacks restart (alias: --delete-old)
    --keep-old        keep the old copy (default; alias: --copy)
    --allow-network-fs
                      allow a network filesystem as the destination, which is
                      unsafe for SQLite and interactive media use

VERIFY-VPN OPTIONS:
    --dir <PATH>      torrent stack directory (default: ./torrent in a checkout,
                      otherwise the installed stack root)
    --env-file <PATH>
                      validate against this env file instead of the stack's
                      generated .env (the release gate uses a fixture)
    --config <PATH|->
                      validate an already rendered `docker compose config
                      --format json` instead of rendering it here; '-' reads
                      stdin. This lets the release gate check many variant
                      compose files through the same rules.

UPDATE OPTIONS:
    --check           print installed and latest versions; change nothing
    --to <VERSION>    update to a specific X.Y.Z instead of the latest release
    --image <REF>     override the dashboard image reference (development)
    --binary-only     update the churn binary only; leaves the dashboard and
                      the installed stacks untouched
    --dashboard-only  skip the churn binary; still updates the dashboard image
                      and reconciles the installed stacks (used internally by
                      the re-exec after a binary update)
    --force           re-download/re-pull even when already up to date";

#[derive(Debug, Default)]
struct Args {
    show: bool,
    update: bool,
    check: bool,
    stacks: Option<Vec<Stack>>,
    to: Option<String>,
    image: Option<String>,
    binary_only: bool,
    dashboard_only: bool,
    force: bool,
    uninstall: bool,
    migrate: bool,
    migrate_target: Option<migrate::StorageTarget>,
    verify_vpn: bool,
    dir: Option<String>,
    env_file: Option<String>,
    config: Option<String>,
    move_old: bool,
    keep_old: bool,
    allow_network_fs: bool,
    dry_run: bool,
    yes: bool,
    non_interactive: bool,
    answers: Option<String>,
    install_docker: bool,
    download_dir: Option<String>,
    media_dir: Option<String>,
    vpn_provider: Option<String>,
    vpn_location: Option<String>,
    json: bool,
    format: Option<String>,
    write: Option<String>,
    llm_install: bool,
    funnel: Option<FunnelAction>,
    tailscale_funnel: bool,
    help: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FunnelAction {
    Enable,
    Disable,
    Status,
}

impl Args {
    /// Whether this run may never open a prompt.
    ///
    /// `CHURN_NON_INTERACTIVE=1` is honoured so a script can export it once
    /// instead of repeating the flag, which is what an agent's shell wrapper
    /// tends to do.
    fn non_interactive(&self) -> bool {
        self.non_interactive || env_flag("CHURN_NON_INTERACTIVE")
    }
}

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .map(|value| {
            let value = value.trim().to_ascii_lowercase();
            matches!(value.as_str(), "1" | "true" | "yes" | "on")
        })
        .unwrap_or(false)
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args::default();
    let mut raw = std::env::args().skip(1).peekable();
    while let Some(arg) = raw.next() {
        match arg.as_str() {
            "--stacks" | "-s" => {
                let value = raw.next().ok_or("--stacks needs a value")?;
                args.stacks = Some(parse_stack_list(&value)?);
            }
            "show" => args.show = true,
            "update" => args.update = true,
            "uninstall" => args.uninstall = true,
            "migrate" => args.migrate = true,
            "--media" => args.migrate_target = Some(migrate::StorageTarget::Media),
            "--download" => args.migrate_target = Some(migrate::StorageTarget::Download),
            "verify-vpn" => args.verify_vpn = true,
            "--dir" => {
                let value = raw.next().ok_or("--dir needs a path")?;
                args.dir = Some(value);
            }
            "--env-file" => {
                let value = raw.next().ok_or("--env-file needs a path")?;
                args.env_file = Some(value);
            }
            "--config" => {
                let value = raw.next().ok_or("--config needs a path or '-'")?;
                args.config = Some(value);
            }
            "--check" => args.check = true,
            "--to" => {
                let value = raw.next().ok_or("--to needs a path or version")?;
                args.to = Some(value);
            }
            "--image" => {
                let value = raw.next().ok_or("--image needs a reference")?;
                args.image = Some(value);
            }
            "--binary-only" => args.binary_only = true,
            "--dashboard-only" => args.dashboard_only = true,
            "--force" => args.force = true,
            "--move" | "--delete-old" => args.move_old = true,
            "--keep-old" | "--copy" => args.keep_old = true,
            "--allow-network-fs" => args.allow_network_fs = true,
            "--dry-run" => args.dry_run = true,
            "-y" | "--yes" => args.yes = true,
            "--non-interactive" => args.non_interactive = true,
            "--install-docker" => args.install_docker = true,
            "--json" => args.json = true,
            "llm-install" => args.llm_install = true,
            "funnel" => {
                // The action is decided before consuming the sub-command, so
                // the `peek` borrow has ended by the time `raw.next()` runs.
                let action = match raw.peek().map(String::as_str) {
                    Some("off") => FunnelAction::Disable,
                    Some("status") => FunnelAction::Status,
                    _ => FunnelAction::Enable,
                };
                if !matches!(action, FunnelAction::Enable) {
                    raw.next();
                }
                args.funnel = Some(action);
            }
            "--tailscale-funnel" => args.tailscale_funnel = true,
            "--answers" => {
                let value = raw.next().ok_or("--answers needs a path or '-'")?;
                args.answers = Some(value);
            }
            "--download-dir" => {
                let value = raw.next().ok_or("--download-dir needs a path")?;
                args.download_dir = Some(value);
            }
            "--media-dir" => {
                let value = raw.next().ok_or("--media-dir needs a path")?;
                args.media_dir = Some(value);
            }
            "--vpn-provider" => {
                let value = raw.next().ok_or("--vpn-provider needs an id")?;
                args.vpn_provider = Some(value);
            }
            "--vpn-location" => {
                let value = raw.next().ok_or("--vpn-location needs a name")?;
                args.vpn_location = Some(value);
            }
            "--format" => {
                let value = raw.next().ok_or("--format needs md or json")?;
                args.format = Some(value);
            }
            "--write" => {
                let value = raw.next().ok_or("--write needs a path")?;
                args.write = Some(value);
            }
            "-h" | "--help" => args.help = true,
            other if other.starts_with("--stacks=") => {
                args.stacks = Some(parse_stack_list(&other["--stacks=".len()..])?);
            }
            other if other.starts_with("--to=") => {
                args.to = Some(other["--to=".len()..].to_string());
            }
            other if other.starts_with("--dir=") => {
                args.dir = Some(other["--dir=".len()..].to_string());
            }
            other if other.starts_with("--env-file=") => {
                args.env_file = Some(other["--env-file=".len()..].to_string());
            }
            other if other.starts_with("--config=") => {
                args.config = Some(other["--config=".len()..].to_string());
            }
            other if other.starts_with("--image=") => {
                args.image = Some(other["--image=".len()..].to_string());
            }
            other if other.starts_with("--answers=") => {
                args.answers = Some(other["--answers=".len()..].to_string());
            }
            other if other.starts_with("--download-dir=") => {
                args.download_dir = Some(other["--download-dir=".len()..].to_string());
            }
            other if other.starts_with("--media-dir=") => {
                args.media_dir = Some(other["--media-dir=".len()..].to_string());
            }
            other if other.starts_with("--vpn-provider=") => {
                args.vpn_provider = Some(other["--vpn-provider=".len()..].to_string());
            }
            other if other.starts_with("--vpn-location=") => {
                args.vpn_location = Some(other["--vpn-location=".len()..].to_string());
            }
            other if other.starts_with("--format=") => {
                args.format = Some(other["--format=".len()..].to_string());
            }
            other if other.starts_with("--write=") => {
                args.write = Some(other["--write=".len()..].to_string());
            }
            // Uninstall used to be a flag. Name the new form instead of letting
            // the generic "unknown option" message hide it.
            "--uninstall" => {
                return Err("uninstall is a command: run 'churn uninstall'".to_string());
            }
            other => return Err(format!("unknown option {other:?}")),
        }
    }
    validate_args(&args)?;
    Ok(args)
}

fn validate_args(args: &Args) -> Result<(), String> {
    let commands = [
        args.show,
        args.update,
        args.uninstall,
        args.migrate,
        args.verify_vpn,
        args.llm_install,
        args.funnel.is_some(),
    ]
    .into_iter()
    .filter(|chosen| *chosen)
    .count();
    if commands > 1 {
        return Err(
            "'show', 'update', 'uninstall', 'migrate', 'verify-vpn', 'llm-install' and 'funnel' cannot be combined"
                .to_string(),
        );
    }

    if args.tailscale_funnel
        && (args.show
            || args.update
            || args.uninstall
            || args.migrate
            || args.verify_vpn
            || args.llm_install
            || args.funnel.is_some())
    {
        return Err(
            "--tailscale-funnel is an install option and cannot be combined with a command"
                .to_string(),
        );
    }
    if args.funnel.is_some() && args.dry_run {
        return Err("--dry-run cannot be combined with the 'funnel' command".to_string());
    }
    if args.funnel.is_some() && args.non_interactive() {
        return Err("--non-interactive cannot be combined with the 'funnel' command".to_string());
    }
    if args.funnel.is_some() && args.json {
        return Err("--json is not supported by the 'funnel' command".to_string());
    }

    let answers_option = args.answers.is_some()
        || args.download_dir.is_some()
        || args.media_dir.is_some()
        || args.vpn_provider.is_some()
        || args.vpn_location.is_some()
        || args.install_docker;
    let non_interactive = args.non_interactive();
    if answers_option && !non_interactive {
        return Err(
            "--answers, --download-dir, --media-dir, --vpn-provider, --vpn-location and --install-docker require --non-interactive"
                .to_string(),
        );
    }
    if non_interactive && args.llm_install {
        return Err("--non-interactive cannot be combined with 'llm-install'".to_string());
    }
    if non_interactive && args.stacks.is_none() && !args.uninstall && !args.update && !args.migrate
    {
        // A non-interactive install has no menu to fall back on; update and
        // migrate discover what is installed instead of asking.
        return Err("--non-interactive requires --stacks <LIST>".to_string());
    }
    if args.tailscale_funnel
        && let Some(stacks) = &args.stacks
        && !stacks.contains(&Stack::Server)
    {
        return Err("--tailscale-funnel requires the server stack".to_string());
    }
    if (args.format.is_some() || args.write.is_some()) && !args.llm_install {
        return Err("--format and --write require the 'llm-install' command".to_string());
    }
    if let Some(format) = &args.format
        && !matches!(format.as_str(), "md" | "json")
    {
        return Err(format!("unknown --format {format:?} — expected md or json"));
    }
    let verify_option = args.dir.is_some() || args.env_file.is_some() || args.config.is_some();
    if verify_option && !args.verify_vpn {
        return Err("--dir, --env-file and --config require the 'verify-vpn' command".to_string());
    }
    if args.config.is_some() && (args.dir.is_some() || args.env_file.is_some()) {
        return Err("--config cannot be combined with --dir or --env-file".to_string());
    }

    let update_option =
        args.check || args.image.is_some() || args.binary_only || args.dashboard_only || args.force;
    if !args.update && update_option {
        return Err("update options require the 'update' command".to_string());
    }
    if args.to.is_some() && !args.update && !args.migrate {
        return Err("--to requires the 'update' or 'migrate' command".to_string());
    }
    if (args.move_old || args.keep_old || args.allow_network_fs || args.migrate_target.is_some())
        && !args.migrate
    {
        return Err("migrate options require the 'migrate' command".to_string());
    }
    if args.move_old && args.keep_old {
        return Err("--move and --keep-old are mutually exclusive".to_string());
    }

    if args.update && args.binary_only && args.dashboard_only {
        return Err("--binary-only and --dashboard-only are mutually exclusive".to_string());
    }
    Ok(())
}

fn parse_stack_list(value: &str) -> Result<Vec<Stack>, String> {
    let mut chosen = Vec::new();
    for token in value.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        let stack = Stack::ALL
            .into_iter()
            .find(|stack| stack.key().eq_ignore_ascii_case(token))
            .ok_or_else(|| {
                format!(
                    "unknown stack {token:?} — expected one of: {}",
                    Stack::ALL.map(Stack::key).join(", ")
                )
            })?;
        if !chosen.contains(&stack) {
            chosen.push(stack);
        }
    }
    if chosen.is_empty() {
        return Err("no stacks selected".to_string());
    }
    Ok(chosen)
}

// ---------------------------------------------------------------- orchestrator
fn choose_stacks(args: &Args) -> io::Result<Vec<Stack>> {
    let chose = if let Some(explicit) = &args.stacks {
        explicit.clone()
    } else {
        let mut prompt = multiselect::<Stack>("Which installers should this machine run?");
        for stack in Stack::ALL {
            prompt = prompt.item(stack, stack.key(), stack.description());
        }
        prompt.interact()?
    };
    // Always start `server` before `torrent`: prowlarr-init wires Sonarr/Radarr
    // and needs their API keys, which the server stack writes on startup.
    Ok(stack::start_order(chose))
}

/// Answers a previous run wrote, plus the host ports this installation owns.
///
/// Values come from *any* stack's existing `.env`: a torrent-only rerun should
/// reuse the media path the server installer already chose on this machine.
fn stored_answers(existing_ports: &HashMap<Port, u16>) -> Answers {
    let mut defaults: Answers = HashMap::new();
    for stack in Stack::ALL {
        for (question, value) in stack.stored_answers() {
            // Prefer the stack that owns a port; the other stack's copy can be
            // stale after a partial install.
            if let Question::Port(port) = question
                && port.stack() != stack
            {
                continue;
            }
            defaults.entry(question).or_insert(value);
        }
    }
    // An older .env may predate configurable ports. The running containers
    // still know which host ports this installation already owns, so reuse
    // those instead of treating our own listeners as port conflicts.
    for (port, number) in existing_ports {
        defaults
            .entry(Question::Port(*port))
            .or_insert_with(|| number.to_string());
    }
    defaults
}

/// `.env` keys a non-interactive run accepts from the environment.
///
/// The same keys the answers file uses, plus the Jellyfin admin pair, so an
/// agent can export them instead of writing a file when that is safer.
/// Every key a non-interactive caller may supply, in environment or `--answers`
/// form. The port keys are accepted for callers that genuinely need a fixed
/// port; churn picks them itself when they are absent.
const ANSWER_ENV_KEYS: [&str; 17] = [
    "DOWNLOAD_DIR",
    "MEDIA_DIR",
    "VPN_SERVICE_PROVIDER",
    "VPN_LOCATION",
    "WIREGUARD_PRIVATE_KEY",
    "WIREGUARD_ADDRESSES",
    "OPENVPN_USER",
    "OPENVPN_PASSWORD",
    "JELLYFIN_PORT",
    "SONARR_PORT",
    "RADARR_PORT",
    "DASHBOARD_PORT",
    "QBITTORRENT_PORT",
    "PROWLARR_PORT",
    "VPN_STATUS_PORT",
    // Not stack questions, but they come from the same file and the scripted
    // Jellyfin setup reads them. Keeping them here means one loader, one
    // permission check, and no second parsing path for secrets.
    "JELLYFIN_ADMIN_USER",
    "JELLYFIN_ADMIN_PASSWORD",
];

/// Merge the three ways a script supplies answers: environment, `--answers`
/// file, then flags. Later wins, so a flag always overrides the file.
fn supplied_answers(args: &Args) -> io::Result<HashMap<String, String>> {
    let mut supplied: HashMap<String, String> = HashMap::new();
    for key in ANSWER_ENV_KEYS {
        if let Ok(value) = std::env::var(key)
            && !value.trim().is_empty()
        {
            supplied.insert(key.to_string(), value.trim().to_string());
        }
    }

    if let Some(path) = &args.answers {
        let contents = if path == "-" {
            let mut body = String::new();
            io::stdin().read_to_string(&mut body)?;
            body
        } else {
            let path = std::path::absolute(path)?;
            // The file holds VPN credentials: refuse one the whole machine can
            // read, because that would defeat the point of keeping secrets out
            // of argv.
            let mode = fs::metadata(&path)?.permissions().mode();
            if mode & 0o077 != 0 {
                return Err(io::Error::other(format!(
                    "--answers {} is readable by other users (mode {:04o}); run chmod 600 on it first",
                    path.display(),
                    mode & 0o7777
                )));
            }
            fs::read_to_string(&path)?
        };
        for (key, value) in envfile::parse(&contents) {
            supplied.insert(key, value);
        }
    }

    let flags = [
        ("DOWNLOAD_DIR", &args.download_dir),
        ("MEDIA_DIR", &args.media_dir),
        ("VPN_SERVICE_PROVIDER", &args.vpn_provider),
        ("VPN_LOCATION", &args.vpn_location),
    ];
    for (key, value) in flags {
        if let Some(value) = value {
            supplied.insert(key.to_string(), value.clone());
        }
    }
    Ok(supplied)
}

/// Resolve a scripted install's answers, or explain what is missing.
/// The resolved answers, plus everything the caller supplied.
///
/// The supplied map is returned as well because the Jellyfin admin pair lives
/// outside `Answers`: it is not a stack question, but a scripted install has to
/// read it from the same file it read the stack answers from.
/// Resolve every answer without prompting, from the stored installation and the
/// values the caller supplied.
fn resolve_answers(
    existing_ports: &HashMap<Port, u16>,
    supplied: &HashMap<String, String>,
) -> Result<Answers, churn::answers::Unresolved> {
    let stored = stored_answers(existing_ports);
    churn::answers::resolve(&stored, supplied)
}

/// A Jellyfin admin value for a scripted install, in precedence order: the
/// answers file or a flag, then the environment, then an existing `.env`.
fn admin_answer(
    supplied: &HashMap<String, String>,
    env: &envfile::EnvMap,
    key: &str,
) -> Option<String> {
    supplied
        .get(key)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            std::env::var(key)
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        })
        .or_else(|| {
            env.get(key)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        })
}

/// Ask the wizard, or — with `--non-interactive` — never open a prompt.
fn ask_questions(
    questions: &[Question],
    assume_yes: bool,
    existing_ports: &HashMap<Port, u16>,
) -> std::io::Result<HashMap<Question, String>> {
    let defaults = stored_answers(existing_ports);
    let stored = |question: &Question| defaults.get(question).map(String::as_str);
    let mut answers = Answers::new();
    let mut assigned_ports = Vec::new();
    let mut current = None;
    for question in questions {
        let section = question.section();
        if current != Some(section) {
            // Before the provider prompt the stored value is the only hint.
            let provider = Question::provider_from(
                answered_provider(&answers).or_else(|| stored(&Question::VpnProvider)),
            );
            explain(section, provider);
            current = Some(section);
        }
        if *question == Question::VpnProvider {
            let chosen = question.ask(stored(question), None)?;
            let provider = Question::provider_from(Some(&chosen));
            explain_vpn_credentials(provider)?;
            // A provider switch invalidates the previous protocol's answers:
            // keeping a ProtonVPN key while switching to PIA would write a
            // credential the tunnel never reads.
            answers.retain(|key, _| key.applies_to(provider));
            answers.insert(*question, provider.gluetun_id().to_string());
            continue;
        }
        let provider = Question::provider_from(answered_provider(&answers));
        if !question.applies_to(provider) {
            continue;
        }
        storage_hint(*question);
        if let Question::Port(port) = question {
            let value = resolve_port(
                *question,
                *port,
                stored(question),
                &assigned_ports,
                assume_yes,
            )?;
            assigned_ports.push(value);
            answers.insert(*question, value.to_string());
            continue;
        }
        let mut default = stored(question)
            .map(str::to_string)
            .or_else(|| media_default(*question, &answers));
        // The two storage answers only make sense together, so the pair is
        // validated at the second prompt and re-asked in place rather than
        // failing the whole run after every other question was answered.
        if *question == Question::MediaDir
            && let Some(download) = answers.get(&Question::DownloadDir)
        {
            loop {
                let media = question.ask(default.as_deref(), answered_provider(&answers))?;
                match question::validate_storage_paths(download, &media) {
                    Ok(()) => {
                        answers.insert(*question, media);
                        break;
                    }
                    Err(message) => {
                        log::error(message)?;
                        default = Some(media);
                    }
                }
            }
            continue;
        }
        if *question == Question::VpnLocation && assume_yes {
            // `-y` never opens the picker: keep the stored choice when it is
            // valid for the provider, otherwise fall back to its default.
            let provider = Question::provider_from(answered_provider(&answers));
            let location = default
                .as_deref()
                .filter(|value| provider.validate_location(value).is_ok())
                .map(str::to_string)
                .or_else(|| provider.default_location().map(str::to_string))
                .unwrap_or_else(|| "Netherlands".to_string());
            answers.insert(*question, location);
            continue;
        }
        if *question == Question::OpenvpnPassword
            && assume_yes
            && let Some(value) = stored(question)
        {
            // Reuse a stored password even though it is never offered as a
            // prompt default: `-y` must not stop on a secret it already has.
            answers.insert(*question, value.to_string());
            continue;
        }
        answers.insert(
            *question,
            question.ask(default.as_deref(), answered_provider(&answers))?,
        );
    }
    ensure_storage_paths(&answers)?;
    if let Some(provider) = answered_provider(&answers).and_then(VpnProvider::from_gluetun_id) {
        ensure_credentials(provider, &answers)?;
    }
    Ok(answers)
}

/// Refuse to continue without the credentials this provider's protocol needs.
///
/// Gluetun accepts an empty key at start-up and only fails the handshake later,
/// which looks like a broken VPN rather than a missing answer, so the check is
/// here where the fix is obvious.
fn ensure_credentials(provider: VpnProvider, answers: &Answers) -> io::Result<()> {
    let missing = provider.missing_credentials(|key| {
        Question::from_env_key(key).and_then(|question| answers.get(&question).cloned())
    });
    if missing.is_empty() {
        return Ok(());
    }
    let names = missing
        .iter()
        .map(|key| describe_env_key(key))
        .collect::<Vec<_>>()
        .join(", ");
    Err(io::Error::other(format!(
        "{} over {} still needs: {names}.\n\
         Run churn interactively once to enter them, or add the keys to\n\
         torrent/.env and rerun.",
        provider.label(),
        provider.protocol().label()
    )))
}

/// The provider the user has answered so far, if any.
fn answered_provider(answers: &Answers) -> Option<&str> {
    answers
        .get(&Question::VpnProvider)
        .map(String::as_str)
        .filter(|value| !value.is_empty())
}

/// Default for the media prompt: the download answer the user just gave.
fn media_default(question: Question, answers: &Answers) -> Option<String> {
    if question != Question::MediaDir {
        return None;
    }
    answers.get(&Question::DownloadDir).map(|download| {
        format!(
            "{}/{}",
            question::normalize_path(download),
            stack::MEDIA_SUBDIR
        )
    })
}

/// Reject a download directory that Jellyfin would index.
///
/// Runs before anything is created or written so a bad pair costs nothing.
fn ensure_storage_paths(answers: &Answers) -> io::Result<()> {
    let (Some(download), Some(media)) = (
        answers.get(&Question::DownloadDir),
        answers.get(&Question::MediaDir),
    ) else {
        return Ok(());
    };
    question::validate_storage_paths(download, media)
        .map_err(|message| io::Error::new(io::ErrorKind::InvalidInput, message))
}

/// Reuse a stored port, silently take a free default, or ask only when the
/// default is taken or already assigned to another churn service.
fn resolve_port(
    question: Question,
    port: Port,
    stored: Option<&str>,
    assigned: &[u16],
    assume_yes: bool,
) -> io::Result<u16> {
    if let Some(value) = stored.and_then(|value| ports::validate_port(value).ok()) {
        if !assigned.contains(&value) {
            return Ok(value);
        }
        log::warning(format!(
            "Port {value} is stored for more than one service; picking a new {} port.",
            port.label().to_ascii_lowercase()
        ))?;
    }

    let default = port.default_port();
    if !assigned.contains(&default) && port.is_free(default) {
        return Ok(default);
    }

    // Keep away from every other default, even if that service has not been
    // processed yet and may itself move later.
    let mut reserved = assigned.to_vec();
    reserved.extend(
        Port::ALL
            .iter()
            .filter(|other| **other != port)
            .map(|other| other.default_port()),
    );
    let suggested = ports::nearest_free(default, &reserved, port);

    if assume_yes {
        log::warning(format!(
            "Port {default} is unavailable; using {suggested} for the {}.",
            port.label().to_ascii_lowercase()
        ))?;
        return Ok(suggested);
    }

    log::warning(format!(
        "Port {default} is already in use; suggesting {suggested}."
    ))?;
    question
        .ask_port(port, suggested, &reserved)?
        .parse()
        .map_err(|_| io::Error::other("internal error: invalid port answer"))
}

fn explain(section: Section, _provider: VpnProvider) {
    match section {
        Section::Vpn => {
            // Deliberately provider-neutral: this note prints *before* the
            // picker, so naming a provider here would be wrong for everyone
            // who chooses differently. The credential instructions come from
            // `explain_vpn_credentials` once the choice is known.
            let _ = note(
                "Where to get these",
                "All traffic goes through Gluetun, which supports these providers\n\
                 natively. churn asks for the credentials Gluetun needs and writes\n\
                 them only to torrent/.env, which is gitignored.\n\n\
                 WireGuard is used wherever the provider supports it: it is\n\
                 markedly faster than OpenVPN, which matters for torrenting.\n\
                 Private Internet Access is the one exception — Gluetun has no\n\
                 native WireGuard support for it, so it uses OpenVPN.",
            );
        }
        Section::Storage => {
            let _ = note(
                "Storage layout",
                "Two locations keep streaming smooth: downloads happen on fast\n\
                 local disk, then the finished files live on your media drive.\n\n\
                 They are mounted at /data and /data/media in every container, so\n\
                 Jellyfin, Sonarr, Radarr and qBittorrent agree on paths no\n\
                 matter where they run.\n\n\
                 Paths: Tab completes, ↑/↓ choose, Enter submits.",
            );
        }
    }
}

/// Provider-specific credential instructions, printed after the picker.
///
/// This is the "where do I click" half of the VPN setup, and it is the part
/// that actually differs per provider, so it cannot live in the section note.
fn explain_vpn_credentials(provider: VpnProvider) -> io::Result<()> {
    let _ = note(
        format!("{} · {}", provider.label(), provider.protocol().label()),
        format!(
            "{}\n\n\
             Prompts that follow: {}.\n\
             The location list is embedded, so it works offline and only offers\n\
             servers Gluetun actually knows about.",
            provider.help(),
            provider
                .required_env()
                .iter()
                .map(|key| describe_env_key(key))
                .collect::<Vec<_>>()
                .join(", ")
        ),
    );
    Ok(())
}

/// Human name for a credential key, used in the note above the prompts.
fn describe_env_key(key: &str) -> &'static str {
    match key {
        "WIREGUARD_PRIVATE_KEY" => "WireGuard private key",
        "WIREGUARD_ADDRESSES" => "WireGuard interface address",
        "OPENVPN_USER" => "OpenVPN username",
        "OPENVPN_PASSWORD" => "OpenVPN password",
        _ => "credential",
    }
}

/// A short hint printed immediately above the question it explains.
///
/// Section-wide notes are too far away from the second prompt to be useful:
/// the recommendation has to be adjacent to the path being typed.
fn storage_hint(question: Question) {
    let hint = match question {
        Question::DownloadDir => {
            "Recommended on an SSD or fast local disk — downloads are written and\n\
             re-read while seeding, so a slow drive stutters playback."
        }
        Question::MediaDir => {
            "Recommended on a large hard drive or a NAS — this is the library\n\
             Jellyfin streams from, so space matters more than speed."
        }
        _ => return,
    };
    let _ = log::info(hint);
}

/// Create the storage directories that do not exist yet.
///
/// Only missing paths are created, one confirmation each, so the user knows
/// exactly what churn is about to make. Ownership is never changed: an existing
/// library belongs to whoever already wrote it.
fn ensure_directories(answers: &Answers, assume_yes: bool, dry_run: bool) -> io::Result<()> {
    let download = answers
        .get(&Question::DownloadDir)
        .map(|value| PathBuf::from(question::normalize_path(value)));
    let media = answers
        .get(&Question::MediaDir)
        .map(|value| PathBuf::from(question::normalize_path(value)));

    if let Some(path) = &download {
        create_if_missing(path, assume_yes, dry_run)?;
    }
    if let Some(path) = &media {
        if Some(path) != download.as_ref() {
            create_if_missing(path, assume_yes, dry_run)?;
        }
        for name in ["movies", "tv"] {
            let subdir = path.join(name);
            if subdir.is_dir() {
                continue;
            }
            create_if_missing(&subdir, assume_yes, dry_run)?;
        }
        warn_unindexed_media(path)?;
        let answers_owner = stack::stack_owner(path, download.as_deref().unwrap_or(path));
        if let Some(warning) = stack::storage_warning(path, answers_owner) {
            log::warning(warning)?;
        }
    }
    Ok(())
}

/// The `PUID:PGID` the containers will run as, from the same storage answers
/// `managed_env` writes into `.env`, so the config directories are owned by the
/// identity that will write them.
fn stack_owner_for(answers: &Answers) -> (u32, u32) {
    let download = stack::download_dir(answers);
    let media = stack::media_dir(answers);
    stack::stack_owner(Path::new(&media), Path::new(&download))
}

fn create_if_missing(path: &Path, assume_yes: bool, dry_run: bool) -> io::Result<()> {
    if path.is_dir() {
        return Ok(());
    }
    log::warning(format!("{} does not exist yet", path.display()))?;
    // A rehearsal must not leave anything behind: `--dry-run` promises
    // "no files written", and the directories are just as much of a write as
    // the `.env` files it already skips.
    if dry_run {
        log::info(format!("would create {}", path.display()))?;
        return Ok(());
    }
    // `-y` and `--non-interactive` were already told which paths to create by
    // the answers they supplied, so asking again would only block the run.
    if assume_yes
        || confirm(format!("Create {}?", path.display()))
            .initial_value(true)
            .interact()?
    {
        std::fs::create_dir_all(path)?;
        log::success(format!("created {}", path.display()))?;
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::Interrupted,
            format!("declined to create {}", path.display()),
        ))
    }
}

/// Point out media beside `movies/` and `tv/` that Jellyfin will never show.
///
/// The two typed libraries index those two folders exactly. An adopted library
/// with other folders beside them keeps its files, but nothing in the stack
/// will index them, and silence would make the missing shows look like a bug.
fn warn_unindexed_media(media: &Path) -> io::Result<()> {
    let Ok(entries) = fs::read_dir(media) else {
        return Ok(());
    };
    let mut outside: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .filter(|name| name != "movies" && name != "tv")
        .collect();
    outside.sort();
    for name in outside {
        log::warning(format!(
            "{}/{name} is not inside movies/ or tv/, so Jellyfin will not index it",
            media.display()
        ))?;
    }
    Ok(())
}

fn show_plan(
    chosen: &[Stack],
    questions: &[Question],
    answers: &Answers,
    funnel: Option<&funnel::Node>,
) -> io::Result<()> {
    let mut lines = String::new();
    for stack in chosen {
        lines.push_str(&format!("{:<8} {}\n", stack.key(), stack.description()));
    }
    lines.push('\n');
    // One line that makes a wrong provider or location obvious before anything
    // is written, rather than after a failed health check. The raw Gluetun id
    // ("private internet access") is not what the user picked in the picker.
    if let Some(value) = answered_provider(answers) {
        let provider = Question::provider_from(Some(value));
        let location = answers
            .get(&Question::VpnLocation)
            .map(String::as_str)
            .unwrap_or("(provider default)");
        lines.push_str(&format!(
            "{:<30} {} · {} · {location}\n",
            "VPN",
            provider.label(),
            provider.protocol().label()
        ));
    }
    for question in questions.iter().copied() {
        if let Some(value) = stack::summary(question, answers) {
            lines.push_str(&format!("{:<30} {value}\n", question.label()));
        }
    }
    if let Some(node) = funnel {
        lines.push_str(&format!("{:<30} {}\n", "Tailscale Funnel", node.url()));
    }
    if chosen.contains(&Stack::Server) {
        lines.push_str(
            "\nJellyfin will be set up after it starts. If it needs an admin account,\n\
             churn asks for the username and password then (the password is not saved).\n",
        );
    }
    note("About to install", lines.trim_end().to_string())
}

/// Inspect existing Compose projects for published ports. Only stacks with
/// generated state are queried, so a fresh install stays offline and quiet.
fn existing_ports(chosen: &[Stack]) -> HashMap<Port, u16> {
    let mut found = HashMap::new();
    for stack in chosen {
        if !stack.env_path().is_file() || !stack.dir().join("docker-compose.yml").is_file() {
            continue;
        }
        let services = match system::compose_ps(&stack.dir()) {
            Ok(services) => services,
            Err(err) => {
                let _ = log::warning(format!(
                    "could not inspect the existing {} stack: {err}",
                    stack.key()
                ));
                continue;
            }
        };
        for port in Port::ALL.into_iter().filter(|port| port.stack() == *stack) {
            if let Some(published) = port.published_in(&services) {
                found.insert(port, published);
            }
        }

        // The dashboard uses host networking, so Compose reports no published
        // port for it. Its container environment still has the effective PORT.
        if *stack == Stack::Server && !found.contains_key(&Port::Dashboard) {
            let port = Port::Dashboard;
            if let Ok(Some(value)) =
                system::compose_service_env(&stack.dir(), port.compose_service(), "PORT")
                && let Ok(number) = ports::validate_port(value.trim())
            {
                found.insert(port, number);
            }
        }
    }
    found
}

fn preflight(chosen: &[Stack]) -> io::Result<HashMap<Port, u16>> {
    let findings: Vec<String> = chosen.iter().flat_map(|stack| stack.preflight()).collect();
    for finding in &findings {
        log::warning(finding)?;
    }
    if findings.is_empty() {
        log::success("host prerequisites look fine")?;
    }

    let existing = existing_ports(chosen);
    if !existing.is_empty() {
        let ports = Port::ALL
            .into_iter()
            .filter_map(|port| {
                existing
                    .get(&port)
                    .map(|number| format!("{} {number}", port.service_name()))
            })
            .collect::<Vec<_>>()
            .join(", ");
        log::success(format!(
            "found an existing installation; reusing its published ports: {ports}"
        ))?;
    }
    Ok(existing)
}

/// Stop unless we have root, since the installer writes root-owned files and
/// installs packages.
fn ensure_root() -> io::Result<bool> {
    if system::is_root() {
        return Ok(true);
    }
    outro_note(
        "Root access required",
        "churn must run as root. Re-run it with sudo:\n\n    sudo churn",
    )?;
    Ok(false)
}

/// Check for Docker before asking anything, and offer to install it when it is
/// missing (or when the Compose plugin is missing).
fn ensure_docker(non_interactive: bool, install_docker: bool) -> io::Result<bool> {
    if system::docker_ready() {
        log::success("docker and the compose plugin are available")?;
        return Ok(true);
    }

    log::warning("docker with the compose plugin was not found")?;
    // A scripted run must never install a system package on its own: it either
    // has `--install-docker` or it stops with an instruction.
    let agreed = if non_interactive {
        if !install_docker {
            outro_note(
                "Docker is required",
                "Install Docker (including the compose plugin) and re-run, or pass\n\
                 --install-docker with --non-interactive to install it here.",
            )?;
            return Ok(false);
        }
        true
    } else {
        confirm("Install Docker now with this installer?")
            .initial_value(true)
            .interact()?
    };
    if !agreed {
        outro_note(
            "Docker is required",
            "Install Docker (including the compose plugin), then re-run churn once it is available.",
        )?;
        return Ok(false);
    }

    let distro = system::Distro::from_host();
    let Some(steps) = distro.install_steps() else {
        outro_note(
            format!("Unsupported distribution: {}", distro.display_name()),
            "churn can install Docker automatically on Ubuntu, Debian, Fedora and Arch Linux.\n\
             Install Docker manually from https://docs.docker.com/engine/install/, then re-run churn.",
        )?;
        return Ok(false);
    };

    log::info(format!("installing Docker for {}", distro.display_name()))?;
    let progress = spinner();
    for (index, step) in steps.iter().enumerate() {
        progress.start(format!(
            "[{}/{}] {}",
            index + 1,
            steps.len(),
            step.description
        ));
        if let Err(err) = system::run_step(step) {
            progress.stop(format!("failed: {}", step.description));
            return Err(err);
        }
        progress.stop(step.description);
    }

    if !system::docker_ready() {
        return Err(io::Error::other(
            "docker was installed but is not usable yet — check `docker compose version` and re-run churn",
        ));
    }
    log::success("docker installed and ready")?;
    Ok(true)
}

/// Jellyfin is configured over its HTTP API after the server stack starts.
/// This creates the first admin account when needed, completes the startup
/// wizard, mints an API key and writes it to `server/.env`.
fn setup_jellyfin(
    dry_run: bool,
    non_interactive: bool,
    supplied: &HashMap<String, String>,
) -> io::Result<()> {
    if dry_run {
        log::info("would complete Jellyfin setup and create an API key")?;
        return Ok(());
    }

    let env_path = Stack::Server.env_path();
    // A rerun can find a valid key and write nothing, so enforce the dashboard's
    // group before any later step can fail: an install created while the file
    // was owner-only heals here instead of needing a manual chmod.
    Stack::Server.share_env()?;
    let env = envfile::read(&env_path);
    let (client, existing_key) = jellyfin_client_for_server();

    let progress = spinner();
    progress.start("waiting for Jellyfin");
    let public = match client.wait_until_ready(Duration::from_secs(120)) {
        Ok(public) => {
            let version = public
                .version
                .as_deref()
                .map(|version| format!(" {version}"))
                .unwrap_or_default();
            progress.stop(format!("Jellyfin{version} is ready"));
            public
        }
        Err(err) => {
            progress.stop("Jellyfin did not become ready");
            return Err(err);
        }
    };

    let existing_key = match existing_key {
        Some(key) => match client.validate_api_key(&key) {
            Ok(true) => {
                log::success("Jellyfin is already configured and its API key is valid")?;
                Some(key)
            }
            Ok(false) => {
                log::warning("the existing Jellyfin API key is invalid — creating a new one")?;
                None
            }
            Err(err) => return Err(err),
        },
        None => None,
    };

    let api_key = match existing_key {
        Some(key) => key,
        None => {
            let credentials = jellyfin_credentials(&env, non_interactive, supplied)?;
            let progress = spinner();
            progress.start("setting up Jellyfin and creating an API key");
            match client.provision(&env_path, &credentials, &public) {
                Ok(result) => {
                    if result.completed_setup {
                        progress.stop("Jellyfin setup complete; API key saved to server/.env");
                    } else {
                        progress.stop("Jellyfin API key saved to server/.env");
                    }
                    if non_interactive {
                        // The generated password was written to server/.env: it
                        // must not be echoed, or it lands in a transcript.
                        log::info(format!(
                            "Jellyfin admin user: {} (password saved to server/.env)",
                            credentials.username
                        ))?;
                    } else {
                        log::info(format!(
                            "Jellyfin admin user: {} (keep the password you entered)",
                            credentials.username
                        ))?;
                    }
                    result.api_key
                }
                Err(err) => {
                    progress.stop("Jellyfin setup failed");
                    return Err(err);
                }
            }
        }
    };

    let progress = spinner();
    progress.start("checking Jellyfin libraries");
    match client.ensure_libraries(&api_key) {
        Ok(changes) if changes.is_empty() => {
            progress.stop("Jellyfin libraries are already configured");
        }
        Ok(changes) => {
            progress.stop("Jellyfin libraries are configured");
            for change in changes {
                log::info(change)?;
            }
        }
        Err(err) => {
            progress.stop("could not configure Jellyfin libraries");
            return Err(err);
        }
    }

    let progress = spinner();
    progress.start("checking Jellyfin tailnet access");
    match client.ensure_tailnet_access(&api_key) {
        Ok(true) => {
            progress.stop("Jellyfin now allows Tailscale clients");
            let progress = spinner();
            progress.start("restarting Jellyfin to apply network settings");
            match client.restart_and_wait(&api_key, Duration::from_secs(120)) {
                Ok(()) => progress.stop("Jellyfin restarted"),
                Err(err) => {
                    progress.stop("could not restart Jellyfin");
                    return Err(err);
                }
            }
        }
        Ok(false) => progress.stop("Jellyfin already allows Tailscale clients"),
        Err(err) => {
            progress.stop("could not allow Tailscale clients in Jellyfin");
            return Err(err);
        }
    }

    restart_dashboard("the Jellyfin API key")
}

/// Build the Jellyfin client from `server/.env` and the environment, and return
/// the stored API key when one exists.
fn jellyfin_client_for_server() -> (Jellyfin, Option<String>) {
    let env = envfile::read(&Stack::Server.env_path());
    let jellyfin_port = env
        .get("JELLYFIN_PORT")
        .and_then(|value| ports::validate_port(value).ok())
        .unwrap_or_else(|| Port::Jellyfin.default_port());
    let base_url = std::env::var("JELLYFIN_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| env.get("JELLYFIN_URL").cloned())
        .unwrap_or_else(|| format!("http://127.0.0.1:{jellyfin_port}"));
    let client = Jellyfin::new(base_url, Duration::from_secs(5));
    let api_key = std::env::var(jellyfin::API_KEY_ENV)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| env.get(jellyfin::API_KEY_ENV).cloned());
    (client, api_key)
}

fn configure_jellyfin_gpu(acceleration: &gpu::Acceleration) -> io::Result<()> {
    let (client, api_key) = jellyfin_client_for_server();
    let api_key = api_key.ok_or_else(|| io::Error::other("no Jellyfin API key in server/.env"))?;

    let progress = spinner();
    progress.start("waiting for Jellyfin");
    match client.wait_until_ready(Duration::from_secs(120)) {
        Ok(_) => progress.stop("Jellyfin is ready"),
        Err(err) => {
            progress.stop("Jellyfin did not become ready");
            return Err(err);
        }
    }

    let progress = spinner();
    progress.start("checking Jellyfin GPU settings");
    match client.ensure_hardware_acceleration(&api_key, acceleration) {
        Ok(true) => {
            progress.stop("Jellyfin GPU settings applied");
            let progress = spinner();
            progress.start("restarting Jellyfin to apply GPU settings");
            match client.restart_and_wait(&api_key, Duration::from_secs(120)) {
                Ok(()) => progress.stop("Jellyfin restarted"),
                Err(err) => {
                    progress.stop("could not restart Jellyfin");
                    return Err(err);
                }
            }
        }
        Ok(false) => progress.stop("Jellyfin GPU settings are already configured"),
        Err(err) => {
            progress.stop("could not apply Jellyfin GPU settings");
            return Err(err);
        }
    }
    Ok(())
}

/// Prepare GPU transcoding for the server stack, falling back to the CPU with a
/// warning whenever host setup fails.
fn prepare_gpu(dry_run: bool) -> io::Result<gpu::Acceleration> {
    let detection = gpu::detect();
    for warning in &detection.warnings {
        log::warning(warning)?;
    }

    match detection.acceleration {
        gpu::Acceleration::Nvidia => {
            if dry_run {
                if !system::which("nvidia-ctk") {
                    log::info("would install the NVIDIA Container Toolkit")?;
                }
                let runtimes = Command::new("docker")
                    .args(["info", "--format", "{{json .Runtimes}}"])
                    .output()
                    .ok()
                    .filter(|output| output.status.success())
                    .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
                    .unwrap_or_default();
                if !gpu::daemon_has_nvidia_runtime(&runtimes) {
                    log::info("would register the NVIDIA runtime with Docker")?;
                }
                return Ok(gpu::Acceleration::Nvidia);
            }
            match gpu::provision_nvidia_toolkit(&system::Distro::from_host()) {
                Ok(()) => {
                    log::success("GPU transcoding enabled: NVIDIA NVENC")?;
                    Ok(gpu::Acceleration::Nvidia)
                }
                Err(err) => {
                    log::warning(format!(
                        "could not enable the NVIDIA container runtime: {err}; falling back to CPU transcoding"
                    ))?;
                    Ok(gpu::Acceleration::None)
                }
            }
        }
        gpu::Acceleration::Amd { render_node, gids } => {
            log::success(format!(
                "GPU transcoding enabled: AMD VA-API ({render_node})"
            ))?;
            Ok(gpu::Acceleration::Amd { render_node, gids })
        }
        gpu::Acceleration::None => {
            log::info("no usable NVIDIA/AMD GPU detected; Jellyfin will transcode with the CPU")?;
            Ok(gpu::Acceleration::None)
        }
    }
}

/// The dashboard reads `.env` at boot, but churn writes some keys only after the
/// stack is up. Recreate the dashboard so it starts with the current file.
fn restart_dashboard(reason: &str) -> io::Result<()> {
    let mut live = LiveLog::start(format!("restarting the dashboard with {reason}"));
    match system::compose_recreate_service(
        &Stack::Server.dir(),
        stack::DASHBOARD_SERVICE,
        &mut |line| live.push(line),
    ) {
        Ok(()) => {
            live.success(format!("dashboard restarted with {reason}"));
            Ok(())
        }
        Err(err) => {
            live.error("dashboard restart failed");
            Err(err)
        }
    }
}

fn jellyfin_credentials(
    env: &envfile::EnvMap,
    non_interactive: bool,
    supplied: &HashMap<String, String>,
) -> io::Result<Credentials> {
    if non_interactive {
        return scripted_jellyfin_credentials(env, supplied);
    }

    let env_value = |key: &str| {
        std::env::var(key)
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                env.get(key)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            })
    };

    let default_username = env_value("JELLYFIN_ADMIN_USER").unwrap_or_else(|| "admin".to_string());
    let username = loop {
        let value: String = input("Jellyfin admin username")
            .placeholder("admin")
            .default_input(&default_username)
            .interact()?;
        let value = value.trim().to_string();
        match jellyfin::validate_username(&value) {
            Ok(()) => break value,
            Err(message) => log::error(message)?,
        }
    };

    let stored_password = env_value("JELLYFIN_ADMIN_PASSWORD");
    let password = if let Some(value) = stored_password {
        jellyfin::validate_password(&value).map_err(io::Error::other)?;
        value
    } else {
        loop {
            let first: String = password("Choose a Jellyfin admin password").interact()?;
            if let Err(message) = jellyfin::validate_password(&first) {
                log::error(message)?;
                continue;
            }
            let second: String = password("Confirm the Jellyfin admin password").interact()?;
            if first != second {
                log::error("Passwords do not match.")?;
                continue;
            }
            break first;
        }
    };

    log::info("the Jellyfin admin password is not stored by churn")?;
    Ok(Credentials { username, password })
}

/// Jellyfin admin credentials for `--non-interactive`, without any prompt.
///
/// Username: `JELLYFIN_ADMIN_USER` or `admin`. Password: `JELLYFIN_ADMIN_PASSWORD`
/// when supplied, otherwise 24 random characters. Either way the password is
/// written to `server/.env` (mode 0600) and never printed, so a scripted install
/// leaves the user with a working login instead of a credential nobody knows.
fn scripted_jellyfin_credentials(
    env: &envfile::EnvMap,
    supplied: &HashMap<String, String>,
) -> io::Result<Credentials> {
    let username =
        admin_answer(supplied, env, "JELLYFIN_ADMIN_USER").unwrap_or_else(|| "admin".to_string());
    jellyfin::validate_username(&username).map_err(io::Error::other)?;

    let password = admin_answer(supplied, env, "JELLYFIN_ADMIN_PASSWORD")
        .unwrap_or_else(churn::answers::generate_password);
    jellyfin::validate_password(&password).map_err(io::Error::other)?;

    let env_path = Stack::Server.env_path();
    envfile::upsert_many(
        &env_path,
        &[
            ("JELLYFIN_ADMIN_USER", username.as_str()),
            ("JELLYFIN_ADMIN_PASSWORD", password.as_str()),
        ],
    )?;
    Stack::Server.share_env()?;
    log::info(format!(
        "Jellyfin admin credentials saved to {} (mode 640)",
        env_path.display()
    ))?;

    Ok(Credentials { username, password })
}

fn write_stacks(
    chosen: &[Stack],
    answers: &Answers,
    acceleration: &gpu::Acceleration,
    dry_run: bool,
) -> io::Result<()> {
    let root = envfile::root();
    let progress = spinner();
    for (index, stack) in chosen.iter().enumerate() {
        progress.start(format!(
            "[{}/{}] writing {}",
            index + 1,
            chosen.len(),
            stack.key()
        ));
        if dry_run {
            progress.stop(format!(
                "would write {} stack files and {}",
                stack.key(),
                stack.env_path().display()
            ));
            continue;
        }
        // The containers run as PUID:PGID, but Docker would create their config
        // bind mounts as root:root, so create and own the directories before
        // compose up. Without this a fresh install starts Jellyfin against a
        // root-owned /config and it dies on `mkdir /config/log`.
        let owner = stack_owner_for(answers);
        let result = assets::materialize(&root, *stack)
            .and_then(|()| {
                if *stack == Stack::Server {
                    gpu::write_override(&Stack::Server.dir(), acceleration)?;
                }
                Ok(())
            })
            .and_then(|()| stack.apply(answers))
            .and_then(|path| {
                stack::prepare_config_dirs(&root, *stack, owner)?;
                Ok(path)
            });
        match result {
            Ok(path) => {
                progress.stop(format!("wrote stack files and {}", path.display()));
            }
            Err(err) => {
                progress.stop(format!("failed to write {} stack files", stack.key()));
                return Err(err);
            }
        }
    }
    Ok(())
}

fn start_stacks(chosen: &[Stack], dry_run: bool) -> io::Result<()> {
    for (index, stack) in chosen.iter().enumerate() {
        let header = format!("[{}/{}] starting {}", index + 1, chosen.len(), stack.key());
        if dry_run {
            let progress = spinner();
            progress.start(&header);
            progress.stop(format!("would start {}", stack.key()));
            continue;
        }

        if *stack == Stack::Torrent {
            let progress = spinner();
            progress.start("checking torrent VPN isolation");
            if let Err(err) = system::verify_torrent_isolation(&stack.dir()) {
                progress.stop("torrent VPN isolation check failed");
                return Err(err);
            }
            progress.stop("torrent VPN isolation check passed");

            let progress = spinner();
            progress.start("checking Docker's torrent network route");
            if let Err(err) = system::verify_compose_default_route(&stack.dir(), "gluetun") {
                progress.stop("Docker's torrent network has no default route");
                return Err(err);
            }
            progress.stop("Docker's torrent network has a default route");
        }

        let mut live = LiveLog::start(header);
        let result = system::compose_up(&stack.dir(), &mut |line| live.push(line));
        match result {
            Ok(()) => live.success(format!("started {}", stack.key())),
            Err(err) => {
                live.error(format!("failed to start {}", stack.key()));
                return Err(err);
            }
        }
    }
    Ok(())
}

/// Installed stacks out of `chosen`, in start order.
///
/// A stack counts as installed once its generated compose file is on disk: that
/// is what `churn uninstall` and the installer already use to decide whether a
/// stack exists, and it keeps a server-only or torrent-only host from getting a
/// stack it never asked for.
fn installed_stacks(chosen: &[Stack]) -> Vec<Stack> {
    installed_stacks_in(&envfile::root(), chosen)
}

/// [`installed_stacks`] against an explicit root, so it is testable without the
/// real install directory.
fn installed_stacks_in(root: &Path, chosen: &[Stack]) -> Vec<Stack> {
    stack::start_order(
        chosen
            .iter()
            .copied()
            .filter(|stack| stack.is_installed_in(root))
            .collect(),
    )
}

/// Bring every installed stack in line with the compose file that ships in this
/// binary, then reconcile its containers.
///
/// This is what makes a release that adds, removes or changes a service reach an
/// existing install: [`assets::materialize`] rewrites the compose file and the
/// scripts it mounts, and `up -d --remove-orphans` creates new services,
/// recreates changed ones and removes containers whose service is gone. The
/// pinned app images are not touched, so this never upgrades Jellyfin, Sonarr,
/// Radarr, qBittorrent or Prowlarr.
fn reconcile_stacks(chosen: &[Stack], dry_run: bool) -> io::Result<Option<gpu::Acceleration>> {
    let installed = installed_stacks(chosen);
    if installed.is_empty() {
        return Ok(None);
    }
    let mut acceleration = None;

    for (index, stack) in installed.iter().enumerate() {
        let header = format!(
            "[{}/{}] reconciling {}",
            index + 1,
            installed.len(),
            stack.key()
        );

        if *stack == Stack::Server {
            let accel = prepare_gpu(dry_run)?;
            if !dry_run {
                gpu::write_override(&stack.dir(), &accel)?;
            }
            acceleration = Some(accel);
        }

        if dry_run {
            // `churn update --dry-run` needs no root, so a Docker it cannot
            // reach is reported rather than fatal: the rest of the plan is
            // still worth printing.
            let progress = spinner();
            progress.start(&header);
            let mut plan: Vec<String> = Vec::new();
            match system::compose_up_dry_run(&stack.dir(), &mut |line| plan.push(line.to_string()))
            {
                Ok(()) => {
                    progress.stop(format!("would reconcile {}", stack.key()));
                    for line in plan {
                        println!("  {line}");
                    }
                }
                Err(err) => {
                    progress.stop(format!("cannot inspect {}", stack.key()));
                    log::warning(format!("could not preview {}: {err}", stack.key()))?;
                }
            }
            continue;
        }

        assets::materialize(&envfile::root(), *stack)?;
        // Heal installs that predate churn creating these directories: a
        // root-owned config tree left by Docker's bind-mount auto-create stops
        // the container from starting. Reading the owner from the stack's
        // `.env` keeps this working without the interactive answers.
        let owner = stack::env_owner(*stack);
        stack::prepare_config_dirs(&envfile::root(), *stack, owner)?;

        if *stack == Stack::Torrent {
            // Never reconcile the torrent stack without proving it still
            // confines every networked service to Gluetun.
            let progress = spinner();
            progress.start("checking torrent VPN isolation");
            if let Err(err) = system::verify_torrent_isolation(&stack.dir()) {
                progress.stop("torrent VPN isolation check failed");
                return Err(err);
            }
            progress.stop("torrent VPN isolation check passed");

            let progress = spinner();
            progress.start("checking Docker's torrent network route");
            if let Err(err) = system::verify_compose_default_route(&stack.dir(), "gluetun") {
                progress.stop("Docker's torrent network has no default route");
                return Err(err);
            }
            progress.stop("Docker's torrent network has a default route");
        }

        let mut live = LiveLog::start(header);
        match system::compose_up_reconcile(&stack.dir(), &mut |line| live.push(line)) {
            Ok(()) => live.success(format!("reconciled {}", stack.key())),
            Err(err) => {
                live.error(format!("failed to reconcile {}", stack.key()));
                return Err(err);
            }
        }
    }
    Ok(acceleration)
}

/// Stop/remove containers and delete generated state, while keeping the media
/// and download directories.
fn uninstall(args: Args) -> io::Result<bool> {
    intro("churn · torrent stack uninstaller")?;

    if !ensure_root()? {
        return Ok(false);
    }

    let chosen = stack::start_order(args.stacks.clone().unwrap_or_else(|| Stack::ALL.to_vec()));

    let mut lines = String::new();
    for stack in &chosen {
        lines.push_str(&format!("{}\n", stack.key()));
        for path in stack.state_paths() {
            lines.push_str(&format!("  delete {}\n", path.display()));
        }
    }
    lines.push_str(
        "\nMedia, downloads and images are left untouched.\nThe dashboard cache and auth-state volumes are removed.",
    );
    note("About to uninstall", lines.trim_end().to_string())?;

    if !args.yes
        && !args.non_interactive()
        && !confirm(if args.dry_run {
            "Remove these containers and files?"
        } else {
            "Stop and remove the containers, then delete these files?"
        })
        .initial_value(true)
        .interact()?
    {
        outro_cancel("cancelled — nothing removed")?;
        return Ok(true);
    }

    if args.dry_run {
        outro("dry run complete — nothing removed")?;
        return Ok(true);
    }

    // A stack that was never installed has no directory to run compose in, so
    // there is nothing to stop and nothing to fail on. Report it once per stack
    // rather than letting `docker compose` fail with a bare ENOENT.
    let installed: Vec<Stack> = chosen
        .iter()
        .copied()
        .filter(|stack| stack.is_installed())
        .collect();
    for stack in chosen.iter().filter(|stack| !stack.is_installed()) {
        log::info(format!(
            "{} is not installed ({}) — nothing to remove",
            stack.key(),
            stack.dir().display()
        ))?;
    }

    if !installed.is_empty() && !system::docker_ready() {
        log::warning("docker is not available — skipping container removal")?;
    } else {
        let mut errors = Vec::new();
        for (index, stack) in installed.iter().enumerate() {
            let header = format!(
                "[{}/{}] removing {}",
                index + 1,
                installed.len(),
                stack.key()
            );
            let mut live = LiveLog::start(header);
            match system::compose_down(&stack.dir(), &mut |line| live.push(line)) {
                Ok(()) => live.success(format!("removed {} containers", stack.key())),
                Err(err) => {
                    live.error(format!("failed to remove {}", stack.key()));
                    errors.push(err.to_string());
                }
            }
        }
        if !errors.is_empty() {
            return Err(io::Error::other(format!(
                "could not remove all containers; config files were left untouched:\n{}",
                errors.join("\n")
            )));
        }
    }

    let progress = spinner();
    let mut removed = 0usize;
    for stack in &chosen {
        for path in stack.state_paths() {
            progress.start(format!("removing {}", path.display()));
            if !path.exists() {
                progress.stop(format!("already gone: {}", path.display()));
                continue;
            }
            if path.is_dir() {
                fs::remove_dir_all(&path)?;
            } else {
                fs::remove_file(&path)?;
            }
            removed += 1;
            progress.stop(format!("removed {}", path.display()));
        }
    }

    if removed == 0 {
        outro("nothing to uninstall — no generated files were found")?;
    } else {
        outro("uninstalled — data and compose files were left in place")?;
    }
    Ok(true)
}

// ---------------------------------------------------------------- migrate

/// rsync's percentage is the only unit the copy bar uses, so its length is 100.
const COPY_PROGRESS_LEN: u64 = 100;

/// The informational half of the copy bar.
///
/// No total is shown: rsync's `--info=progress2` counts only the bytes and files
/// that still need transferring, so on a resumed copy the totals from the plan
/// and from rsync disagree.
fn copy_detail(progress: &migrate::Progress2) -> String {
    let mut detail = format!(
        "{} · {} · ETA {}",
        migrate::format_bytes(progress.bytes),
        progress.rate,
        progress.eta
    );
    if progress.files_total > 0 {
        detail.push_str(&format!(
            " · {}/{} files",
            progress.files_total.saturating_sub(progress.files_left),
            progress.files_total
        ));
    }
    detail
}

fn show_migration_plan(plan: &migrate::Plan, args: &Args) -> io::Result<()> {
    let mut lines = String::new();
    lines.push_str(&format!("{:<14} {}\n", "moving", plan.target.label()));
    lines.push_str(&format!("{:<14} {}\n", "from", plan.source.display()));
    lines.push_str(&format!("{:<14} {}\n", "to", plan.destination.display()));
    lines.push_str(&format!(
        "{:<14} {}\n",
        "size",
        migrate::format_bytes(plan.total_bytes)
    ));
    if plan.resuming {
        lines.push_str(&format!(
            "{:<14} {} (resuming a partial copy)\n",
            "still to copy",
            migrate::format_bytes(plan.remaining_bytes)
        ));
    }
    lines.push_str(&format!(
        "{:<14} {}\n",
        "free space",
        migrate::format_bytes(plan.available_bytes)
    ));
    lines.push_str(&format!(
        "{:<14} {}\n",
        "stacks",
        plan.stacks
            .iter()
            .map(|stack| stack.key())
            .collect::<Vec<_>>()
            .join(", ")
    ));
    lines.push_str(&format!(
        "{:<14} {}\n",
        "old data",
        if args.move_old {
            "deleted after verification and a healthy restart"
        } else {
            "kept (rollback stays possible)"
        }
    ));
    if plan.splits_imports {
        lines.push_str("\nThe library will be on a different filesystem from the download directory.\nSonarr and Radarr will copy each import and delete the download instead of\nhardlinking, so imports take longer and use more space while they run.\n");
    }
    if plan.network_filesystem {
        lines.push_str("\nThe destination is a network filesystem. SQLite databases and\ninteractive media playback can misbehave on network storage.\n");
    }
    if plan.resuming && plan.remaining_bytes == 0 {
        lines.push_str(
            "\nThe destination already contains at least the source's total bytes. This is\n             a size-only estimate: it does not prove every file is present or valid. rsync\n             re-checks the tree and churn verifies it again before changing .env, but a\n             previous read error can leave a same-size file that is still corrupt.\n",
        );
    }
    note("About to migrate", lines.trim_end().to_string())
}

fn configured_port(stack: Stack, port: Port) -> u16 {
    envfile::read(&stack.env_path())
        .get(port.env_key())
        .and_then(|value| ports::validate_port(value).ok())
        .unwrap_or_else(|| port.default_port())
}

fn wait_for_tcp(port: u16, timeout: Duration) -> io::Result<()> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let deadline = Instant::now() + timeout;
    loop {
        if TcpStream::connect_timeout(&address, Duration::from_secs(2)).is_ok() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(io::Error::other(format!(
                "{address} did not accept connections within {}s",
                timeout.as_secs()
            )));
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

fn stop_stacks(stacks: &[Stack]) -> io::Result<()> {
    for (index, stack) in stacks.iter().enumerate() {
        let header = format!("[{}/{}] stopping {}", index + 1, stacks.len(), stack.key());
        let mut live = LiveLog::start(header);
        match system::compose_stop(&stack.dir(), &mut |line| live.push(line)) {
            Ok(()) => live.success(format!("stopped {}", stack.key())),
            Err(err) => {
                live.error(format!("failed to stop {}", stack.key()));
                return Err(err);
            }
        }
    }
    Ok(())
}

fn with_restart(error: io::Error, restart: io::Result<()>) -> io::Error {
    match restart {
        Ok(()) => io::Error::new(
            error.kind(),
            format!(
                "{error}\nThe original stacks were restarted on the old data.\n\
                 The partial copy and its marker were kept; re-run the same command to resume."
            ),
        ),
        Err(restart_error) => io::Error::new(
            error.kind(),
            format!(
                "{error}\nRestarting the original stacks also failed: {restart_error}\n\
                 Fix the stack with `docker compose up -d` in each stack directory."
            ),
        ),
    }
}

fn migrate_storage(args: &Args) -> io::Result<bool> {
    intro("churn · data migration")?;

    if !ensure_root()? {
        return Ok(false);
    }

    let root = envfile::root();
    let installed = migrate::installed_stacks(&root);
    if installed.is_empty() {
        outro_note(
            "Nothing to migrate",
            format!(
                "No installed stacks were found under {}.\nRun `sudo churn` first.",
                root.display()
            ),
        )?;
        return Ok(false);
    }

    if let Some(explicit) = &args.stacks {
        if let Some(missing) = installed.iter().find(|stack| !explicit.contains(stack)) {
            outro_note(
                "Both stacks share the storage directories",
                format!(
                    "The {} stack is installed and uses the same storage directories.\n\
                     Migrate both stacks together so they do not point at different copies.",
                    missing.key()
                ),
            )?;
            return Ok(false);
        }
        if let Some(extra) = explicit.iter().find(|stack| !installed.contains(stack)) {
            outro_note(
                "Stack not installed",
                format!(
                    "The {} stack has no generated .env under {}.",
                    extra.key(),
                    root.display()
                ),
            )?;
            return Ok(false);
        }
    }
    let stacks = installed;

    if !args.dry_run && !system::docker_ready() {
        outro_note(
            "Docker is required",
            "Docker with the compose plugin must be running to stop and restart the stacks.",
        )?;
        return Ok(false);
    }

    let target = args.migrate_target.unwrap_or_default();
    let source = match migrate::current_storage(&root, &stacks, target) {
        Ok(source) => source,
        Err(err) => {
            outro_cancel(format!("cannot migrate: {err}"))?;
            return Ok(false);
        }
    };
    // The library may not exist yet (a fresh install before the first import).
    // Creating it empty is a safe no-op, and the alternative is refusing to move
    // an install that is merely new.
    if target == migrate::StorageTarget::Media
        && !source.exists()
        && let Err(err) = std::fs::create_dir_all(&source)
    {
        outro_cancel(format!(
            "cannot create the media directory {}: {err}",
            source.display()
        ))?;
        return Ok(false);
    }
    let destination_value = match &args.to {
        Some(value) => question::normalize_path(value),
        None => question::ask_directory(
            &format!(
                "Current {}: {}\nNew location",
                target.label(),
                source.display()
            ),
            None,
            "/mnt/media",
        )?,
    };
    let plan = match migrate::plan(
        &root,
        &stacks,
        target,
        Path::new(&destination_value),
        args.allow_network_fs,
    ) {
        Ok(plan) => plan,
        Err(err) => {
            outro_cancel(format!("cannot migrate: {err}"))?;
            return Ok(false);
        }
    };

    show_migration_plan(&plan, args)?;

    if !args.yes && !args.non_interactive() {
        let prompt = if args.dry_run {
            "Show this migration plan?"
        } else if args.move_old {
            "Stop the stacks, copy the data, and delete the old copy once verified?"
        } else {
            "Stop the stacks, copy the data, and keep the old copy?"
        };
        if !confirm(prompt).initial_value(true).interact()? {
            outro_cancel("cancelled — nothing stopped and nothing copied")?;
            return Ok(true);
        }
    }

    if args.dry_run {
        outro("dry run complete — nothing stopped, copied or changed")?;
        return Ok(true);
    }

    if let Err(err) = migrate::write_marker(&plan.source, &plan.destination) {
        outro_cancel(format!("could not write the migration marker: {err}"))?;
        return Ok(false);
    }

    if let Err(err) = stop_stacks(&stacks) {
        // The marker is kept even here: the destination may be empty, and a
        // rerun can resume by creating the copy from scratch.
        let restart = start_stacks(&stacks, false);
        return Err(with_restart(err, restart));
    }

    // rsync reports `--info=progress2` frames, which the caller renders as a
    // bar. The `cp -a` fallback prints nothing, so it keeps the spinner.
    let bar = system::which("rsync");
    let mut live = if bar {
        LiveLog::progress(
            format!("copying {}", plan.destination.display()),
            COPY_PROGRESS_LEN,
        )
    } else {
        LiveLog::start(format!(
            "copying {} to {}",
            plan.source.display(),
            plan.destination.display()
        ))
    };
    let copied = migrate::copy(&plan.source, &plan.destination, &mut |event| match event {
        migrate::CopyEvent::Progress(progress) => {
            live.update(progress.percent as u64, copy_detail(&progress));
        }
        // Non-progress rsync output is captured in the error tail instead of
        // being rendered live; see `migrate::copy`.
        migrate::CopyEvent::Line(_) => {}
    });
    if let Err(err) = copied {
        live.error("copy failed; the old data is untouched");
        let restart = start_stacks(&stacks, false);
        return Err(with_restart(err, restart));
    }
    live.success(format!(
        "copied {}",
        migrate::format_bytes(plan.total_bytes)
    ));

    let (uid, gid) = migrate::storage_owner(&root, &stacks, &plan.destination);
    if let Err(err) = migrate::set_owner(&plan.destination, uid, gid) {
        log::warning(format!(
            "could not set {} ownership to {uid}:{gid}: {err}",
            plan.destination.display()
        ))?;
    }

    let progress = spinner();
    progress.start("verifying the copy");
    match migrate::verify_tree(&plan.source, &plan.destination) {
        Ok(report) => progress.stop(format!(
            "verified {} files ({})",
            report.files,
            migrate::format_bytes(report.bytes)
        )),
        Err(err) => {
            progress.stop("copy verification failed");
            let restart = start_stacks(&stacks, false);
            return Err(with_restart(err, restart));
        }
    }

    let backups =
        match migrate::write_envs(&root, &stacks, plan.target, &plan.destination, uid, gid) {
            Ok(backups) => backups,
            Err(err) => {
                let restart = start_stacks(&stacks, false);
                return Err(with_restart(err, restart));
            }
        };

    if let Err(err) = start_stacks(&stacks, false) {
        let restored = migrate::restore_envs(&backups);
        let restart = start_stacks(&stacks, false);
        return Err(io::Error::other(format!(
            "the stacks did not start with the new location: {err}\n{}\n\
             The destination and its marker were kept; re-run the same command to retry.",
            match (restored, restart) {
                (Ok(()), Ok(())) => {
                    "the .env files were rolled back and the original stacks were restarted."
                        .to_string()
                }
                (Ok(()), Err(restart)) => format!(
                    ".env files were rolled back, but restarting the original stacks failed: {restart}"
                ),
                (Err(restore), _) => format!(
                    "restoring the .env files also failed: {restore}\n{}",
                    plan.rollback_hint(&root)
                ),
            }
        )));
    }

    // The data is verified and `.env` now points at it, so the resume marker has
    // done its job. Health checks below do not need it.
    migrate::clear_marker(&plan.destination);

    if stacks.contains(&Stack::Server)
        && let Err(err) = setup_jellyfin(false, false, &HashMap::new())
    {
        return Err(io::Error::other(format!(
            "the data is in {} and the stacks are running, but the Jellyfin health check failed: {err}\n\
             Roll back with:\n{}",
            plan.destination.display(),
            plan.rollback_hint(&root)
        )));
    }

    if stacks.contains(&Stack::Torrent) {
        for port in [Port::Qbittorrent, Port::Prowlarr] {
            let number = configured_port(Stack::Torrent, port);
            let progress = spinner();
            progress.start(format!("waiting for {}", port.service_name()));
            match wait_for_tcp(number, Duration::from_secs(120)) {
                Ok(()) => progress.stop(format!("{} is answering", port.service_name())),
                Err(err) => {
                    progress.stop(format!("{} did not become healthy", port.service_name()));
                    return Err(io::Error::other(format!(
                        "the data is in {} and the stacks are running, but the torrent health check failed: {err}\n\
                         Roll back with:\n{}",
                        plan.destination.display(),
                        plan.rollback_hint(&root)
                    )));
                }
            }
        }
    }

    if args.move_old {
        let progress = spinner();
        progress.start(format!(
            "removing the old data in {}",
            plan.source.display()
        ));
        match migrate::remove_old_data(&plan.source) {
            Ok(()) => progress.stop(format!(
                "removed the old data from {}",
                plan.source.display()
            )),
            Err(err) => progress.stop(format!("could not remove the old data: {err}")),
        }
    }
    migrate::clear_marker(&plan.destination);

    let mut details = format!("data now lives at {}\n", plan.destination.display());
    if args.move_old {
        details.push_str(&format!(
            "the old copy under {} was removed; rollback is no longer possible\n",
            plan.source.display()
        ));
    } else {
        details.push_str(&format!(
            "the old copy is still at {}\n",
            plan.source.display()
        ));
        details.push_str("\nRoll back with:\n");
        details.push_str(&plan.rollback_hint(&root));
    }
    outro_note("Migration complete", details)?;
    Ok(true)
}

// ---------------------------------------------------------------- update

fn server_installed() -> bool {
    Stack::Server.env_path().is_file() && Stack::Server.dir().join("docker-compose.yml").is_file()
}

fn configured_dashboard_image() -> Option<String> {
    if !server_installed() {
        return None;
    }
    envfile::read(&Stack::Server.env_path())
        .get(DASHBOARD_IMAGE_ENV)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| Some(update::image_ref(env!("CARGO_PKG_VERSION"))))
}

fn resolve_target(args: &Args) -> io::Result<String> {
    if let Some(to) = &args.to {
        return update::normalize_version(to).map_err(io::Error::other);
    }

    // A dashboard-only update with an explicit image can work offline; use the
    // image tag as the target when it looks like a version.
    if args.dashboard_only
        && let Some(image) = &args.image
        && let Some(tag) = update::image_tag(image)
    {
        return Ok(update::normalize_version(tag).unwrap_or_else(|_| tag.to_string()));
    }

    if let Ok(value) = std::env::var("CHURN_VERSION") {
        let value = value.trim();
        if !value.is_empty() && !value.eq_ignore_ascii_case("latest") {
            return update::normalize_version(value).map_err(io::Error::other);
        }
    }

    update::fetch_latest_release().map(|release| release.version)
}

fn dashboard_target_ref(args: &Args, target: &str) -> io::Result<String> {
    if let Some(image) = &args.image {
        let image = image.trim();
        if image.is_empty() {
            return Err(io::Error::other("--image needs an image reference"));
        }
        if update::image_tag(image).is_none() {
            return Err(io::Error::other(
                "--image must include a tag, for example ghcr.io/git-monke/churn-dashboard:0.1.4",
            ));
        }
        return Ok(image.to_string());
    }
    Ok(update::image_ref(target))
}

fn current_binary_path() -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    Ok(fs::canonicalize(&exe).unwrap_or(exe))
}

fn update_check(args: &Args) -> io::Result<bool> {
    let target = resolve_target(args)?;
    let current_binary = env!("CARGO_PKG_VERSION");
    let installed = server_installed();
    let current_image = configured_dashboard_image();
    let current_dashboard = current_image
        .as_deref()
        .and_then(update::image_tag)
        .unwrap_or("unknown");

    let mut up_to_date = true;
    if !args.dashboard_only {
        let stale = current_binary != target;
        up_to_date &= !stale;
        println!(
            "{:<10} installed {:<10} latest {}",
            "churn", current_binary, target
        );
    }
    if !args.binary_only {
        if !installed {
            if args.dashboard_only {
                return Err(io::Error::other(format!(
                    "the server dashboard is not installed under {}",
                    envfile::root().display()
                )));
            }
            up_to_date = false;
            println!("{:<10} not installed (latest {})", "dashboard", target);
        } else {
            let stale = current_dashboard != target;
            up_to_date &= !stale;
            println!(
                "{:<10} installed {:<10} latest {}",
                "dashboard", current_dashboard, target
            );
        }
    }
    Ok(up_to_date)
}

fn finish_update(child: bool, message: impl Into<String>) -> io::Result<()> {
    let message = message.into();
    if child {
        println!("{message}");
        Ok(())
    } else {
        outro(message)
    }
}

fn update_host(args: &Args) -> io::Result<()> {
    let child = std::env::var_os("CHURN_UPDATE_CHILD").is_some();
    if !child {
        intro("churn · update")?;
    }
    if !args.dry_run && !ensure_root()? {
        return Err(io::Error::other("root access required"));
    }

    let target = resolve_target(args)?;
    let installed = server_installed();
    if args.dashboard_only && !installed {
        return Err(io::Error::other(format!(
            "the server dashboard is not installed under {}; run sudo churn first",
            envfile::root().display()
        )));
    }

    let current_binary = env!("CARGO_PKG_VERSION");
    let current_image = configured_dashboard_image();
    let current_tag = current_image.as_deref().and_then(update::image_tag);
    let want_binary = !args.dashboard_only;
    let want_dashboard = !args.binary_only && installed;

    // Which stacks take part in the reconcile. `--binary-only` asks for the
    // binary alone, so it touches no containers; `--stacks` narrows the default
    // of "every installed stack". The re-exec child carries `--dashboard-only`
    // and must still reconcile, because it owns the new compose assets.
    let reconcile_targets: Vec<Stack> = if args.binary_only {
        Vec::new()
    } else {
        args.stacks.clone().unwrap_or_else(|| Stack::ALL.to_vec())
    };
    let installed_targets = installed_stacks(&reconcile_targets);
    // Stack drift is not visible as a version difference, so a host that is
    // already on the latest release may still need a reconcile (that is how a
    // service added in an earlier release reaches an old install).
    let reconcile_needed = !installed_targets.is_empty();

    let binary_path = if want_binary {
        Some(current_binary_path()?)
    } else {
        None
    };
    let binary_managed = binary_path
        .as_deref()
        .is_some_and(|path| !update::is_checkout_binary(path));

    if want_binary && !binary_managed && args.binary_only {
        return Err(io::Error::other(
            "refusing to replace a binary built from a source checkout; use install.sh for a managed install",
        ));
    }

    let binary_needs = want_binary && binary_managed && (current_binary != target || args.force);
    let dashboard_needs = want_dashboard
        && (current_tag != Some(target.as_str()) || args.force || args.image.is_some());

    if !installed && !args.binary_only && (current_binary != target || args.force) {
        log::info("no server install found; updating churn only")?;
    }
    if want_binary && !binary_managed && (current_binary != target || args.force) {
        log::warning("running from a source checkout; skipping the churn binary update")?;
    }

    if !binary_needs && !dashboard_needs && !reconcile_needed {
        let message = if want_binary && !binary_managed && current_binary != target {
            "running from a source checkout; skipping the churn binary update".to_string()
        } else if server_installed() {
            format!("churn {current_binary} and the dashboard are up to date")
        } else {
            format!("churn {current_binary} is up to date")
        };
        cleanup_update_backup();
        finish_update(child, message)?;
        return Ok(());
    }

    let old_ref = current_image
        .clone()
        .unwrap_or_else(|| update::image_ref(current_binary));
    let target_ref = if want_dashboard {
        dashboard_target_ref(args, &target)?
    } else {
        String::new()
    };
    if want_dashboard {
        // Compose gives the process environment precedence over .env. Refuse
        // rather than update an image that compose would ignore.
        if let Ok(value) = std::env::var(DASHBOARD_IMAGE_ENV)
            && !value.trim().is_empty()
        {
            return Err(io::Error::other(format!(
                "{DASHBOARD_IMAGE_ENV} is set in the environment ({value}); unset it before running churn update"
            )));
        }
        if args.image.is_none() && !old_ref.starts_with(&format!("{DASHBOARD_IMAGE_REPO}:")) {
            return Err(io::Error::other(format!(
                "the dashboard is pinned to a custom image ({old_ref}); pass --image <ref> to update it"
            )));
        }
    }

    if !child {
        println!("churn");
        if binary_needs {
            println!(
                "  current  {} {current_binary}",
                binary_path.as_ref().unwrap().display()
            );
            println!(
                "  target   {} {target}",
                binary_path.as_ref().unwrap().display()
            );
        } else if want_binary && !binary_managed {
            println!("  skip     source checkout");
        } else {
            println!("  up to date ({current_binary})");
        }
        if want_dashboard {
            println!("dashboard");
            println!("  current  {old_ref}");
            println!("  target   {target_ref}");
        }
        if reconcile_needed {
            println!("stacks");
            for stack in &installed_targets {
                println!("  reconcile {}", stack.key());
            }
        }
        if let Some(stacks) = &args.stacks {
            let skipped: Vec<&str> = stacks
                .iter()
                .filter(|stack| !installed_targets.contains(stack))
                .map(|stack| stack.key())
                .collect();
            if !skipped.is_empty() {
                println!("  skip      {} (not installed)", skipped.join(", "));
            }
        }
    }

    if args.dry_run {
        if binary_needs {
            log::info(format!("would download churn {target}"))?;
        }
        if dashboard_needs {
            log::info(format!(
                "would pull and recreate dashboard from {target_ref}"
            ))?;
        }
        if reconcile_needed {
            let _ = reconcile_stacks(&reconcile_targets, true)?;
        }
        finish_update(child, "dry run complete — nothing downloaded or started")?;
        return Ok(());
    }

    let prompt = match (binary_needs, dashboard_needs, reconcile_needed) {
        (true, true, _) => "Update churn, restart the dashboard and reconcile the stacks?",
        (true, false, true) => "Update churn and reconcile the stacks?",
        (true, false, false) => "Update churn?",
        (false, true, _) => "Pull and restart the dashboard and reconcile the stacks?",
        (false, false, true) => "Reconcile the installed stacks with the compose files?",
        (false, false, false) => "Nothing to update",
    };
    if !args.yes && !args.non_interactive() && !confirm(prompt).initial_value(true).interact()? {
        if !child {
            outro_cancel("cancelled — nothing changed")?;
        }
        return Ok(());
    }

    // Heal installs created before the dashboard could read `.env`, before any
    // container is recreated with the repaired permissions.
    if installed {
        Stack::Server.share_env()?;
    }

    if binary_needs {
        let exe = self_update(&target)?;
        if !dashboard_needs && !reconcile_needed {
            update::remove_binary_backup(&exe)?;
            finish_update(child, format!("churn updated to {target}"))?;
            return Ok(());
        }

        // The new binary owns the new compose assets. Re-exec it for the
        // docker half; it carries `--dashboard-only`, which only means "the
        // binary is already current", so it still reconciles the stacks.
        let mut command = Command::new(&exe);
        command
            .arg("update")
            .arg("--dashboard-only")
            .arg("--to")
            .arg(&target)
            .arg("--yes");
        if let Some(image) = &args.image {
            command.arg("--image").arg(image);
        }
        if args.force {
            command.arg("--force");
        }
        if let Some(stacks) = &args.stacks {
            let list = stacks
                .iter()
                .map(|stack| stack.key())
                .collect::<Vec<_>>()
                .join(",");
            command.arg("--stacks").arg(list);
        }
        command.env("CHURN_UPDATE_CHILD", "1");
        let err = command.exec();
        let _ = update::restore_binary(&exe);
        return Err(io::Error::other(format!(
            "could not start the updated churn: {err}"
        )));
    }

    if ((want_dashboard && dashboard_needs) || reconcile_needed) && !system::docker_ready() {
        return Err(io::Error::other(
            "docker with the compose plugin is required to update the dashboard and the stacks",
        ));
    }

    if want_dashboard
        && dashboard_needs
        && let Err(err) = update_dashboard(&target_ref, &old_ref, args.force)
    {
        let backup = if child { backup_hint() } else { None };
        return Err(io::Error::other(match backup {
            Some(path) => format!("{err}\nprevious churn binary kept at {}", path.display()),
            None => err.to_string(),
        }));
    }

    let acceleration = if reconcile_needed {
        match reconcile_stacks(&reconcile_targets, false) {
            Ok(accel) => accel,
            Err(err) => {
                let backup = if child { backup_hint() } else { None };
                return Err(io::Error::other(match backup {
                    Some(path) => {
                        format!("{err}\nprevious churn binary kept at {}", path.display())
                    }
                    None => err.to_string(),
                }));
            }
        }
    } else {
        None
    };
    if let Some(accel) = acceleration
        && let Err(err) = configure_jellyfin_gpu(&accel)
    {
        log::warning(format!("could not apply Jellyfin GPU settings: {err}"))?;
    }

    cleanup_update_backup();
    let dashboard_part = if want_dashboard {
        format!("; dashboard {target_ref}")
    } else {
        String::new()
    };
    let stacks_part = if reconcile_needed {
        format!(
            "; stacks reconciled ({})",
            installed_targets
                .iter()
                .map(|stack| stack.key())
                .collect::<Vec<_>>()
                .join(", ")
        )
    } else {
        String::new()
    };
    finish_update(
        child,
        format!("churn {current_binary}{dashboard_part}{stacks_part}"),
    )?;
    Ok(())
}

fn cleanup_update_backup() {
    if let Ok(exe) = current_binary_path() {
        let _ = update::remove_binary_backup(&exe);
    }
}

fn backup_hint() -> Option<PathBuf> {
    let exe = current_binary_path().ok()?;
    let backup = update::binary_backup_path(&exe);
    backup.exists().then_some(backup)
}

fn self_update(version: &str) -> io::Result<PathBuf> {
    let exe = current_binary_path()?;
    if update::is_checkout_binary(&exe) {
        return Err(io::Error::other(format!(
            "refusing to replace the source-checkout binary at {}",
            exe.display()
        )));
    }

    let target = update::release_target().map_err(io::Error::other)?;
    let asset = update::asset_name(target);
    let url = update::release_asset_url(version, &asset);
    let checksum_url = format!("{url}.sha256");

    let progress = spinner();
    progress.start(format!("downloading churn {version}"));
    let bytes = match update::download(&url) {
        Ok(bytes) => bytes,
        Err(err) => {
            progress.stop("download failed");
            return Err(err);
        }
    };
    let checksum = match update::fetch_text(&checksum_url, Duration::from_secs(15)) {
        Ok(checksum) => checksum,
        Err(err) => {
            progress.stop("checksum download failed");
            return Err(err);
        }
    };
    let Some(expected) = update::parse_checksum(&checksum) else {
        progress.stop("checksum was invalid");
        return Err(io::Error::other(format!(
            "{checksum_url} did not contain a SHA-256 digest"
        )));
    };
    if !update::verify_sha256(&bytes, &expected) {
        progress.stop("checksum did not match");
        return Err(io::Error::other(format!(
            "the downloaded churn binary did not match {checksum_url}"
        )));
    }
    progress.stop(format!("churn {version} downloaded and verified"));

    update::replace_binary(&exe, &bytes)?;
    log::success(format!("churn updated to {version}"))?;
    Ok(exe)
}

fn update_dashboard(target_ref: &str, old_ref: &str, force: bool) -> io::Result<()> {
    let dir = Stack::Server.dir();
    let env_path = Stack::Server.env_path();

    if !system::docker_image_exists(target_ref) {
        let progress = spinner();
        progress.start(format!("checking {target_ref}"));
        if let Err(err) = system::docker_manifest_inspect(target_ref) {
            progress.stop("image is not published");
            return Err(err);
        }
        progress.stop(format!("{target_ref} is available"));
    }

    if force || !system::docker_image_exists(target_ref) {
        let progress = spinner();
        progress.start(format!("pulling {target_ref}"));
        let result = system::docker_pull(target_ref, &mut |line| {
            progress.set_message(console::truncate_str(line, 100, "…"));
        });
        match result {
            Ok(()) => progress.stop(format!("pulled {target_ref}")),
            Err(err) => {
                progress.stop("image pull failed");
                return Err(err);
            }
        }
    }

    assets::materialize(&envfile::root(), Stack::Server)?;
    envfile::upsert(&env_path, DASHBOARD_IMAGE_ENV, target_ref)?;

    let mut live = LiveLog::start("recreating the dashboard");
    match system::compose_recreate_service(&dir, DASHBOARD_SERVICE, &mut |line| live.push(line)) {
        Ok(()) => live.success("dashboard container recreated"),
        Err(err) => {
            live.error("dashboard recreation failed");
            if let Ok(logs) = system::compose_logs(&dir, DASHBOARD_SERVICE, 100)
                && !logs.trim().is_empty()
            {
                eprintln!("{logs}");
            }
            let rollback = rollback_dashboard(&dir, &env_path, old_ref);
            return Err(match rollback {
                Ok(()) => io::Error::other(format!("{err}; rolled back to {old_ref}")),
                Err(rollback_err) => io::Error::other(format!(
                    "{err}; rollback to {old_ref} also failed: {rollback_err}"
                )),
            });
        }
    }

    let port = dashboard_port();
    let progress = spinner();
    progress.start("waiting for the dashboard to answer");
    match wait_for_dashboard(port, Duration::from_secs(60)) {
        Ok(()) => {
            progress.stop("dashboard is healthy");
            Ok(())
        }
        Err(err) => {
            progress.stop("dashboard did not become healthy");
            if let Ok(logs) = system::compose_logs(&dir, DASHBOARD_SERVICE, 100)
                && !logs.trim().is_empty()
            {
                eprintln!("{logs}");
            }
            let rollback = rollback_dashboard(&dir, &env_path, old_ref);
            Err(match rollback {
                Ok(()) => io::Error::other(format!("{err}; rolled back to {old_ref}")),
                Err(rollback_err) => io::Error::other(format!(
                    "{err}; rollback to {old_ref} also failed: {rollback_err}"
                )),
            })
        }
    }
}

fn rollback_dashboard(dir: &Path, env_path: &Path, old_ref: &str) -> io::Result<()> {
    envfile::upsert(env_path, DASHBOARD_IMAGE_ENV, old_ref)?;
    let mut live = LiveLog::start(format!("restoring the dashboard to {old_ref}"));
    match system::compose_recreate_service(dir, DASHBOARD_SERVICE, &mut |line| live.push(line)) {
        Ok(()) => {
            live.success(format!("dashboard restored to {old_ref}"));
            Ok(())
        }
        Err(err) => {
            live.error("dashboard rollback failed");
            Err(err)
        }
    }
}

fn dashboard_port() -> u16 {
    envfile::read(&Stack::Server.env_path())
        .get(Port::Dashboard.env_key())
        .and_then(|value| ports::validate_port(value).ok())
        .unwrap_or_else(|| Port::Dashboard.default_port())
}

fn wait_for_dashboard(port: u16, timeout: Duration) -> io::Result<()> {
    let url = format!("http://127.0.0.1:{port}/api/health");
    let deadline = Instant::now() + timeout;
    loop {
        if ureq::get(&url)
            .timeout(Duration::from_secs(2))
            .call()
            .is_ok()
        {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(io::Error::other(format!(
                "dashboard did not answer {url} within {}s",
                timeout.as_secs()
            )));
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Print the configured service URLs. This is read-only on purpose: unlike the
/// installer it does not require root, Docker or a TTY.
fn show_services(args: &Args) -> io::Result<()> {
    let root = envfile::root();
    let chosen = args.stacks.clone().unwrap_or_else(|| Stack::ALL.to_vec());
    let installed = churn::show::installed(&root, &chosen);
    if args.json {
        let services: Vec<String> =
            churn::show::services(&root, &chosen, &churn::show::host_ip(&root))
                .into_iter()
                .map(|service| {
                    format!(
                        "{{\"name\":{},\"url\":{}}}",
                        json_string(service.name),
                        json_string(&service.url)
                    )
                })
                .collect();
        let stacks: Vec<String> = installed
            .iter()
            .map(|stack| json_string(stack.key()))
            .collect();
        println!(
            "{{\"root\":{},\"installed\":[{}],\"services\":[{}]}}",
            json_string(&root.display().to_string()),
            stacks.join(","),
            services.join(",")
        );
        return Ok(());
    }
    if installed.is_empty() {
        println!("no churn services are installed under {}", root.display());
        return Ok(());
    }
    let host = churn::show::host_ip(&root);
    for service in churn::show::services(&root, &chosen, &host) {
        println!("{:<14} {}", service.name, service.url);
    }
    Ok(())
}

/// `churn funnel`: inspect, enable or disable the public dashboard endpoint.
///
/// Enabling rewrites a root-owned `.env` and recreates the dashboard, so the
/// command needs root just like the installer.
fn handle_funnel(action: FunnelAction) -> io::Result<()> {
    if !system::is_root() {
        return Err(io::Error::other(
            "churn funnel must run as root; re-run it with sudo",
        ));
    }
    if !server_installed() {
        return Err(io::Error::other(
            "the server stack is not installed; run 'sudo churn --stacks server' first",
        ));
    }
    let port = stack::answer_port(&Stack::Server.stored_answers(), Port::Dashboard);
    let node = funnel::detect().ok_or_else(|| {
        io::Error::other(
            "Tailscale is not installed or is not running; start Tailscale and try again",
        )
    })?;

    match action {
        FunnelAction::Status => {
            let status = funnel::status(&node, port)?;
            println!("{}", node.url());
            println!("Funnel: {}", if status.funnel_on { "on" } else { "off" });
            if let Some(proxy) = &status.proxy {
                println!("Proxy: {proxy}");
            }
        }
        FunnelAction::Enable => {
            // Fail before exposing anything when Docker is unusable.
            let running =
                system::compose_service_running(&Stack::Server.dir(), stack::DASHBOARD_SERVICE)?;
            funnel::enable(&node, port)?;
            if let Err(err) = funnel::save_origin(&node) {
                return Err(match funnel::disable(&node, port) {
                    Ok(()) => err,
                    Err(rollback) => io::Error::other(format!(
                        "{err}; additionally could not turn Funnel off: {rollback}"
                    )),
                });
            }
            if running {
                // Leave Funnel up if this fails: rerunning the command retries
                // the restart instead of re-exposing from scratch.
                restart_dashboard("the updated passkey origin")?;
            }
            println!("Funnel on: {}", node.url());
        }
        FunnelAction::Disable => {
            funnel::disable(&node, port)?;
            funnel::clear_origin(&node)?;
            match system::compose_service_running(&Stack::Server.dir(), stack::DASHBOARD_SERVICE) {
                Ok(true) => restart_dashboard("the updated passkey origin")?,
                Ok(false) => {}
                Err(err) => eprintln!(
                    "churn: could not check whether the dashboard is running ({err}); Funnel is off, restart the dashboard manually if it is running"
                ),
            }
            println!("Funnel off");
        }
    }
    Ok(())
}

/// `churn llm-install`: print the prompt an LLM follows to install for a user.
///
/// Read-only and root-free: it prints text and touches nothing, so it is safe on
/// a host that has not been set up yet (which is exactly when it is useful).
fn llm_install(args: &Args) -> io::Result<()> {
    let stacks = args.stacks.clone().unwrap_or_else(|| Stack::ALL.to_vec());
    let prompt = churn::llm::markdown(&stacks, env!("CARGO_PKG_VERSION"), HELP);
    let body = match args.format.as_deref() {
        Some("json") => churn::llm::json(&prompt),
        _ => prompt,
    };
    match &args.write {
        Some(path) if path != "-" => {
            fs::write(path, &body)?;
            eprintln!("churn: wrote the llm-install prompt to {path}");
        }
        _ => println!("{body}"),
    }
    Ok(())
}

/// `churn verify-vpn`: prove the torrent compose file still confines every
/// networked service to Gluetun.
///
/// This is the one implementation of the isolation rules, shared by the
/// installer preflight, CI and the release gate (`scripts/vpn-gate.sh`).
fn verify_vpn(args: &Args) -> io::Result<()> {
    if let Some(config) = &args.config {
        let body = if config == "-" {
            let mut body = Vec::new();
            io::stdin().read_to_end(&mut body)?;
            body
        } else {
            fs::read(config).map_err(|err| {
                io::Error::new(err.kind(), format!("cannot read --config {config}: {err}"))
            })?
        };
        let value: serde_json::Value = serde_json::from_slice(&body)
            .map_err(|err| io::Error::other(format!("--config is not valid JSON: {err}")))?;
        churn::security::verify_torrent_isolation(&value).map_err(|problems| {
            io::Error::other(format!(
                "the compose configuration does not confine the torrent stack:\n  - {}",
                problems.join("\n  - ")
            ))
        })?;
        println!("vpn OK: every networked service shares gluetun and its kill switch");
        return Ok(());
    }

    let root = envfile::root();
    let dir = match &args.dir {
        Some(dir) => PathBuf::from(dir),
        None if root.join("torrent/docker-compose.yml").is_file() => root.join("torrent"),
        None => Stack::Torrent.dir(),
    };
    // Resolve relative to the caller's directory: `docker compose` runs with
    // the stack directory as its cwd, so a relative path would be looked up
    // next to the compose file instead of where it was typed.
    let env_file = match &args.env_file {
        Some(env_file) => {
            let path = std::path::absolute(env_file)?;
            if !path.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("--env-file {} does not exist", path.display()),
                ));
            }
            Some(path)
        }
        None => None,
    };

    println!("checking VPN isolation in {}", dir.display());
    system::verify_torrent_isolation_env(&dir, env_file.as_deref())?;
    println!("vpn OK: every networked service shares gluetun and its kill switch");
    Ok(())
}

/// Returns `false` when a preflight check stopped the installer.
fn run(args: Args) -> io::Result<bool> {
    if args.uninstall {
        return uninstall(args);
    }

    let non_interactive = args.non_interactive();
    // A scripted run keeps stdout for its result: human narration and prompts
    // would corrupt a `--json` document a caller is parsing.
    let quiet = non_interactive && args.json;
    if !quiet {
        intro("churn · torrent stack installer")?;
    }

    // Read the answers up front, once: `--answers -` consumes stdin, which
    // cannot be rewound, and a malformed or loose file is a usage error anyway.
    // An incomplete answer set is also a usage error rather than a host problem,
    // so a scripted caller learns about it before the root and Docker checks:
    // fixing the answers is the first thing it can actually do.
    let supplied = if non_interactive {
        match supplied_answers(&args) {
            Ok(supplied) => supplied,
            Err(err) => {
                eprintln!("churn: {err}");
                std::process::exit(2);
            }
        }
    } else {
        HashMap::new()
    };
    if non_interactive && let Err(err) = resolve_answers(&HashMap::new(), &supplied) {
        eprintln!("churn: {err}");
        std::process::exit(2);
    }

    if !ensure_root()? || !ensure_docker(non_interactive, args.install_docker)? {
        return Ok(false);
    }

    let chosen = choose_stacks(&args)?;
    // An explicit `--stacks` list was already checked, but an interactive menu
    // can still pick torrent only.
    if args.tailscale_funnel && !chosen.contains(&Stack::Server) {
        return Err(io::Error::other(
            "--tailscale-funnel requires the server stack",
        ));
    }
    let existing_ports = preflight(&chosen)?;
    let questions = stack::collect_questions(&chosen);
    // No prompt is ever constructed on the non-interactive path; see
    // src/answers.rs. `supplied` stays in scope because the Jellyfin admin pair is
    // not a stack question but still comes from the same answers file.
    let answers = if non_interactive {
        match resolve_answers(&existing_ports, &supplied) {
            Ok(answers) => answers,
            Err(err) => {
                eprintln!("churn: {err}");
                std::process::exit(2);
            }
        }
    } else {
        ask_questions(&questions, args.yes, &existing_ports)?
    };

    let dashboard_port = stack::answer_port(&answers, Port::Dashboard);
    let funnel_node = prepare_funnel(&args, &chosen, dashboard_port, non_interactive, quiet)?;

    // A scripted run was told which paths to use, so it creates them and says
    // so rather than stopping to ask about each one.
    ensure_directories(&answers, args.yes || non_interactive, args.dry_run)?;
    if !quiet {
        show_plan(&chosen, &questions, &answers, funnel_node.as_ref())?;
    }

    // Non-interactive implies yes: the caller (usually an agent that already
    // confirmed the plan with the user) is the confirmation.
    if !args.yes
        && !non_interactive
        && !confirm(if args.dry_run {
            "Write these files?"
        } else {
            "Write these files and start the services?"
        })
        .initial_value(true)
        .interact()?
    {
        outro_cancel("cancelled — nothing written")?;
        return Ok(true);
    }

    let acceleration = if chosen.contains(&Stack::Server) {
        prepare_gpu(args.dry_run)?
    } else {
        gpu::Acceleration::None
    };
    write_stacks(&chosen, &answers, &acceleration, args.dry_run)?;
    // The passkey origin must be in `server/.env` before the dashboard's first
    // start, so a fresh install does not need a second recreate.
    if let Some(node) = &funnel_node
        && !args.dry_run
    {
        funnel::enable(node, dashboard_port)?;
        if let Err(err) = funnel::save_origin(node) {
            let _ = funnel::disable(node, dashboard_port);
            return Err(err);
        }
    }
    if let Err(err) = start_stacks(&chosen, args.dry_run) {
        // Never leave a public endpoint pointing at a stack that failed to start.
        if let Some(node) = &funnel_node
            && !args.dry_run
        {
            if let Err(rollback) = funnel::disable(node, dashboard_port) {
                eprintln!("churn: {rollback}");
            }
            if let Err(rollback) = funnel::clear_origin(node) {
                eprintln!("churn: {rollback}");
            }
        }
        return Err(err);
    }
    if chosen.contains(&Stack::Server) {
        setup_jellyfin(args.dry_run, non_interactive, &supplied)?;
        if !args.dry_run
            && let Err(err) = configure_jellyfin_gpu(&acceleration)
        {
            log::warning(format!("could not apply Jellyfin GPU settings: {err}"))?;
        }
    }

    let mut steps = String::new();
    if let Some(node) = &funnel_node {
        steps.push_str(&format!(
            "tailscale funnel\n  open {}  # churn dashboard over HTTPS\n",
            node.url()
        ));
    }
    for stack in &chosen {
        steps.push_str(&format!("{}\n", stack.key()));
        for step in stack.next_steps(&answers) {
            steps.push_str(&format!("  {step}\n"));
        }
    }
    if args.json {
        println!(
            "{}",
            install_result_json(&args, &chosen, &answers, funnel_node.as_ref())?
        );
        return Ok(true);
    }
    outro_note("Next steps", steps.trim_end().to_string())?;
    if args.dry_run {
        outro("dry run complete — no files written, services not started")?;
    } else {
        outro("done")?;
    }
    Ok(true)
}

/// Decide whether this install should expose the dashboard over Funnel.
///
/// A running Tailscale node is only a candidate; the answer is `None` unless the
/// flag or the prompt says yes, and a foreign handler at 8443 is never replaced.
fn prepare_funnel(
    args: &Args,
    chosen: &[Stack],
    dashboard_port: u16,
    non_interactive: bool,
    quiet: bool,
) -> io::Result<Option<funnel::Node>> {
    if !chosen.contains(&Stack::Server) {
        return Ok(None);
    }
    let Some(node) = funnel::detect() else {
        if args.tailscale_funnel {
            return Err(io::Error::other(
                "--tailscale-funnel was requested, but Tailscale is not installed or not running",
            ));
        }
        return Ok(None);
    };

    match funnel::status(&node, dashboard_port) {
        Ok(status) => {
            // A matching origin marks a churn handler from a previous dashboard
            // port; the later enable updates its target.
            if status.funnel_on && (status.ours || funnel::owns(&node)) {
                if !quiet {
                    eprintln!("churn: Tailscale Funnel is already serving {}", node.url());
                }
                return Ok(Some(node));
            }
            let foreign = !status.ours && !funnel::owns(&node);
            if let Some(proxy) = status.proxy.as_deref().filter(|_| foreign) {
                let message = format!(
                    "Tailscale already serves {proxy} on {}; not enabling Funnel for churn",
                    node.url()
                );
                if args.tailscale_funnel {
                    return Err(io::Error::other(message));
                }
                if !quiet {
                    eprintln!("churn: {message}");
                }
                return Ok(None);
            }
        }
        Err(err) => {
            if args.tailscale_funnel {
                return Err(err);
            }
            if !quiet {
                eprintln!("churn: {err}");
            }
            return Ok(None);
        }
    }

    if args.tailscale_funnel {
        return Ok(Some(node));
    }
    // Silence means off: a scripted run must not expose anything implicitly.
    if non_interactive {
        return Ok(None);
    }
    let expose = confirm(format!(
        "Serve the dashboard over Tailscale Funnel at {}? This exposes the login page to the public internet",
        node.url()
    ))
    .initial_value(false)
    .interact()?;
    Ok(expose.then_some(node))
}

/// One JSON object describing what was installed, for a script or an agent.
///
/// Secret answers (the WireGuard key, the OpenVPN password) are never included:
/// they are already in the stack `.env`, which is where a caller should read
/// them from if it genuinely needs them.
fn install_result_json(
    args: &Args,
    chosen: &[Stack],
    answers: &Answers,
    funnel: Option<&funnel::Node>,
) -> io::Result<String> {
    let root = envfile::root();
    let host = churn::show::host_ip(&root);
    let services: Vec<String> = churn::show::services(&root, chosen, &host)
        .into_iter()
        .map(|service| {
            format!(
                "{{\"name\":{},\"url\":{}}}",
                json_string(service.name),
                json_string(&service.url)
            )
        })
        .collect();
    let stacks: Vec<String> = chosen
        .iter()
        .map(|stack| json_string(stack.key()))
        .collect();
    let mut fields = vec![format!(
        "\"root\":{}",
        json_string(&root.display().to_string())
    )];
    fields.push(format!("\"dry_run\":{}", args.dry_run));
    fields.push(format!("\"stacks\":[{}]", stacks.join(",")));
    fields.push(format!(
        "\"download_dir\":{}",
        json_string(&answer_or_empty(answers, Question::DownloadDir))
    ));
    fields.push(format!(
        "\"media_dir\":{}",
        json_string(&answer_or_empty(answers, Question::MediaDir))
    ));
    if let Some(provider) = answered_provider(answers) {
        let provider = Question::provider_from(Some(provider));
        fields.push(format!(
            "\"vpn_provider\":{}",
            json_string(provider.gluetun_id())
        ));
        fields.push(format!(
            "\"vpn_protocol\":{}",
            json_string(provider.protocol().label())
        ));
    }
    if let Some(location) = answers.get(&Question::VpnLocation) {
        fields.push(format!("\"vpn_location\":{}", json_string(location)));
    }
    let ports: Vec<String> = Port::ALL
        .into_iter()
        .filter(|port| chosen.contains(&port.stack()))
        .map(|port| {
            let number = answers
                .get(&Question::Port(port))
                .cloned()
                .unwrap_or_else(|| port.default_port().to_string());
            format!("{}:{}", json_string(port.env_key()), number)
        })
        .collect();
    fields.push(format!("\"ports\":{{{}}}", ports.join(",")));
    fields.push(format!("\"services\":[{}]", services.join(",")));
    // The Jellyfin admin password is generated only during setup, so report
    // whether it was written rather than inventing a value.
    let jellyfin_env = Stack::Server.env_path();
    let has_admin = envfile::read(&jellyfin_env).contains_key("JELLYFIN_ADMIN_PASSWORD");
    fields.push(format!("\"jellyfin_admin_password_saved\":{has_admin}"));
    if let Some(node) = funnel {
        fields.push(format!("\"funnel_url\":{}", json_string(&node.url())));
    }
    Ok(format!("{{{}}}", fields.join(",")))
}

fn answer_or_empty(answers: &Answers, question: Question) -> String {
    answers.get(&question).cloned().unwrap_or_default()
}

/// Minimal JSON string escaping; no dependency needed for six fields (the crate
/// deliberately keeps serde out of the installer).
fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            control if (control as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", control as u32));
            }
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(message) => {
            eprintln!("churn: {message}\n\n{HELP}");
            return ExitCode::from(2);
        }
    };
    if args.help {
        println!("{HELP}");
        return ExitCode::SUCCESS;
    }
    if args.llm_install {
        return match llm_install(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("churn: {err}");
                ExitCode::FAILURE
            }
        };
    }
    if args.show {
        return match show_services(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("churn: {err}");
                ExitCode::FAILURE
            }
        };
    }
    if let Some(action) = args.funnel {
        return match handle_funnel(action) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("churn: {err}");
                ExitCode::FAILURE
            }
        };
    }
    if args.verify_vpn {
        return match verify_vpn(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("churn: {err}");
                ExitCode::FAILURE
            }
        };
    }
    if args.update {
        if args.check {
            return match update_check(&args) {
                Ok(true) => ExitCode::SUCCESS,
                Ok(false) => ExitCode::from(1),
                Err(err) => {
                    eprintln!("churn: {err}");
                    ExitCode::FAILURE
                }
            };
        }
        return match update_host(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("churn: {err}");
                ExitCode::FAILURE
            }
        };
    }

    if args.migrate {
        return match migrate_storage(&args) {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::FAILURE,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {
                let _ = outro_cancel("cancelled — nothing copied");
                ExitCode::from(130)
            }
            Err(err) => {
                let _ = outro_cancel(format!("failed: {err}"));
                ExitCode::FAILURE
            }
        };
    }

    match run(args) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(err) if err.kind() == io::ErrorKind::Interrupted => {
            let _ = outro_cancel("cancelled — nothing written");
            ExitCode::from(130)
        }
        Err(err) => {
            let _ = outro_cancel(format!("failed: {err}"));
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Parse a command line the way `main` does, without touching `argv`.
    fn parse(argv: &[&str]) -> Result<Args, String> {
        let mut args = Args::default();
        let mut raw = argv.iter().map(|value| value.to_string()).peekable();
        while let Some(arg) = raw.next() {
            match arg.as_str() {
                "--stacks" | "-s" => {
                    let value = raw.next().ok_or("--stacks needs a value")?;
                    args.stacks = Some(parse_stack_list(&value)?);
                }
                "show" => args.show = true,
                "update" => args.update = true,
                "uninstall" => args.uninstall = true,
                "--binary-only" => args.binary_only = true,
                "--dashboard-only" => args.dashboard_only = true,
                "migrate" => args.migrate = true,
                "verify-vpn" => args.verify_vpn = true,
                "--dry-run" => args.dry_run = true,
                "-y" | "--yes" => args.yes = true,
                "--non-interactive" => args.non_interactive = true,
                "--json" => args.json = true,
                "--install-docker" => args.install_docker = true,
                "llm-install" => args.llm_install = true,
                "funnel" => {
                    let action = match raw.peek().map(String::as_str) {
                        Some("off") => FunnelAction::Disable,
                        Some("status") => FunnelAction::Status,
                        _ => FunnelAction::Enable,
                    };
                    if !matches!(action, FunnelAction::Enable) {
                        raw.next();
                    }
                    args.funnel = Some(action);
                }
                "--tailscale-funnel" => args.tailscale_funnel = true,
                "--answers" => {
                    let value = raw.next().ok_or("--answers needs a value")?;
                    args.answers = Some(value);
                }
                "--download-dir" => {
                    let value = raw.next().ok_or("--download-dir needs a value")?;
                    args.download_dir = Some(value);
                }
                "--media-dir" => {
                    let value = raw.next().ok_or("--media-dir needs a value")?;
                    args.media_dir = Some(value);
                }
                "--vpn-provider" => {
                    let value = raw.next().ok_or("--vpn-provider needs a value")?;
                    args.vpn_provider = Some(value);
                }
                "--vpn-location" => {
                    let value = raw.next().ok_or("--vpn-location needs a value")?;
                    args.vpn_location = Some(value);
                }
                "--format" => {
                    let value = raw.next().ok_or("--format needs a value")?;
                    args.format = Some(value);
                }
                "--write" => {
                    let value = raw.next().ok_or("--write needs a value")?;
                    args.write = Some(value);
                }
                "--uninstall" => {
                    return Err("uninstall is a command: run 'churn uninstall'".to_string());
                }
                other => return Err(format!("unknown option {other:?}")),
            }
        }
        validate_args(&args)?;
        Ok(args)
    }

    #[test]
    fn the_answers_file_wins_over_an_existing_env_for_the_jellyfin_admin() {
        // The file is the caller's explicit statement of intent, so it must beat
        // a value left over from a previous install.
        let mut supplied = HashMap::new();
        supplied.insert("JELLYFIN_ADMIN_USER".to_string(), "owner".to_string());
        supplied.insert(
            "JELLYFIN_ADMIN_PASSWORD".to_string(),
            "file-password".to_string(),
        );
        let mut env = envfile::EnvMap::new();
        env.insert("JELLYFIN_ADMIN_USER".to_string(), "admin".to_string());
        env.insert(
            "JELLYFIN_ADMIN_PASSWORD".to_string(),
            "env-password".to_string(),
        );

        assert_eq!(
            admin_answer(&supplied, &env, "JELLYFIN_ADMIN_USER").as_deref(),
            Some("owner")
        );
        assert_eq!(
            admin_answer(&supplied, &env, "JELLYFIN_ADMIN_PASSWORD").as_deref(),
            Some("file-password")
        );
        // Nothing supplied: fall back to the existing install, then to nothing.
        assert_eq!(
            admin_answer(&HashMap::new(), &env, "JELLYFIN_ADMIN_USER").as_deref(),
            Some("admin")
        );
        assert_eq!(
            admin_answer(
                &HashMap::new(),
                &envfile::EnvMap::new(),
                "JELLYFIN_ADMIN_PASSWORD"
            ),
            None
        );
    }

    #[test]
    fn non_interactive_requires_stacks() {
        let err = parse(&["--non-interactive"]).expect_err("no menu to fall back on");
        assert!(err.contains("--stacks"), "{err}");

        let args = parse(&["--non-interactive", "--stacks", "torrent"]).expect("explicit stacks");
        assert!(args.non_interactive);
        // An install that cannot ask is an install that has already been
        // confirmed by its caller.
        assert!(!args.yes, "the flag itself does not set --yes");
    }

    #[test]
    fn funnel_is_a_command() {
        assert_eq!(
            parse(&["funnel"]).expect("enable").funnel,
            Some(FunnelAction::Enable)
        );
        assert_eq!(
            parse(&["funnel", "off"]).expect("disable").funnel,
            Some(FunnelAction::Disable)
        );
        assert_eq!(
            parse(&["funnel", "status"]).expect("status").funnel,
            Some(FunnelAction::Status)
        );
        let err = parse(&["funnel", "show"]).expect_err("commands cannot be combined");
        assert!(err.contains("cannot be combined"), "{err}");
        // A bare `off` stays an unknown option instead of a hidden command.
        assert!(parse(&["off"]).is_err());
    }

    #[test]
    fn funnel_rejects_dry_run() {
        let err = parse(&["funnel", "--dry-run"]).expect_err("funnel changes the host");
        assert!(err.contains("--dry-run"), "{err}");
    }

    #[test]
    fn tailscale_funnel_requires_the_server_stack() {
        let err = parse(&["--stacks", "torrent", "--tailscale-funnel"])
            .expect_err("the dashboard lives in the server stack");
        assert!(err.contains("server stack"), "{err}");

        let args = parse(&["--stacks", "server", "--tailscale-funnel"]).expect("server install");
        assert!(args.tailscale_funnel);
    }

    #[test]
    fn update_and_migrate_do_not_need_stacks_non_interactively() {
        // They discover what is installed instead of offering a menu.
        parse(&["update", "--non-interactive"]).expect("update");
        parse(&["migrate", "--non-interactive"]).expect("migrate");
        parse(&["uninstall", "--non-interactive"]).expect("uninstall");
    }

    #[test]
    fn the_answers_options_belong_to_non_interactive_installs() {
        let err = parse(&["--stacks", "server", "--answers", "answers.env"])
            .expect_err("a file without the mode is a silent no-op");
        assert!(err.contains("--non-interactive"), "{err}");

        let err = parse(&["--stacks", "server", "--download-dir", "/data"])
            .expect_err("a flag without the mode is a silent no-op");
        assert!(err.contains("--non-interactive"), "{err}");

        let args = parse(&[
            "--stacks",
            "server",
            "--non-interactive",
            "--answers",
            "answers.env",
            "--download-dir",
            "/data",
            "--media-dir",
            "/mnt/media",
            "--vpn-provider",
            "mullvad",
            "--vpn-location",
            "Sweden",
        ])
        .expect("all answers supplied");
        assert_eq!(args.answers.as_deref(), Some("answers.env"));
        assert_eq!(args.vpn_provider.as_deref(), Some("mullvad"));
    }

    #[test]
    fn llm_install_is_its_own_command() {
        let err = parse(&["llm-install", "show"]).expect_err("two commands");
        assert!(err.contains("cannot be combined"), "{err}");

        let err = parse(&["--non-interactive", "llm-install", "--stacks", "torrent"])
            .expect_err("one prints a prompt, the other installs");
        assert!(err.contains("llm-install"), "{err}");

        // It prints a prompt, so it cannot itself be scripted through the
        // install flags.
        let err = parse(&["llm-install", "--format", "yaml"]).expect_err("unknown format");
        assert!(err.contains("md"), "{err}");

        let args = parse(&["llm-install", "--format", "json", "--stacks", "torrent"])
            .expect("json prompt");
        assert_eq!(args.format.as_deref(), Some("json"));
    }

    #[test]
    fn uninstall_is_a_command() {
        let args = parse(&["uninstall"]).expect("churn uninstall parses");
        assert!(args.uninstall);
        assert!(!args.show && !args.update && !args.migrate && !args.verify_vpn);
    }

    #[test]
    fn uninstall_accepts_the_shared_options() {
        let args = parse(&["uninstall", "--stacks", "torrent", "--dry-run", "-y"])
            .expect("uninstall options parse");
        assert!(args.uninstall);
        assert_eq!(args.stacks.as_deref(), Some(&[Stack::Torrent][..]));
        assert!(args.dry_run);
        assert!(args.yes);
    }

    #[test]
    fn the_old_uninstall_flag_points_at_the_command() {
        // The bare `os error 2` report happened with the flag, so the message
        // has to name the replacement rather than say "unknown option".
        let Err(err) = parse(&["--uninstall"]) else {
            panic!("--uninstall should be rejected");
        };
        assert!(err.contains("churn uninstall"), "{err}");
    }

    #[test]
    fn uninstall_cannot_be_combined_with_another_command() {
        let Err(err) = parse(&["uninstall", "show"]) else {
            panic!("two commands should be rejected");
        };
        assert!(err.contains("cannot be combined"), "{err}");
    }

    #[test]
    fn update_accepts_the_torrent_stack() {
        // Reaching a torrent-only service added in a later release means update
        // has to be able to reconcile the torrent stack.
        let args = parse(&["update", "--stacks", "server,torrent"])
            .expect("update --stacks server,torrent parses");
        assert!(args.update);
        assert_eq!(
            args.stacks.as_deref(),
            Some(&[Stack::Server, Stack::Torrent][..])
        );
    }

    #[test]
    fn update_rejects_both_halves_at_once() {
        let Err(err) = parse(&["update", "--binary-only", "--dashboard-only"]) else {
            panic!("--binary-only with --dashboard-only should be rejected");
        };
        assert!(err.contains("mutually exclusive"), "{err}");
    }

    /// A root directory holding compose files for exactly `installed`.
    fn root_with(label: &str, installed: &[Stack]) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("churn-reconcile-{}-{label}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for stack in installed {
            let stack_dir = root.join(stack.key());
            fs::create_dir_all(&stack_dir).expect("stack dir");
            fs::write(stack_dir.join("docker-compose.yml"), "services: {}\n").expect("compose");
        }
        root
    }

    #[test]
    fn only_the_stacks_that_are_installed_are_reconciled() {
        let root = root_with("torrent-only", &[Stack::Torrent]);
        assert_eq!(
            installed_stacks_in(&root, &Stack::ALL),
            vec![Stack::Torrent]
        );
        fs::remove_dir_all(&root).unwrap();

        let root = root_with("both", &[Stack::Server, Stack::Torrent]);
        // Server first: prowlarr-init reads the Sonarr/Radarr keys written by it.
        assert_eq!(
            installed_stacks_in(&root, &[Stack::Torrent, Stack::Server]),
            vec![Stack::Server, Stack::Torrent]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_stack_that_was_not_asked_for_is_not_reconciled() {
        let root = root_with("narrowed", &Stack::ALL);
        assert_eq!(
            installed_stacks_in(&root, &[Stack::Server]),
            vec![Stack::Server]
        );
        assert!(installed_stacks_in(&root, &[]).is_empty());
        fs::remove_dir_all(&root).unwrap();
    }
}
