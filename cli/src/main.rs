//! churn-cli: drive a churn server from the terminal, or let an agent do it.
//!
//! `churn` is the installer; this binary is the client. Point it at a server
//! once (`set-server`), sign in once (`login`), and every other command is sent
//! to that server with the cached session.

mod args;
mod brief;
mod client;
mod commands;
mod config;
mod ctx;
mod error;
mod output;

use args::{Args, GLOBAL_FLAGS};
use commands::{COMMANDS, Command, Group};
use ctx::Ctx;
use error::CliError;

const INTRO: &str = "\
churn-cli — use a churn media server from the terminal, or let an agent do it for you.

Start here:
  churn-cli set-server http://media.local:8080
  churn-cli login <username>
  churn-cli search \"the matrix\"

Agents: run `churn-cli agent-brief` first.

Global flags:
  --json            machine-readable output (errors too, on stdout)
  --server <url>    use this server for one command (or CHURN_SERVER)
  --config <path>   config file (or CHURN_CLI_CONFIG)
  -h, --help        help for a command
  --version         print the version";

fn help_text() -> String {
    let mut out = String::from(INTRO);
    for group in Group::ALL {
        out.push_str(&format!("\n\n{}:", group.title()));
        for command in COMMANDS.iter().filter(|c| c.group == group) {
            out.push_str(&format!(
                "\n  {}\n      {}",
                command.usage(),
                command.summary
            ));
        }
    }
    out.push('\n');
    out
}

fn command_help(command: &Command) -> String {
    let mut out = format!("usage: {}\n\n{}\n", command.usage(), command.summary);
    if !command.flags.is_empty() {
        let flags: Vec<String> = command
            .flags
            .iter()
            .map(|f| args::display_flag(f))
            .collect();
        out.push_str(&format!("\nflags: {}\n", flags.join("  ")));
    }
    out
}

pub fn help_command(_ctx: &mut Ctx, args: &Args) -> Result<(), CliError> {
    if args.positionals.is_empty() {
        print!("{}", help_text());
        return Ok(());
    }
    match commands::find(&args.positionals) {
        Some(command) => {
            print!("{}", command_help(command));
            Ok(())
        }
        None => Err(
            CliError::usage(format!("unknown command: {}", args.positionals.join(" ")))
                .next("churn-cli help"),
        ),
    }
}

fn run(argv: &[String], json: &mut bool) -> Result<(), CliError> {
    let parsed = args::parse(argv)?;
    *json = parsed.flags.contains_key("--json");
    if parsed.flags.contains_key("--version")
        || parsed.positionals.first().is_some_and(|p| p == "version")
    {
        println!("churn-cli {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if parsed.positionals.is_empty() {
        print!("{}", help_text());
        return if parsed.flags.contains_key("--help") {
            Ok(())
        } else {
            Err(CliError::usage("no command given"))
        };
    }
    let command = commands::find(&parsed.positionals).ok_or_else(|| {
        CliError::usage(format!("unknown command: {}", parsed.positionals.join(" ")))
            .next("churn-cli help")
    })?;
    if parsed.flags.contains_key("--help") {
        print!("{}", command_help(command));
        return Ok(());
    }
    for flag in parsed.flags.keys() {
        if !GLOBAL_FLAGS.contains(&flag.as_str()) && !command.flags.contains(&flag.as_str()) {
            return Err(CliError::usage(format!(
                "{} does not take {flag}\nusage: {}",
                command.name(),
                command.usage()
            )));
        }
    }

    let config_path = match parsed.flags.get("--config").cloned().flatten() {
        Some(path) => std::path::PathBuf::from(path),
        None => config::default_path().map_err(|m| CliError::failed("no_config_dir", m))?,
    };
    let config = config::load(&config_path).map_err(|m| CliError::failed("bad_config", m))?;
    let server_override = parsed
        .flags
        .get("--server")
        .cloned()
        .flatten()
        .or_else(|| std::env::var("CHURN_SERVER").ok().filter(|v| !v.is_empty()))
        .map(|raw| client::normalize_server(&raw).map_err(CliError::usage))
        .transpose()?;
    let mut ctx = Ctx {
        config,
        config_path,
        json: *json,
        server_override,
    };
    let args = Args {
        positionals: parsed.positionals[command.words.len()..].to_vec(),
        flags: parsed.flags,
        usage: command.usage(),
    };
    (command.run)(&mut ctx, &args)
}

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut json = argv.iter().any(|a| a == "--json");
    if let Err(error) = run(&argv, &mut json) {
        if json {
            println!("{}", error.to_json());
        } else {
            eprintln!("churn-cli: {}", error.human());
        }
        std::process::exit(error.exit);
    }
}
